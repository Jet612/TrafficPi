import type { components } from "./api-types";
import { parseDrift, type DriftStatus } from "./drift";

type Schemas = components["schemas"];

// Shapes of the REST API, generated from its OpenAPI schema (scripts/gen_api_types.sh).
/** Whether anyone can log in yet: `GET /api/auth/state`. */
export type AuthState = Schemas["AuthState"];
/** Who is logged in, and what they may watch from here: `GET /api/auth/me`. */
export type Me = Schemas["Me"];
/** How the services and the machine are now: `GET /api/status`. */
export type StatusResponse = Schemas["StatusResponse"];
/** The accelerator chip, in `VisionStatus`. */
export type AcceleratorStatus = Schemas["AcceleratorStatus"];
/** What the data directory holds, in `StatusResponse`. */
export type DataUsage = Schemas["DataUsage"];
/** The newest backup, in `StatusResponse`. */
export type BackupInfo = Schemas["BackupInfo"];
/** What the installer's memory test found, in `StatusResponse`. */
export type MemoryTest = Schemas["MemoryTest"];
/** How the machine was over some hours: `GET /api/system/history`. */
export type SystemHistory = Schemas["SystemHistory"];
/** One stretch of time, in `SystemHistory`. */
export type HealthPoint = Schemas["HealthPoint"];
/** Something that went on for a while, in `SystemHistory`. */
export type HealthEpisode = Schemas["HealthEpisode"];
/** The whole period in a few figures, in `SystemHistory`. */
export type HealthSummary = Schemas["HealthSummary"];
/** The vehicles counted on this local day so far: `GET /api/stats/today`. */
export type TodaySummary = Schemas["TodaySummary"];
/** What one counting line counted, in `TodaySummary` and `TrafficStats`. */
export type LineTotals = Schemas["LineTotals"];
/** A count or a stop, in the answer of `GET /api/events`. */
export type EventOut = Schemas["EventOut"];
/** The profile as it is saved: `GET /api/profile`. */
export type ProfileOut = Schemas["ProfileOut"];
/** The answer of `PUT /api/profile`. */
export type ProfileSaved = Schemas["ProfileSaved"];
/** Whether a document is a usable profile: `POST /api/profile/check`. */
export type ProfileCheck = Schemas["ProfileCheck"];
/** The answer of `POST /api/profile/reference`. */
export type ReferenceSaved = Schemas["ReferenceSaved"];
/** Everything drawn on the picture: lines, zones, stop signs and the speed calibration. */
export type Profile = Schemas["Profile"];
/** A counting line, in `Profile`. */
export type LineConfig = Schemas["CountingLineConfig"];
/** A detection zone or an exclusion zone, in `Profile`. */
export type ZoneConfig = Schemas["ZoneConfig"];
/** A stop sign, in `Profile`. */
export type StopSignConfig = Schemas["StopSignConfig"];
/** The speed calibration: a rectangle on the road with its size, and known distances that test it. */
export type CalibrationConfig = NonNullable<Profile["calibration"]>;
/** A known distance, in `CalibrationConfig`. */
export type CheckConfig = CalibrationConfig["checks"][number];
/** What follows from a calibration, or why nothing does: `POST /api/calibration/report`. */
export type CalibrationAnswer = Schemas["CalibrationAnswer"];
/** What follows from a calibration, in `CalibrationAnswer`. */
export type CalibrationReport = Schemas["CalibrationReport"];
/** A place in the picture that the report is asked about. */
export type CalibrationProbe = Schemas["CalibrationProbe"];
/** How far a distance can be believed over the picture, in `CalibrationReport`. */
export type CalibrationGrid = Schemas["CalibrationGrid"];
/** How fast the vehicles counted over some days were going: `GET /api/stats/speeds`. */
export type SpeedStats = Schemas["SpeedStats"];
/** What the vision service measures about the machine, in `VisionStatus` and `LiveState`. */
export type SystemMetrics = Schemas["SystemMetrics"];
/** What the vision service says of itself, in `StatusResponse`. */
export type VisionStatus = Schemas["VisionStatus"];
/** When the trails of one day began, by the hour: `GET /api/trails/day`. */
export type TrailDay = Schemas["TrailDay"];
/** One hour, in `TrailDay`. */
export type TrailHour = Schemas["TrailHour"];
/** One vehicle's path, in `TrailPaths`. */
export type TrailPath = Schemas["TrailPath"];
/** The paths of the trails that began in a range: `GET /api/trails`. */
export type TrailPaths = Schemas["TrailPaths"];
/** The general and storage settings: `GET` and `PUT /api/settings`. */
export type Settings = Schemas["Settings"];
/** Everything about the daily email: `GET /api/mail`, and the answer to each change under it. */
export type MailState = Schemas["MailState"];
/** When the daily email goes and who it is from, in `MailState`. */
export type MailSchedule = Schemas["MailScheduleBody"];
/** Someone who gets the daily email, in `MailState`. */
export type MailRecipient = Schemas["MailRecipientOut"];
/** One scheduled mail, in `MailState`. */
export type MailSend = Schemas["MailSendOut"];
/** What became of a test mail: `POST /api/mail/recipients/{id}/test`. */
export type MailTestResult = Schemas["MailTestResult"];
/** The mail as it would be made now: `GET /api/mail/preview`. */
export type MailPreview = Schemas["MailPreview"];
/** What one vehicle did at one stop sign, in the answer of `GET /api/stops`. */
export type StopOut = Schemas["StopOut"];
/** The stop events of a range, by their outcome: `GET /api/stops/summary`. */
export type StopSummary = Schemas["StopSummary"];
/** The stop events with one outcome, in `StopSummary`. */
export type StopTotals = Schemas["StopTotals"];
/** How vehicles did at the stop signs over some days: `GET /api/stats/stops`. */
export type StopStats = Schemas["StopStats"];
/** The fastest speed of some passes, in `StopStats`. */
export type SpeedEstimate = Schemas["SpeedEstimate"];
/** The vehicles counted over some days: `GET /api/stats/traffic`. */
export type TrafficStats = Schemas["TrafficStats"];
/** When stop signs are judged, in `StopHoursState`; the body of `PUT /api/stops/hours`. */
export type StopHoursConfig = Schemas["StopHoursConfig"];
/** One range of hours, in `StopHoursConfig`. */
export type StopHoursRange = Schemas["StopHoursRange"];
/** The sun on one date, in `StopHoursStatus`. */
export type StopHoursDay = Schemas["StopHoursDay"];
/** What the hours mean right now, in `StopHoursState`: `POST /api/stops/hours/check`. */
export type StopHoursStatus = Schemas["StopHoursStatus"];
/** When stop signs are judged, and what that means now: `GET /api/stops/hours`. */
export type StopHoursState = Schemas["StopHoursState"];
/** The answer of `PUT /api/stops/hours`. */
export type StopHoursSaved = Schemas["StopHoursSaved"];
/** What a pass at a stop sign was judged to be. */
export type StopOutcome = StopOut["outcome"];
/** What a person said of a pass (null, which `StopOut` also has, is nothing yet). */
export type ReviewState = NonNullable<StopOut["review"]>;

