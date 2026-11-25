"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { onResumed, sessionEnded } from "./api";
import { Poller, SingleFlight } from "./poller";

/** What `usePoll` has so far. */
export interface PollResult<T> {
  /** The newest answer. Kept while the next one is fetched, so the screen never blanks on a refresh. */
  data: T | null;
  /** The last failure, cleared by the next success. */
  error: unknown;
  /** When `data` was answered (ms since the epoch); null while there is none. With an `error`, it is how old what is shown has become. */
  updatedAt: number | null;
  /** True once the first request has finished, with an answer or an error. */
  loaded: boolean;
  refresh: () => void;
}

/** Fetch `fetcher` now and then every `intervalMs` while the page is visible. */
export function usePoll<T>(fetcher: (signal: AbortSignal) => Promise<T>, intervalMs: number, enabled = true): PollResult<T> {
  const [state, setState] = useState<{ data: T | null; error: unknown; updatedAt: number | null; loaded: boolean }>({
    data: null,
    error: null,
    updatedAt: null,
    loaded: false,
  });
  const latest = useRef(fetcher);
  const poller = useRef<Poller<T> | null>(null);
  useEffect(() => {
    latest.current = fetcher;
  });

  useEffect(() => {
    if (!enabled) return;
    const instance = new Poller<T>({
      fetcher: (signal) => latest.current(signal),
      intervalMs,
      onData: (data) => setState({ data, error: null, updatedAt: Date.now(), loaded: true }),
      onError: (error) => setState((previous) => ({ ...previous, error, loaded: true })),
      // Nobody is signed in (the sign-in is over the page): every answer would be a refusal.
      isHidden: () => document.hidden || sessionEnded(),
    });
    poller.current = instance;
    instance.start();
    const onVisibility = () => instance.visibilityChanged();
    document.addEventListener("visibilitychange", onVisibility);
    const stopListening = onResumed(() => instance.refresh());
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      stopListening();
      instance.stop();
      poller.current = null;
    };
  }, [intervalMs, enabled]);

  const refresh = useCallback(() => poller.current?.refresh(), []);
  return { ...state, refresh };
}

/**
 * Load something once for a form, which keeps it from there: `onLoad` is told the answer. After a failure it can
 * be tried again, and is by itself when somebody signs in again.
 */
export function useLoadOnce<T>(fetcher: (signal: AbortSignal) => Promise<T>, onLoad: (data: T) => void): { failed: boolean; retry: () => void } {
  const [failed, setFailed] = useState(false);
  const calls = useRef({ fetcher, onLoad });
  const flight = useRef<SingleFlight<T> | null>(null);
  useEffect(() => {
    calls.current = { fetcher, onLoad };
  });
  useEffect(() => {
    let done = false;
    const instance = new SingleFlight<T>({
      fetcher: (signal) => calls.current.fetcher(signal),
      onData: (data) => {
        done = true;
        setFailed(false);
        calls.current.onLoad(data);
      },
      onError: () => setFailed(true),
    });
    flight.current = instance;
    instance.ask();
    const stopListening = onResumed(() => {
      if (!done) instance.ask();
    });
    return () => {
      stopListening();
      instance.stop();
      flight.current = null;
    };
  }, []);
  const retry = useCallback(() => {
    setFailed(false);
    flight.current?.ask();
  }, []);
  return { failed, retry };
}

/** What `useServerState` gives: the newest state, how fresh it is, and the ways to change it. */
export interface ServerState<T> {
  /** The newest state: a poll's answer, or what an action of this page answered if that is newer. */
  data: T | null;
  error: unknown;
  updatedAt: number | null;
  refresh: () => void;
  /** What an action (a save, an added address) answered: it is the state from here on. */
  apply: (next: T) => void;
}

/**
 * A state that is both polled and changed from this page. An answer to something the owner did is newer
 * than a poll that was already on its way, which is dropped.
 */
export function useServerState<T>(fetcher: (signal: AbortSignal) => Promise<T>, intervalMs: number): ServerState<T> {
  const epoch = useRef(0);
  const [held, setHeld] = useState<{ epoch: number; at: number; data: T } | null>(null);
  const poll = usePoll(async (signal) => {
    const started = epoch.current;
    return { started, data: await fetcher(signal) };
  }, intervalMs);
  const apply = useCallback((data: T) => {
    epoch.current += 1;
    setHeld({ epoch: epoch.current, at: Date.now(), data });
  }, []);
  const useHeld = held !== null && (poll.data === null || poll.data.started < held.epoch);
  return {
    data: useHeld ? held.data : (poll.data?.data ?? null),
    error: poll.error,
    updatedAt: useHeld ? held.at : poll.updatedAt,
    refresh: poll.refresh,
    apply,
  };
}

