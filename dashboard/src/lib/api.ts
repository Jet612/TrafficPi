import type {
  AuthState,
  CalibrationAnswer,
  CalibrationProbe,
  CalibrationConfig,
  EventOut,
  MailPreview,
  MailSchedule,
  MailState,
  MailTestResult,
  Me,
  Profile,
  ProfileCheck,
  ProfileOut,
  ProfileSaved,
  ReferenceSaved,
  ReviewState,
  Settings,
  SpeedStats,
  StatusResponse,
  StopHoursConfig,
  StopHoursSaved,
  StopHoursState,
  StopHoursStatus,
  StopOut,
  StopStats,
  StopSummary,
  SystemHistory,
  TodaySummary,
  TrafficStats,
  TrailDay,
  TrailPaths,
} from "./types";

/** An answer that is not a success. Status 0 means the server could not be reached at all. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterS?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** A request that has not been answered by then is given up, so that a page never waits for ever. */
export const TIMEOUT_MS = 20_000;
/** For what takes long on the Pi: sending a test mail waits for the provider. */
export const SLOW_TIMEOUT_MS = 60_000;

/** What to tell about a request that failed, in a sentence; `fallback` for a failure that is not the server's. */
export function failureText(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) return fallback;
  return error.status === 401 ? "Your session ended. Sign in, then try again." : error.message;
}

let ended = false;
const resumedListeners = new Set<() => void>();

/** Whether the session is over and nobody has signed in again yet. Nothing is polled meanwhile. */
export const sessionEnded = (): boolean => ended;

/** The server has said that the session is over: nothing is polled until somebody signs in again. */
export function markSessionEnded(): void {
  ended = true;
}

/** Somebody is signed in again: what was waiting goes on. */
export function markSessionResumed(): void {
  if (!ended) return;
  ended = false;
  resumedListeners.forEach((listener) => listener());
}

/** Called when the session is good again after it had ended. Returns an unsubscribe. */
export function onResumed(listener: () => void): () => void {
  resumedListeners.add(listener);
  return () => void resumedListeners.delete(listener);
}

const unauthorizedListeners = new Set<() => void>();

/** Called when a data request is refused because the session ended. Returns an unsubscribe. */
export function onUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => void unauthorizedListeners.delete(listener);
}

/** FastAPI errors are {"detail": "text"} or {"detail": [{"loc": [...], "msg": "text"}]}. */
export async function errorMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    const detail = (body as { detail?: unknown } | null)?.detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
      const messages = detail
        .map((item) => (item as { msg?: unknown } | null)?.msg)
        .filter((msg): msg is string => typeof msg === "string");
      if (messages.length > 0) return messages.join("; ");
    }
  } catch {
    // not JSON: fall through to the status line
  }
  return `${response.status} ${response.statusText}`.trim();
}

async function request<T>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  timeoutMs = TIMEOUT_MS,
): Promise<T> {
  // One controller for both reasons to stop: `AbortSignal.any` is newer than some of the phones this is read on.
  const limit = new AbortController();
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    limit.abort();
  }, timeoutMs);
  const stop = () => limit.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener("abort", stop);
  /** Whatever stopped the request: the caller's own abort is passed on, the rest is told as a failure. */
  const broken = (error: unknown): unknown => {
    if (signal?.aborted) return error;
    return new ApiError(0, late ? "The server did not answer in time" : "Cannot reach the server");
  };
  try {
    return await exchange<T>(method, path, body, limit.signal, broken);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

/** One request and the reading of its answer, until `signal` stops it; `broken` says what to make of that. */
async function exchange<T>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body: unknown,
  signal: AbortSignal,
  broken: (error: unknown) => unknown,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      headers: body === undefined ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (error) {
    throw broken(error);
  }
  if (response.status === 401 && !path.startsWith("/api/auth/")) {
    unauthorizedListeners.forEach((listener) => listener());
  }
  if (!response.ok) {
    const retryAfter = Number.parseInt(response.headers.get("Retry-After") ?? "", 10);
    throw new ApiError(response.status, await errorMessage(response), Number.isFinite(retryAfter) ? retryAfter : undefined);
  }
  if (response.status === 204) return undefined as T;
  try {
    return (await response.json()) as T;
  } catch (error) {
    throw broken(error); // the link broke, or the time ran out, in the middle of the answer
  }
}

