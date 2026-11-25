"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, failureText, markSessionEnded, markSessionResumed, onUnauthorized } from "@/lib/api";
import { SingleFlight } from "@/lib/poller";
import { afterRefusal, afterUnreachable, type SessionStatus } from "@/lib/session-status";
import type { Me } from "@/lib/types";

/** Whether someone is logged in, as far as the server could be asked (lib/session-status). */
export type { SessionStatus };

interface Session {
  status: SessionStatus;
  username: string | null;
  /** Whether a user exists at all; false means the password has not been set yet. */
  configured: boolean | null;
  /** Whether this page was reached through Cloudflare. */
  remote: boolean;
  /** Whether this viewer may open the continuous live video: always at home, from outside only if the owner allowed it. */
  liveVideo: boolean;
  signIn: (username: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** Why signing out did not work, if it did not: the session is then still good. */
  signOutProblem: string | null;
  dismissSignOutProblem: () => void;
  /** Ask the server again whether this session is still good. */
  recheck: () => void;
}

const SessionContext = createContext<Session | null>(null);

/** The session. Throws where there is no `SessionProvider` above. */
export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession needs a SessionProvider above it");
  return session;
}

/** What the server said to "who am I?": nobody, or somebody; and which sign-in or sign-out it was asked after. */
interface Check {
  started: number;
  me: Me | null;
  configured: boolean | null;
}

/** How often the page asks by itself while it cannot reach the Pi, or while the session is over (somebody may sign in in another tab). */
const UNREACHABLE_RETRY_MS = 5000;
const EXPIRED_RETRY_MS = 15_000;

/** Asks the server once who is logged in, and notices when the session ends. */
export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<{
    status: SessionStatus;
    username: string | null;
    configured: boolean | null;
    remote: boolean;
    liveVideo: boolean;
  }>({
    status: "loading",
    username: null,
    configured: null,
    remote: false,
    liveVideo: true,
  });
  const [signOutProblem, setSignOutProblem] = useState<string | null>(null);
  // Signing in or out is newer than any answer that was already on its way to "is this session good?".
  const epoch = useRef(0);

  // One check at a time: a page whose session has ended is told so by every request it makes.
  const flight = useRef<SingleFlight<Check> | null>(null);
  const recheck = useCallback(() => {
    flight.current ??= new SingleFlight<Check>({
      fetcher: async () => {
        const started = epoch.current;
        try {
          return { started, me: await api.me(), configured: true };
        } catch (error) {
          if (!(error instanceof ApiError && error.status === 401)) throw error;
          const auth = await api.authState().catch(() => null);
          return { started, me: null, configured: auth?.configured ?? null };
        }
      },
      onData: ({ started, me, configured }) => {
        if (epoch.current !== started) return;
        if (me !== null) {
          // (An older server does not send the two: then nobody is remote, and video is allowed.)
          setState((s) => ({ ...s, status: "authenticated", username: me.username, remote: me.remote === true, liveVideo: me.live_video !== false }));
          markSessionResumed();
          return;
        }
        setState((s) => {
          const status = afterRefusal(s.status);
          return { ...s, status, username: status === "expired" ? s.username : null, configured: configured ?? s.configured };
        });
      },
      onError: () => setState((s) => ({ ...s, status: afterUnreachable(s.status) })),
    });
    flight.current.ask();
  }, []);

  useEffect(() => {
    // Ask the server who we are once, when the page opens.
    recheck();
    // A refused request says that the session is over; ask, rather than believe one that may have been on its way since before a sign-in.
    return onUnauthorized(recheck);
  }, [recheck]);

  const { status } = state;
  useEffect(() => {
    if (status === "expired") markSessionEnded();
    if (status !== "expired" && status !== "unreachable") return;
    const timer = setInterval(
      () => {
        if (!document.hidden) recheck();
      },
      status === "expired" ? EXPIRED_RETRY_MS : UNREACHABLE_RETRY_MS,
    );
    const onVisibility = () => {
      if (!document.hidden) recheck();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [status, recheck]);

  const signIn = useCallback(async (username: string, password: string) => {
    await api.login(username, password);
    const { username: name, remote, live_video } = await api.me();
    epoch.current += 1;
    setState((s) => ({ ...s, status: "authenticated", username: name, remote: remote === true, liveVideo: live_video !== false }));
    markSessionResumed();
  }, []);

  const signOut = useCallback(async () => {
    setSignOutProblem(null);
    try {
      await api.logout();
    } catch (error) {
      // A session that is already over is as good as signed out; after anything else it is still good.
      if (!(error instanceof ApiError && error.status === 401)) {
        setSignOutProblem(failureText(error, "Something went wrong"));
        return;
      }
    }
    epoch.current += 1;
    setState((s) => ({ ...s, status: "anonymous", username: null }));
  }, []);

  const dismissSignOutProblem = useCallback(() => setSignOutProblem(null), []);

  const value = useMemo<Session>(
    () => ({ ...state, signIn, signOut, signOutProblem, dismissSignOutProblem, recheck }),
    [state, signIn, signOut, signOutProblem, dismissSignOutProblem, recheck],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