/**
 * A setting kept in localStorage. Storage can be missing or throw (private windows, blocked site
 * data), so every access is guarded and the page works without it.
 */
export function usePersistentState<T>(key: string, initial: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(initial);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(key);
      // Reading storage needs the browser, so it happens after the first render.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (stored !== null) setValue(JSON.parse(stored) as T);
    } catch {
      // keep the default
    }
  }, [key]);

  const update = useCallback(
    (next: T) => {
      setValue(next);
      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // not saved, still applied
      }
    },
    [key],
  );
  return [value, update];
}

/**
 * The current time, in whole steps of `stepMs`: it changes only once per step, so a component
 * that uses it re-renders at that pace and never in between.
 */
export function useNow(stepMs: number): number {
  return useSyncExternalStore(
    (onChange) => {
      const timer = setInterval(onChange, stepMs);
      return () => clearInterval(timer);
    },
    () => Math.floor(Date.now() / stepMs) * stepMs,
    () => 0,
  );
}

/** What `useRequest` has so far. */
export interface RequestResult<T> {
  /** The newest answer, whichever request it came from: see `answeredKey`. */
  data: T | null;
  /** The key of the request that `data` answers. It differs from the wanted key while the next answer is on its way. */
  answeredKey: string | null;
  /** The failure of the request for the wanted key; cleared by a new key or a success. */
  error: unknown;
  /** When `data` was answered (ms since the epoch); null while there is none. */
  updatedAt: number | null;
  /** True until the request for the wanted key has been answered or has failed. */
  loading: boolean;
  refresh: () => void;
}

/**
 * Fetch when `key` changes, and again every `refreshMs`, both only while the page is visible. An answer for a key
 * that is no longer wanted is dropped. The previous answer stays in `data` while the next is fetched,
 * so that a screen can dim instead of blanking between two days or two hours. A null key fetches
 * nothing. `delayMs` waits that long first, so that a run of quick changes makes one request.
 */
export function useRequest<T>(
  key: string | null,
  fetcher: (signal: AbortSignal) => Promise<T>,
  options: { refreshMs?: number; delayMs?: number } = {},
): RequestResult<T> {
  const { refreshMs, delayMs = 0 } = options;
  const [state, setState] = useState<{ data: T | null; answeredKey: string | null; updatedAt: number | null; error: unknown; failedKey: string | null }>({
    data: null,
    answeredKey: null,
    updatedAt: null,
    error: null,
    failedKey: null,
  });
  const latest = useRef(fetcher);
  // Ask for the wanted key now (or once more when the request on its way for it is done).
  const ask = useRef<() => void>(() => undefined);
  useEffect(() => {
    latest.current = fetcher;
  });

  useEffect(() => {
    if (key === null) return;
    const flight = new SingleFlight<T>({
      fetcher: (signal) => latest.current(signal),
      onData: (data) => setState({ data, answeredKey: key, updatedAt: Date.now(), error: null, failedKey: null }),
      onError: (error) => setState((previous) => ({ ...previous, error, failedKey: key })),
    });
    // A key can change while nobody looks (the minute is part of some): the answer is owed until somebody does.
    let owed = false;
    const begin = () => {
      owed = document.hidden || sessionEnded();
      if (!owed) flight.ask();
    };
    let waiting: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      waiting = null;
      begin();
    }, delayMs);
    ask.current = () => {
      if (waiting === null) begin(); // otherwise the request about to be made is the one asked for
    };
    const lookedAt = () => {
      if (owed && !document.hidden) begin();
    };
    document.addEventListener("visibilitychange", lookedAt);
    const stopListening = onResumed(() => ask.current());
    return () => {
      if (waiting !== null) clearTimeout(waiting);
      document.removeEventListener("visibilitychange", lookedAt);
      stopListening();
      ask.current = () => undefined;
      flight.stop();
    };
  }, [key, delayMs]);

  useEffect(() => {
    if (key === null || !refreshMs) return;
    const timer = setInterval(() => {
      if (!document.hidden && !sessionEnded()) ask.current();
    }, refreshMs);
    return () => clearInterval(timer);
  }, [key, refreshMs]);

  const refresh = useCallback(() => ask.current(), []);
  return {
    data: state.data,
    answeredKey: state.answeredKey,
    updatedAt: state.updatedAt,
    error: state.failedKey === key ? state.error : null,
    loading: key !== null && state.answeredKey !== key && state.failedKey !== key,
    refresh,
  };
}
