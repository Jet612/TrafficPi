"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUp, Check, ChevronRight, ImageOff, Play } from "lucide-react";
import { ReviewButtons, ReviewKey } from "@/components/review-buttons";
import { StopHoursNote } from "@/components/stop-hours-note";
import { StopViewer } from "@/components/stop-viewer";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, CardSubtitle, CardTitle } from "@/components/ui/card";
import { ClassIcon } from "@/components/ui/class-icon";
import { InfoTip } from "@/components/ui/info-tip";
import { OUTCOME_ICON } from "@/components/ui/outcome-icon";
import { METRIC_SIZE } from "@/components/ui/stat";
import { Segmented } from "@/components/ui/segmented";
import { StatusBadge } from "@/components/ui/status";
import { useStats } from "@/components/stats-provider";
import { api, failureText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { classSingular } from "@/lib/classes";
import { OUTCOME_COLOR } from "@/lib/data";
import { formatCount, fullTimeText } from "@/lib/format";
import { useNow, usePersistentState, useRequest } from "@/lib/hooks";
import { MEASURED_CAVEAT } from "@/lib/speed";
import {
  NEEDS_REVIEW,
  OUTCOMES,
  OUTCOME_LABEL,
  OUTCOME_LEVEL,
  PERIOD_OPTIONS,
  REVIEW_FILTERS,
  counted,
  holdOrder,
  isDefaultOutcomes,
  listTotal,
  listedPasses,
  nextReview,
  numbersText,
  pagedPasses,
  passText,
  passesOf,
  periodRange,
  reviewProgress,
  reviewQuery,
  rowTimeText,
  sharedTimes,
  signLabel,
  summarySentence,
  toggleOutcome,
  unkeptEvidence,
  type Period,
  type ReviewAnswer,
  type ReviewFilter,
} from "@/lib/stops";
import type { ReviewState, StopOut, StopOutcome } from "@/lib/types";

const PAGE = 10;
const REFRESH_MS = 15_000;
const EMPTY: ReadonlySet<number> = new Set();
/** How long after a press the list may move again: time for the click that the press becomes. */
const RELEASE_MS = 400;

/** An answer to the list, with what it answers: it stays on screen while the next one is on its way, and must not be taken for it. */
interface ListAnswer {
  view: string;
  limit: number;
  /** When it was asked for, against the reviews made since. */
  askedAt: number;
  rows: StopOut[];
}

const EMPTY_LIST: ListAnswer = { view: "", limit: 0, askedAt: 0, rows: [] };

/**
 * The passes at the stop signs: how many of each, the list of them, and what a person makes of
 * each.
 */
export function StopsCard() {
  const [stored, setStored] = usePersistentState<{ period?: Period }>("trafficpi.stops", {});
  const period: Period = stored.period ?? "day";
  const [selected, setSelected] = useState<readonly StopOutcome[]>(NEEDS_REVIEW);
  const [review, setReview] = useState<ReviewFilter>("all");
  const [sign, setSign] = useState<string>("all");
  const [limit, setLimit] = useState(PAGE);
  const [answers, setAnswers] = useState<ReadonlyMap<number, ReviewAnswer>>(() => new Map());
  /** The passes reviewed in the view named by `view`: they stay in the list until the view changes. */
  const [kept, setKept] = useState<{ view: string; ids: ReadonlySet<number> }>({ view: "", ids: new Set() });
  const [reviewing, setReviewing] = useState<ReadonlySet<number>>(() => new Set());
  const [problem, setProblem] = useState<string | null>(null);
  /** The pass in the window. The pass itself, not its place in the list: it stays open when newer ones push it off the page. */
  const [viewing, setViewing] = useState<StopOut | null>(null);
  /** The rows on show since somebody put a finger or the keyboard in the list: until they leave, it does not move. */
  const [held, setHeld] = useState<{ view: string; rows: readonly StopOut[] } | null>(null);
  const listBox = useRef<HTMLDivElement>(null);
  const pressing = useRef(false);
  /** The row to put the keyboard on when the list has changed (after Show more, and after the new passes were brought in). */
  const focusRow = useRef<number | null>(null);
  const zone = useStats().today?.timezone ?? null; // null until it is known: no time is told in UTC meanwhile
  const now = useNow(60_000); // 0 until the browser has the time: nothing is asked before that
  const { fromMs, toMs } = useMemo(() => periodRange(period, now), [period, now]);

  const profile = useRequest("profile", (signal) => api.profile(signal), { refreshMs: 60_000 });
  const signs = profile.data?.profile.stop_signs ?? [];
  const settings = useRequest("settings", (signal) => api.settings(signal), { refreshMs: 60_000 });
  const units = settings.data?.units ?? "mph";

  const summary = useRequest(
    now === 0 ? null : `stops-summary:${fromMs}:${toMs}`,
    async (signal) => ({ period, totals: await api.stopSummary(fromMs, toMs, signal) }),
    { refreshMs: REFRESH_MS },
  );
  // The numbers of another period are dimmed until this one's come, and not shown at all if they do not.
  const summaryStale = summary.data !== null && summary.data.period !== period;
  const totals = summary.data === null || (summaryStale && summary.error !== null) ? null : summary.data.totals;

  const query = {
    fromMs,
    toMs,
    outcomes: selected,
    review: reviewQuery(review),
    sign: sign === "all" ? undefined : sign,
  };
  // What is listed is chosen by these; the page of rows and the time window move on without changing the view.
  const view = `${period}|${selected.join(",")}|${review}|${sign}`;
  /** The view whose list could not be had: the request changes with the minute, and its failure must not come and go with it. */
  const [failedView, setFailedView] = useState<string | null>(null);
  const listKey = now === 0 || selected.length === 0 ? null : `stops:${JSON.stringify(query)}:${limit}`;
  const list = useRequest<ListAnswer>(
    listKey,
    async (signal) => {
      const askedAt = Date.now();
      try {
        const rows = await pagedPasses(limit, (count, beforeId) => api.stops({ ...query, limit: count, beforeId }, signal));
        if (!signal.aborted) setFailedView(null);
        return { view, limit, askedAt, rows };
      } catch (error) {
        if (!signal.aborted) setFailedView(view);
        throw error;
      }
    },
    { refreshMs: REFRESH_MS },
  );
  const stale = list.data !== null && list.data.view !== view;
  const troubled = failedView === view;
  const failed = troubled && (list.data === null || stale); // nothing to show for this view
  const keptHere = kept.view === view ? kept.ids : EMPTY;
  const answer = listKey === null ? EMPTY_LIST : (list.data ?? EMPTY_LIST);
  const latest = useMemo(() => listedPasses(answer.rows, answer.askedAt, answers, keptHere, answer.limit), [answer, answers, keptHere]);
  const heldRows = held !== null && held.view === view && !stale ? held.rows : null;
  const { rows, fresh } = useMemo(() => holdOrder(heldRows, latest, answers), [heldRows, latest, answers]);
  const twins = useMemo(() => sharedTimes(rows, zone, now), [rows, zone, now]);
  const more = answer.rows.length >= answer.limit || limit > answer.limit;

  const hold = () => {
    if (!stale) setHeld((current) => (current?.view === view ? current : { view, rows }));
  };
  const focusInList = () => listBox.current?.contains(document.activeElement) ?? false;

  // A press is over when the finger or the button is up, anywhere, and a little later: the click it becomes must find the row still there.
  useEffect(() => {
    let timer: number | undefined;
    const onUp = () => {
      if (!pressing.current) return;
      pressing.current = false;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!pressing.current && !listBox.current?.contains(document.activeElement) && document.querySelector("dialog[open]") === null) setHeld(null);
      }, RELEASE_MS);
    };
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, []);

  // The button that was pressed (Show more, Show new) may be gone with the change it made: the keyboard goes on to the row it brought.
  useEffect(() => {
    const at = focusRow.current;
    if (at === null || list.loading) return;
    focusRow.current = null;
    const items = [...(listBox.current?.querySelectorAll<HTMLElement>("li > button") ?? [])];
    if (items.length > at) items[at]?.focus();
    else if (document.activeElement === null || document.activeElement === document.body) items.at(-1)?.focus(); // nothing came, and the button is gone
  }, [rows, list.loading]);

  async function make(row: StopOut, pressed: ReviewState) {
    setProblem(null);
    setReviewing((current) => new Set(current).add(row.id));
    try {
      const updated = await api.reviewStop(row.id, nextReview(row.review, pressed));
      setAnswers((current) => new Map(current).set(updated.id, { row: updated, at: Date.now() }));
      setKept((current) => ({ view, ids: new Set(current.view === view ? current.ids : EMPTY).add(updated.id) }));
      summary.refresh();
      list.refresh();
    } catch (error) {
      setProblem(failureText(error, "Could not save that."));
    } finally {
      setReviewing((current) => {
        const next = new Set(current);
        next.delete(row.id);
        return next;
      });
    }
  }

  const viewed = viewing === null ? -1 : rows.findIndex((row) => row.id === viewing.id);
  const viewedRow = viewing === null ? null : (rows[viewed] ?? answers.get(viewing.id)?.row ?? viewing);
  const everything = totals?.outcomes ?? [];
  const noSigns = profile.data !== null && signs.length === 0;
  const nothingEver = noSigns && everything.every((one) => one.total === 0);
  const total = totals === null || summaryStale ? null : listTotal(totals, selected, review, sign !== "all");
  const changed = !isDefaultOutcomes(selected) || review !== "all" || sign !== "all";
  const unkept = settings.data ? unkeptEvidence(settings.data, selected) : [];
  const anyPicture = rows.some((row) => row.snapshot_url !== null || row.clip_url !== null);

  function reset() {
    setSelected(NEEDS_REVIEW);
    setReview("all");
    setSign("all");
    setLimit(PAGE);
  }

  return (
    <Card>
      <CardHeader>
        <div className="min-w-0 flex-1 basis-60">
          <CardTitle>Stop signs</CardTitle>
          <CardSubtitle data-testid="stops-headline">
            {totals !== null && !summaryStale ? summarySentence(totals) : summary.error !== null ? "The numbers could not be loaded." : "Loading…"}
          </CardSubtitle>
        </div>
        <Segmented
          label="Period"
          value={period}
          options={PERIOD_OPTIONS.map(({ value, label }) => ({ value, label }))}
          onChange={(value) => {
            setStored({ ...stored, period: value });
            setLimit(PAGE);
          }}
        />
      </CardHeader>
      <CardBody>
        {nothingEver ? (
          <p className="max-w-2xl py-6 text-sm text-ink-2">
            No stop sign is set up yet.{" "}
            <Link prefetch={false} href="/setup/" className="font-medium text-accent underline underline-offset-2">
              Add one on the Setup page
            </Link>{" "}
            to see whether vehicles stop before its line.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-4">
            <StopHoursNote />
            {/* The tiles are the one control for which outcomes to list: each can be pressed on or off. */}
            <ul aria-label="Outcomes" className="grid grid-cols-2 gap-2 md:grid-cols-4">
              {OUTCOMES.map((outcome) => {
                const mine = everything.find((candidate) => candidate.outcome === outcome);
                const pressed = selected.includes(outcome);
                const progress = mine && outcome !== "stopped" ? reviewProgress(mine) : null;
                const Icon = OUTCOME_ICON[outcome];
                return (
                  <li key={outcome}>
                    <button
                      type="button"
                      aria-pressed={pressed}
                      onClick={() => {
                        setSelected(toggleOutcome(selected, outcome));
                        setLimit(PAGE);
                      }}
                      className={cn(
                        "flex h-full w-full flex-col rounded-lg border px-3 py-2.5 text-left transition-colors",
                        pressed ? "border-accent bg-accent-wash text-ink" : "border-edge bg-surface text-ink-2 hover:bg-sunken",
                      )}
                    >
                      <span className="flex items-start gap-1.5 text-sm">
                        <Icon className="mt-0.5 size-4 shrink-0" style={{ color: OUTCOME_COLOR[outcome] }} aria-hidden="true" />
                        {OUTCOME_LABEL[outcome]}
                        <span className="ml-auto mt-0.5 grid size-4 shrink-0 place-items-center" aria-hidden="true">
                          {pressed && <Check className="size-4 text-accent" />}
                        </span>
                      </span>
                      <span className={cn(METRIC_SIZE.tile, "mt-1 tabular-nums transition-opacity", summaryStale && "opacity-60")} data-testid={`outcome-${outcome}`}>
                        {mine ? formatCount(counted(mine)) : "–"}
                      </span>
                      {/* Said only once a review has begun: before that it would repeat the number above it on every tile. */}
                      {progress !== null && progress.reviewed > 0 && (
                        <span className="mt-2 block">
                          <span className="block h-1 w-full overflow-hidden rounded-full bg-sunken" aria-hidden="true">
                            <span data-mark className="block h-full rounded-full bg-accent" style={{ width: `${Math.round(progress.fraction * 100)}%` }} />
                          </span>
                          <span className="mt-1 block text-xs text-ink-2">{progress.waiting === 0 ? "All reviewed" : `${formatCount(progress.waiting)} need review`}</span>
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>

            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-ink-2" data-testid="stops-showing">
                {selected.length === 0 ? (
                  "Pick at least one of the outcomes above to see the passes."
                ) : (
                  <>
                    {total === null ? "Newest first" : `Showing ${formatCount(total)} ${total === 1 ? "pass" : "passes"} · newest first`}
                    <InfoTip>A pass is one vehicle reaching a stop sign. All leaves out the passes called false alarms; they are under False alarms.</InfoTip>
                  </>
                )}
                {changed && (
                  <>
                    <span aria-hidden="true">·</span>
                    <button type="button" onClick={reset} className="font-medium text-accent underline underline-offset-2">
                      Reset
                    </button>
                  </>
                )}
              </p>
              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-3">
                <Segmented
                  label="Review status"
                  value={review}
                  options={REVIEW_FILTERS}
                  onChange={(value) => {
                    setReview(value);
                    setLimit(PAGE);
                  }}
                />
                {signs.length > 1 && (
                  <select
                    aria-label="Stop sign"
                    value={sign}
                    onChange={(event) => {
                      setSign(event.target.value);
                      setLimit(PAGE);
                    }}
                    className="h-8 min-w-0 max-w-full rounded-lg border border-field bg-surface px-2 text-sm text-ink pointer-coarse:h-10"
                  >
                    <option value="all">All stop signs</option>
                    {signs.map((one) => (
                      <option key={one.id} value={one.id}>
                        {signLabel(profile.data?.profile ?? null, one.id)}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>

            {problem && (
              <p role="alert" className="text-sm text-critical">
                {problem}
              </p>
            )}

            {rows.length > 0 && unkept.length > 0 && (
              <p className="flex items-start gap-2 text-sm text-ink-3" data-testid="stops-no-clips">
                <ImageOff className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>
                  No picture or clip is kept of {passesOf(unkept)} (switched off in Setup).{" "}
                  <Link prefetch={false} href="/setup/" className="font-medium text-accent underline underline-offset-2">
                    Change in Setup
                  </Link>
                </span>
              </p>
            )}

            {listKey === null ? null : failed ? (
              <p role="alert" className="text-sm text-ink-2" data-testid="stops-failed">
                The passes could not be loaded.{" "}
                <Button size="sm" variant="ghost" onClick={list.refresh}>
                  Try again
                </Button>
              </p>
            ) : list.data === null ? (
              <p className="text-sm text-ink-2">Loading…</p>
            ) : rows.length === 0 ? (
              <p className={cn("py-4 text-sm text-ink-2", stale && "opacity-60")} data-testid="stops-empty">
                {stale
                  ? "Loading…"
                  : review !== "all" || sign !== "all"
                    ? "Nothing matches that."
                    : selected.length === OUTCOMES.length || isDefaultOutcomes(selected)
                      ? "Nothing needs review in this time."
                      : "None of those in this time."}
              </p>
            ) : (
              <div className={cn("transition-opacity", stale && "opacity-60")}>
                {/* While a finger is down here or the keyboard is in here the rows keep their places, and what is newer waits behind the button. */}
                <div
                  ref={listBox}
                  onPointerDown={() => {
                    pressing.current = true;
                    hold();
                  }}
                  onFocus={hold}
                  onBlur={(event) => {
                    const inside = event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget);
                    if (!inside && !pressing.current && viewing === null) setHeld(null);
                  }}
                >
                  {/* The button's line is always there, so that its coming does not move the rows under a finger. */}
                  <div className="mb-1 flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-1 pointer-coarse:min-h-10">
                    <ReviewKey />
                    {fresh > 0 && (
                      <Button
                        size="sm"
                        data-testid="stops-new"
                        onClick={() => {
                          focusRow.current = 0;
                          setHeld(null);
                        }}
                      >
                        <ArrowUp className="size-4" aria-hidden="true" />
                        Show {formatCount(fresh)} new
                      </Button>
                    )}
                  </div>
                  <ol aria-label="Passes at stop signs" className="flex flex-col" aria-busy={list.loading || stale}>
                    {rows.map((row) => (
                      <StopRow
                        key={row.id}
                        row={row}
                        zone={zone}
                        now={now}
                        units={units}
                        sign={signLabel(profile.data?.profile ?? null, row.sign)}
                        showSign={signs.length > 1}
                        pictureSlot={anyPicture}
                        exact={twins.has(row.id)}
                        busy={reviewing.has(row.id)}
                        onReview={(pressed) => void make(row, pressed)}
                        onOpen={() => {
                          hold();
                          setViewing(row);
                        }}
                      />
                    ))}
                  </ol>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-ink-2">
                  <span>{total === null ? `Showing ${rows.length}` : `Showing ${formatCount(rows.length)} of ${formatCount(Math.max(total, rows.length))}`}</span>
                  {more && (
                    <Button
                      size="sm"
                      aria-disabled={limit > answer.limit && list.loading}
                      onClick={() => {
                        if (limit > answer.limit && list.loading) return;
                        focusRow.current = rows.length;
                        setLimit(answer.limit + PAGE);
                      }}
                    >
                      Show more
                    </Button>
                  )}
                  {troubled && (
                    <span role="status" className="inline-flex flex-wrap items-center gap-2" data-testid="stops-refresh-failed">
                      {limit > answer.limit ? "The next passes could not be loaded." : "The list could not be brought up to date."}
                      <Button size="sm" variant="ghost" onClick={list.refresh}>
                        Try again
                      </Button>
                    </span>
                  )}
                </div>
                {rows.some((row) => row.calibrated) && (
                  <p className="mt-2 max-w-3xl text-sm text-ink-3" data-testid="stops-measured-caveat">
                    {MEASURED_CAVEAT}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </CardBody>
      {viewedRow !== null && (
        <StopViewer
          row={viewedRow}
          sign={signLabel(profile.data?.profile ?? null, viewedRow.sign)}
          zone={zone}
          units={units}
          busy={reviewing.has(viewedRow.id)}
          newer={rows[viewed - 1] ?? null}
          older={viewed === -1 ? null : (rows[viewed + 1] ?? null)}
          onShow={setViewing}
          onReview={(pressed) => void make(viewedRow, pressed)}
          onClose={() => {
            setViewing(null);
            if (!focusInList()) setHeld(null); // the browser has given the focus back to the row by now, if it could
          }}
        />
      )}
    </Card>
  );
}

/**
 * One pass, on a line: when, what kind, what became of it, the numbers behind that, and the two buttons
 * of a review. The line opens the pass (its picture and clip, if there are any, and the same buttons at
 * full size). Only a pass with a picture has a picture in its row.
 */
function StopRow({
  row,
  zone,
  now,
  units,
  sign,
  showSign,
  pictureSlot,
  busy,
  onReview,
  onOpen,
  exact,
}: {
  /** The time with its seconds: another row in the list is of the same minute. */
  exact: boolean;
  row: StopOut;
  zone: string | null;
  now: number;
  units: "mph" | "kmh";
  sign: string;
  showSign: boolean;
  pictureSlot: boolean;
  busy: boolean;
  onReview: (pressed: ReviewState) => void;
  onOpen: () => void;
}) {
  const kind = row.label ?? "";
  const what = passText(row, sign, zone);
  const hasPicture = row.snapshot_url !== null || row.clip_url !== null;
  return (
    <li
      className="flex items-center gap-2 border-t border-grid py-1.5 text-sm first:border-t-0 first:pt-0"
      data-outcome={row.outcome}
      data-review={row.review ?? "none"}
    >
      <button
        type="button"
        onClick={onOpen}
        className="group -ml-2 flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-1 text-left transition-colors hover:bg-sunken"
      >
        {/* What pressing it does, and then the row as it is written: the name of the button holds all that is seen on it. */}
        <span className="sr-only">{row.clip_url !== null ? "Watch the clip: " : hasPicture ? "Look at the picture: " : "Open: "}</span>
        {pictureSlot && (
          <span className="relative block h-9 w-16 shrink-0 overflow-hidden rounded-md bg-sunken">
            {row.snapshot_url !== null && (
              // eslint-disable-next-line @next/next/no-img-element -- a picture from the API, kept as it is
              <img src={row.snapshot_url} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
            )}
            {row.clip_url !== null && (
              <span className="absolute inset-0 grid place-items-center bg-black/25 text-white">
                <Play className="size-4 fill-current" aria-hidden="true" />
              </span>
            )}
          </span>
        )}
        {/* With room for one line, the time, the kind and the outcome are columns: a list is read down as much as across. */}
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 sm:gap-x-3">
          <time className="tabular-nums text-ink lg:w-36" dateTime={new Date(row.t).toISOString()} title={zone === null ? undefined : fullTimeText(row.t, zone)}>
            {rowTimeText(row.t, zone, now, exact)}
          </time>
          <span className="inline-flex items-center gap-1.5 text-ink lg:w-28">
            <ClassIcon name={kind} />
            {classSingular(kind)}
          </span>
          <span className="lg:w-40">
            <StatusBadge level={OUTCOME_LEVEL[row.outcome]}>{OUTCOME_LABEL[row.outcome]}</StatusBadge>
          </span>
          {showSign && <span className="truncate text-ink-2">{sign}</span>}
          <span className="text-ink-3">{numbersText(row, units)}</span>
        </span>
        <ChevronRight className="hidden size-4 shrink-0 text-ink-3 transition-colors group-hover:text-ink sm:block" aria-hidden="true" />
      </button>
      <ReviewButtons compact review={row.review} busy={busy} what={what} onReview={onReview} className="shrink-0" />
    </li>
  );
}