/** Which passes to list: those in `[fromMs, toMs)`, and of those only what else is named. */
export interface StopsQuery {
  fromMs: number;
  toMs: number;
  /** Only these outcomes (all when missing or when every one is named is the same thing). */
  outcomes?: readonly string[];
  review?: "unreviewed" | "confirmed" | "false_positive" | "counted";
  sign?: string;
  limit?: number;
  beforeId?: number;
}

/** The query string of a list of stops: only what was asked for is in it. */
export function stopsQuery(query: StopsQuery): string {
  const params = new URLSearchParams({ from_ms: String(query.fromMs), to_ms: String(query.toMs) });
  if (query.outcomes !== undefined) params.set("outcome", query.outcomes.join(","));
  if (query.review !== undefined) params.set("review", query.review);
  if (query.sign !== undefined) params.set("sign", query.sign);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.beforeId !== undefined) params.set("before_id", String(query.beforeId));
  return params.toString();
}

/**
 * The server's endpoints. An answer that is not a success is thrown as an `ApiError`; a request
 * that was aborted through its `signal` throws what the browser does.
 */
export const api = {
  authState: () => request<AuthState>("GET", "/api/auth/state"),
  me: () => request<Me>("GET", "/api/auth/me"),
  login: (username: string, password: string) =>
    request<void>("POST", "/api/auth/login", { username, password }),
  logout: () => request<void>("POST", "/api/auth/logout"),
  status: (signal?: AbortSignal) => request<StatusResponse>("GET", "/api/status", undefined, signal),
  /** How the machine has been over the last `hours` hours (1 to 720): points to chart, and what is worth telling. */
  systemHistory: (hours: number, signal?: AbortSignal) =>
    request<SystemHistory>("GET", `/api/system/history?hours=${hours}`, undefined, signal),
  today: (signal?: AbortSignal) => request<TodaySummary>("GET", "/api/stats/today", undefined, signal),
  /** The newest counts (not the stops, which have their own list). */
  events: (limit: number, signal?: AbortSignal) =>
    request<EventOut[]>("GET", `/api/events?limit=${limit}&type=count`, undefined, signal),
  /** What vehicles did at stop signs in [fromMs, toMs), newest first; `beforeId` asks for the page after the one that ended there. */
  stops: (query: StopsQuery, signal?: AbortSignal) => request<StopOut[]>("GET", `/api/stops?${stopsQuery(query)}`, undefined, signal),
  stopSummary: (fromMs: number, toMs: number, signal?: AbortSignal) =>
    request<StopSummary>("GET", `/api/stops/summary?from_ms=${fromMs}&to_ms=${toMs}`, undefined, signal),
  /** How vehicles did at the stop signs over the last `days` local days, today included (0: since the first pass), at one sign if named. */
  stopStats: (days: number, sign?: string, signal?: AbortSignal) =>
    request<StopStats>("GET", `/api/stats/stops?days=${days}${sign === undefined ? "" : `&sign=${encodeURIComponent(sign)}`}`, undefined, signal),
  /** Vehicles counted over the last `days` local days, today included (0: since the first count). */
  trafficStats: (days: number, signal?: AbortSignal) => request<TrafficStats>("GET", `/api/stats/traffic?days=${days}`, undefined, signal),
  /** When stop signs are judged: what is saved, and what it means right now. */
  stopHours: (signal?: AbortSignal) => request<StopHoursState>("GET", "/api/stops/hours", undefined, signal),
  /** The whole setting, which replaces what is stored; the vision service is told (and the answer says whether it could be), and the new state comes back. */
  saveStopHours: (config: StopHoursConfig) => request<StopHoursSaved>("PUT", "/api/stops/hours", config),
  /** What a setting that is not saved yet would mean now (the sun's times for a place as it is typed); nothing is saved. */
  checkStopHours: (config: StopHoursConfig, signal?: AbortSignal) => request<StopHoursStatus>("POST", "/api/stops/hours/check", config, signal),
  /** What a person made of a stop event; null takes it back. */
  reviewStop: (id: number, state: ReviewState | null) => request<StopOut>("PUT", `/api/stops/${id}/review`, { state }),
  profile: (signal?: AbortSignal) => request<ProfileOut>("GET", "/api/profile", undefined, signal),
  /** `baseVersion` is the version the profile was made from: a server that has another by now refuses (409) instead of losing it. */
  saveProfile: (profile: Profile, baseVersion?: number) =>
    request<ProfileSaved>("PUT", baseVersion === undefined ? "/api/profile" : `/api/profile?base_version=${baseVersion}`, profile),
  /** Whether a document (a file being imported) is a usable profile; nothing is saved. */
  checkProfile: (document: unknown) => request<ProfileCheck>("POST", "/api/profile/check", document),
  /**
   * What a calibration that is not saved yet means: how long the map finds each known
   * distance, how many metres a pixel is at each probe, and where speeds will be given. A calibration
   * that makes no sense is answered with the reason, not with an error.
   */
  calibrationReport: (calibration: CalibrationConfig, probes: CalibrationProbe[], signal?: AbortSignal) =>
    request<CalibrationAnswer>("POST", "/api/calibration/report", { calibration, probes }, signal),
  /** How fast the vehicles counted over the last `days` local days were going (0: since the first count), at one counting line if named. */
  speedStats: (days: number, line?: string, signal?: AbortSignal) =>
    request<SpeedStats>("GET", `/api/stats/speeds?days=${days}${line === undefined ? "" : `&line=${encodeURIComponent(line)}`}`, undefined, signal),
  /** Keep the camera's current view as the picture the lines and zones are drawn on. */
  captureReference: () => request<ReferenceSaved>("POST", "/api/profile/reference"),
  settings: (signal?: AbortSignal) => request<Settings>("GET", "/api/settings", undefined, signal),
  /** Every member of the settings, which replace what is stored. */
  saveSettings: (settings: Settings) => request<Settings>("PUT", "/api/settings", settings),
  /** The daily email: when it goes, to whom, whether a key is stored (never the key), and how the latest mails went. */
  mail: (signal?: AbortSignal) => request<MailState>("GET", "/api/mail", undefined, signal),
  /** Every member of the schedule, which replace what is stored; the new state comes back. */
  saveMailSchedule: (schedule: MailSchedule) => request<MailState>("PUT", "/api/mail/schedule", schedule),
  addMailRecipient: (address: string) => request<MailState>("POST", "/api/mail/recipients", { address }),
  removeMailRecipient: (id: number) => request<MailState>("DELETE", `/api/mail/recipients/${id}`),
  /** Send a test mail to one recipient now; says whether it got through, and why not if it did not. */
  testMail: (id: number) => request<MailTestResult>("POST", `/api/mail/recipients/${id}/test`, undefined, undefined, SLOW_TIMEOUT_MS),
  /** The provider's key: write-only. It is sent once, kept on the Pi, and never given back. */
  setMailKey: (key: string) => request<MailState>("PUT", "/api/mail/key", { key }),
  removeMailKey: () => request<MailState>("DELETE", "/api/mail/key"),
  /** The mail as it would be made now, for the past 24 hours. Nothing is sent. */
  mailPreview: (signal?: AbortSignal) => request<MailPreview>("GET", "/api/mail/preview", undefined, signal, SLOW_TIMEOUT_MS),
  /** A local day ("2026-10-09"; today where the camera is, if none) by the hour: when trails began. */
  trailsDay: (day?: string, signal?: AbortSignal) =>
    request<TrailDay>("GET", day === undefined ? "/api/trails/day" : `/api/trails/day?day=${encodeURIComponent(day)}`, undefined, signal),
  /** The paths of the trails that began in [fromMs, toMs): all of them, or an even sample if there are very many. */
  trails: (fromMs: number, toMs: number, signal?: AbortSignal) =>
    request<TrailPaths>("GET", `/api/trails?from_ms=${fromMs}&to_ms=${toMs}`, undefined, signal),
};

/** The picture the profile was drawn on. `takenAt` changes when it is replaced, so a new one is fetched. */
export const referencePictureUrl = (takenAt: number): string => `/api/profile/reference.jpg?v=${takenAt}`;

/** What the camera sees now. `nonce` makes the browser ask again. */
export const snapshotUrl = (nonce: number): string => `/api/snapshot.jpg?t=${nonce}`;