/**
 * The live socket is not part of OpenAPI, so its messages are described here. They come from
 * `LiveState.snapshot()` in backend/trafficpi/vision/service.py, relayed by the API; the API also
 * sends {"type": "offline"} while it cannot reach the vision service. Boxes and points are
 * fractions (0-1) of the frame, with y pointing down.
 */
export interface LiveTrack {
  id: number;
  label: string;
  score: number;
  box: [number, number, number, number]; // x0, y0, x1, y1
  velocity: [number, number];
  confirmed: boolean;
  /** How fast it is going in metres a second over the last second, when the camera is calibrated and the speed can be believed. */
  speed_ms?: number;
}

/** A counting line in use: forward is from the left of a -> b to its right. */
export interface LiveLine {
  id: string;
  name: string;
  a: [number, number];
  b: [number, number];
}

/** An area of the picture the pipeline looks at (detection) or ignores (exclusion). */
export interface LiveZone {
  id: string;
  name: string;
  kind: "detection" | "exclusion";
  points: [number, number][];
}

/** A stop sign: the road where a stop counts, and the line that ends it. `direction` +1 is the way through to the right of a -> b. */
export interface LiveStopSign {
  id: string;
  name: string;
  approach: [number, number][];
  a: [number, number];
  b: [number, number];
  direction: 1 | -1;
}

/** A vehicle that was counted lately. */
export interface LiveEvent {
  t: number; // ms since the epoch
  line: string;
  direction: number; // +1 or -1
  class: string;
  track: number;
}

/** Everything the live view shows, at one moment. */
export interface LiveState {
  type: "state";
  uptime_s: number;
  updated_ms: number;
  frame: number;
  fps: number;
  camera: { ok: boolean; error: string | null };
  detector: string;
  profile_version: number;
  lines: LiveLine[];
  zones: LiveZone[];
  stop_signs: LiveStopSign[];
  tracks: LiveTrack[];
  events: LiveEvent[];
  system: SystemMetrics;
  /** What the camera-drift check has found; null from a service that keeps no check. */
  drift: DriftStatus | null;
}

/** What the live socket says: how things are, or that the vision service cannot be reached. */
export type LiveMessage = LiveState | { type: "offline" };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function pair(value: unknown): [number, number] | null {
  return Array.isArray(value) && value.length === 2 && value.every(isNumber)
    ? [value[0] as number, value[1] as number]
    : null;
}

function quad(value: unknown): [number, number, number, number] | null {
  return Array.isArray(value) && value.length === 4 && value.every(isNumber)
    ? [value[0] as number, value[1] as number, value[2] as number, value[3] as number]
    : null;
}

function parseTrack(value: unknown): LiveTrack | null {
  if (!isRecord(value) || !isNumber(value.id) || typeof value.label !== "string") return null;
  const box = quad(value.box);
  if (!box) return null;
  return {
    id: value.id,
    label: value.label,
    score: isNumber(value.score) ? value.score : 0,
    box,
    velocity: pair(value.velocity) ?? [0, 0],
    confirmed: value.confirmed === true,
    ...(isNumber(value.speed_ms) && value.speed_ms >= 0 ? { speed_ms: value.speed_ms } : {}),
  };
}

function parseLine(value: unknown): LiveLine | null {
  if (!isRecord(value) || typeof value.id !== "string") return null;
  const a = pair(value.a);
  const b = pair(value.b);
  if (!a || !b) return null;
  return { id: value.id, name: typeof value.name === "string" ? value.name : "", a, b };
}

/** A zone with a corner that is not a pair of numbers is dropped whole: half an outline would mislead. */
function parseZone(value: unknown): LiveZone | null {
  if (!isRecord(value) || typeof value.id !== "string") return null;
  if (value.kind !== "detection" && value.kind !== "exclusion") return null;
  if (!Array.isArray(value.points) || value.points.length < 3) return null;
  const points: [number, number][] = [];
  for (const raw of value.points) {
    const point = pair(raw);
    if (!point) return null;
    points.push(point);
  }
  return { id: value.id, name: typeof value.name === "string" ? value.name : "", kind: value.kind, points };
}

function parseStopSign(value: unknown): LiveStopSign | null {
  if (!isRecord(value) || typeof value.id !== "string") return null;
  const a = pair(value.a);
  const b = pair(value.b);
  if (!a || !b || !Array.isArray(value.approach) || value.approach.length < 3) return null;
  const approach: [number, number][] = [];
  for (const raw of value.approach) {
    const point = pair(raw);
    if (!point) return null;
    approach.push(point);
  }
  return { id: value.id, name: typeof value.name === "string" ? value.name : "", approach, a, b, direction: value.direction === -1 ? -1 : 1 };
}

function parseEvent(value: unknown): LiveEvent | null {
  if (!isRecord(value) || !isNumber(value.t) || typeof value.line !== "string") return null;
  return {
    t: value.t,
    line: value.line,
    direction: value.direction === -1 ? -1 : 1,
    class: typeof value.class === "string" ? value.class : "",
    track: isNumber(value.track) ? value.track : -1,
  };
}

function list<T>(value: unknown, parse: (item: unknown) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  return value.map(parse).filter((item): item is T => item !== null);
}

/** Read one socket message. Malformed input gives null, and bad entries in a list are dropped. */
export function parseLiveMessage(text: string): LiveMessage | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(data)) return null;
  if (data.type === "offline") return { type: "offline" };
  if (data.type !== "state") return null;
  const camera = isRecord(data.camera) ? data.camera : {};
  const system = isRecord(data.system) ? data.system : {};
  return {
    type: "state",
    uptime_s: isNumber(data.uptime_s) ? data.uptime_s : 0,
    updated_ms: isNumber(data.updated_ms) ? data.updated_ms : 0,
    frame: isNumber(data.frame) ? data.frame : -1,
    fps: isNumber(data.fps) ? data.fps : 0,
    camera: {
      ok: camera.ok === true,
      error: typeof camera.error === "string" ? camera.error : null,
    },
    detector: typeof data.detector === "string" ? data.detector : "",
    profile_version: isNumber(data.profile_version) ? data.profile_version : 0,
    lines: list(data.lines, parseLine),
    zones: list(data.zones, parseZone),
    stop_signs: list(data.stop_signs, parseStopSign),
    tracks: list(data.tracks, parseTrack),
    events: list(data.events, parseEvent),
    system: {
      cpu_cores: isNumber(system.cpu_cores) ? system.cpu_cores : null,
      cpu_percent: isNumber(system.cpu_percent) ? system.cpu_percent : null,
      rss_mb: isNumber(system.rss_mb) ? system.rss_mb : null,
      soc_temp_c: isNumber(system.soc_temp_c) ? system.soc_temp_c : null,
      throttled_now: strings(system.throttled_now),
      throttled_since_boot: strings(system.throttled_since_boot),
    },
    drift: parseDrift(data.drift),
  };
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}
