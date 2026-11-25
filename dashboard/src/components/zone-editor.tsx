"use client";

import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Ban, Camera, ChevronRight, Download, Octagon, Pentagon, Redo2, RefreshCw, Route, Ruler, Undo2, Upload } from "lucide-react";
import { ConfirmButton } from "@/components/confirm-button";
import { LoadFailed } from "@/components/stale-note";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardTitle } from "@/components/ui/card";
import { HowItWorks } from "@/components/ui/how-it-works";
import { StatusBadge } from "@/components/ui/status";
import { useUnsavedWarning } from "@/components/unsaved";
import { useStats } from "@/components/stats-provider";
import { ZoneCanvas } from "@/components/zone-canvas";
import { ZoneInspector } from "@/components/zone-inspector";
import { ApiError, api, failureText, referencePictureUrl, snapshotUrl, onResumed } from "@/lib/api";
import { believedCells, defaultLengthUnit, type LengthUnit } from "@/lib/calibration";
import { addCalibration, addLine, addStop, addZone, deleteElement, type ZoneKind } from "@/lib/editor";
import { useLoadOnce, useNow, usePersistentState } from "@/lib/hooks";
import { useSpeedUnits } from "@/lib/use-speed-units";
import { useCalibrationReport } from "@/lib/use-calibration-report";
import { atText } from "@/lib/format";
import { canRedo, canUndo, editorReducer, initialEditorState } from "@/lib/editor-state";
import {
  KIND_LABEL,
  MAX_ELEMENTS,
  elements,
  emptyProfile,
  hasErrors,
  problems as findProblems,
  refOf,
  sameProfile,
  sameRef,
  type ElementKind,
  type ElementRef,
} from "@/lib/profile";
import type { Profile, ProfileOut } from "@/lib/types";

type Outcome = { kind: "ok" | "error"; text: string } | null;

interface Saved {
  profile: Profile;
  version: number;
  /** When the saved picture was taken (ms since the epoch), or null if there is none. */
  referenceAt: number | null;
}

/** What the server answers when the profile a draft was made from is not the stored one any more. */
const CONFLICT = 409;

const FILE_NAME = "trafficpi-profile.json";

/** Fields where typing should keep the browser's own undo and the Delete key to itself. */
const isTyping = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest("input, textarea, select, [contenteditable='true']") !== null;

/**
 * Where the lines, zones, stop signs and the speed calibration are drawn on the camera's picture,
 * and saved, exported or imported.
 */
export function ZoneEditor() {
  const [state, dispatch] = useReducer(editorReducer, undefined, () => initialEditorState(emptyProfile()));
  const [saved, setSaved] = useState<Saved | null>(null);
  const [unreadable, setUnreadable] = useState<string | null>(null);
  const [open, setOpen] = useState(true); // it has a page of its own now
  const [busy, setBusy] = useState<null | "save" | "load" | "picture" | "import">(null);
  const [outcome, setOutcome] = useState<Outcome>(null);
  // Somebody has signed in again: "your session ended" is no longer so.
  useEffect(() => onResumed(() => setOutcome((before) => (before?.kind === "error" && before.text.startsWith("Your session ended") ? null : before))), []);
  /** Somebody saved another version since this draft was loaded: the server's words for it. */
  const [conflict, setConflict] = useState<string | null>(null);
  const [stillAt, setStillAt] = useState(0); // changes when a new still from the camera is wanted
  const [pictureFailed, setPictureFailed] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  /** The row of the list that a deletion left empty: the focus goes there once it is gone. */
  const deletedRow = useRef<number | null>(null);
  const zone = useStats().today?.timezone ?? null;
  const now = useNow(60_000);
  // Lengths are typed in the unit a person measures a road in: the one they chose, else feet for a
  // reader of miles an hour and metres for the rest.
  const [chosenUnit, setChosenUnit] = usePersistentState<LengthUnit | null>("trafficpi.lengthUnit", null);
  const speedUnits = useSpeedUnits();
  const lengthUnit = chosenUnit ?? defaultLengthUnit(speedUnits);
  const [shade, setShade] = useState(true);

  const draft = state.present;
  const report = useCalibrationReport(draft);
  const believed = useMemo(() => {
    const answer = "report" in report ? report.report : null;
    if (!shade || answer === null) return null;
    return { cells: believedCells(answer.grid, answer.limit_pct), columns: answer.grid.columns, rows: answer.grid.rows };
  }, [report, shade]);
  const found = useMemo(() => findProblems(draft), [draft]);
  const blocked = hasErrors(found);
  const dirty = saved !== null && !sameProfile(draft, saved.profile);
  useUnsavedWarning(dirty); // leaving the page, by a link or by closing the tab, asks first

  function load(result: ProfileOut) {
    dispatch({ type: "load", profile: result.profile });
    setSaved({ profile: result.profile, version: result.version, referenceAt: result.reference_at });
    setUnreadable(result.problem);
    setConflict(null);
  }
  const loading = useLoadOnce((signal) => api.profile(signal), load);

  // What had the focus is gone with the element it belonged to: go to the list, or to the first button when it is empty.
  useEffect(() => {
    const index = deletedRow.current;
    if (index === null) return;
    deletedRow.current = null;
    const rows = editor.current?.querySelectorAll<HTMLElement>("ul[aria-label='Lines and zones'] button") ?? [];
    const next = rows[Math.min(index, rows.length - 1)] ?? editor.current?.querySelector<HTMLElement>("[role='toolbar'] button");
    next?.focus({ preventScroll: true });
  }, [draft]);

  // Undo and redo work wherever the keyboard focus is, not only inside the editor. Chrome's Ctrl+Z
  // is document-wide: a press that missed the editor (the focus on the page itself, say) undoes
  // the last text typed in a field instead, and the draft changes under the user's hands. A text
  // field keeps its own undo, and a full screen view is not the editor's business.
  const ready = open && saved !== null;
  useEffect(() => {
    if (!ready) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || isTyping(event.target)) return;
      if (document.fullscreenElement !== null || document.querySelector("[aria-modal='true']") !== null) return;
      const key = event.key.toLowerCase();
      if (key === "z") {
        event.preventDefault();
        dispatch({ type: event.shiftKey ? "redo" : "undo" });
      } else if (key === "y") {
        event.preventDefault();
        dispatch({ type: "redo" });
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [ready]);

  const pictureUrl = pictureFailed
    ? null
    : saved?.referenceAt
      ? referencePictureUrl(saved.referenceAt)
      : snapshotUrl(stillAt);

  function add(kind: ElementKind) {
    const added =
      kind === "line" ? addLine(draft) : kind === "stop" ? addStop(draft) : kind === "calibration" ? addCalibration(draft) : addZone(draft, kind as ZoneKind);
    if (!added) {
      setOutcome({ kind: "error", text: kind === "calibration" ? "There is a speed calibration already." : `There can be at most ${MAX_ELEMENTS} of these.` });
      return;
    }
    setOutcome({ kind: "ok", text: `${KIND_LABEL[kind]} added.` });
    dispatch({ type: "change", profile: added.profile });
    dispatch({ type: "select", ref: added.ref });
  }

  function remove(ref: ElementRef) {
    deletedRow.current = Math.max(0, elements(draft).findIndex((element) => sameRef(refOf(element), ref)));
    setOutcome({ kind: "ok", text: `${KIND_LABEL[ref.kind]} deleted. Undo brings it back.` });
    dispatch({ type: "change", profile: deleteElement(draft, ref) });
    dispatch({ type: "select", ref: null });
  }

  /** `over`: whatever has been saved since this draft was loaded is replaced. */
  async function save(over = false) {
    if (saved === null) return;
    const sent = draft;
    setBusy("save");
    setOutcome(null);
    setConflict(null);
    try {
      const result = await api.saveProfile(sent, over ? undefined : saved.version);
      // The server keeps its own tidied-up copy; show that one, so that what is on screen is what is stored.
      let stored = sent;
      let referenceAt = saved.referenceAt;
      try {
        const fresh = await api.profile();
        referenceAt = fresh.reference_at;
        if (fresh.version === result.version) stored = fresh.profile; // else somebody has saved another one already
      } catch {
        // The save worked; keep what was sent.
      }
      dispatch({ type: "saved", sent, profile: stored }); // a draft changed meanwhile stays, as unsaved changes
      setSaved({ profile: stored, version: result.version, referenceAt });
      setUnreadable(null);
      setOutcome({
        kind: "ok",
        text: result.vision_notified
          ? `Saved as version ${result.version}. The camera is using it now.`
          : `Saved as version ${result.version}. The camera service could not be reached; it will use it when it starts.`,
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === CONFLICT) setConflict(error.message);
      else setOutcome({ kind: "error", text: failureText(error, "Could not save.") });
    } finally {
      setBusy(null);
    }
  }

  /** Give up this draft for what is stored. */
  async function loadNewer() {
    setBusy("load");
    try {
      const fresh = await api.profile();
      load(fresh);
      setOutcome({ kind: "ok", text: `Loaded version ${fresh.version}.` });
    } catch (error) {
      setOutcome({ kind: "error", text: failureText(error, "Could not load it.") });
    } finally {
      setBusy(null);
    }
  }

  function discard() {
    if (saved === null) return;
    setOutcome(null);
    setConflict(null);
    dispatch({ type: "change", profile: saved.profile });
  }

  function exportProfile() {
    const blob = new Blob([`${JSON.stringify(draft, null, 2)}\n`], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = FILE_NAME;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function importFile(file: File) {
    setBusy("import");
    setOutcome(null);
    try {
      let document: unknown;
      try {
        document = JSON.parse(await file.text());
      } catch (error) {
        const why = error instanceof Error ? error.message : "parse error";
        setOutcome({ kind: "error", text: `${file.name} is not valid JSON: ${why}` });
        return;
      }
      const checked = await api.checkProfile(document);
      if (!checked.ok || checked.profile === null) {
        setOutcome({ kind: "error", text: `${file.name} cannot be used: ${checked.problem ?? "it is not a profile"}` });
        return;
      }
      dispatch({ type: "change", profile: checked.profile });
      setOutcome({ kind: "ok", text: `Loaded ${file.name}. It is not saved yet.` });
    } catch (error) {
      setOutcome({ kind: "error", text: failureText(error, "Could not check the file.") });
    } finally {
      setBusy(null);
    }
  }

  async function keepCurrentView() {
    setBusy("picture");
    setOutcome(null);
    try {
      const result = await api.captureReference();
      setSaved((previous) => (previous ? { ...previous, referenceAt: result.reference_at } : previous));
      setPictureFailed(false);
      setOutcome({ kind: "ok", text: "The camera's current view is now the picture to draw on." });
    } catch (error) {
      const text =
        error instanceof ApiError && error.status === 503
          ? "The camera is not available right now."
          : failureText(error, "Could not take the picture.");
      setOutcome({ kind: "error", text });
    } finally {
      setBusy(null);
    }
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (isTyping(event.target)) return; // let a text field have its own Delete and Escape
    if ((event.key === "Delete" || event.key === "Backspace") && state.selection) {
      // Only when the focus is on the picture or the list: a press on a button elsewhere is not about this.
      if (event.target instanceof Element && event.target.closest("[data-testid='zone-canvas'], [aria-label='Lines and zones']")) {
        event.preventDefault();
        remove(state.selection);
      }
    } else if (event.key === "Escape" && state.selection) {
      dispatch({ type: "select", ref: null });
    }
  }

  const summary = saved ? `version ${saved.version}` : loading.failed ? "could not load" : "loading…";

  return (
    <Card>
      <details
        open={open}
        onToggle={(event) => {
          const isOpen = event.currentTarget.open;
          setOpen(isOpen);
          if (isOpen) setStillAt(Date.now());
        }}
        // A name of its own: the disclosure inside it turns its arrow by the plain one.
        className="group/editor"
      >
        <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 rounded-xl px-5 py-4">
          <CardTitle>Lines and zones</CardTitle>
          <span className="inline-flex items-center gap-2 text-sm text-ink-2">
            {dirty && <span>unsaved changes</span>}
            {summary}
            <ChevronRight className="size-4 transition-transform group-open/editor:rotate-90" aria-hidden="true" />
          </span>
        </summary>

        {open && saved === null && (
          <CardBody className="pt-0 text-sm text-ink-2">{loading.failed ? <LoadFailed what="The lines and zones" retry={loading.retry} /> : "Loading…"}</CardBody>
        )}

        {open && saved !== null && (
          <CardBody className="pt-0">
            {/* Delete and Escape apply anywhere in the editor (undo and redo anywhere on the page). */}
            <div ref={editor} role="group" aria-label="Lines and zones editor" onKeyDown={onKeyDown}>
              <p className="text-sm text-ink-2">What is counted, looked for, ignored and checked in the camera&rsquo;s picture.</p>
              <HowItWorks className="mb-3 mt-2">
                <p>
                  A <strong className="font-medium text-ink">counting line</strong> counts the vehicles that cross it.
                </p>
                <p>
                  A <strong className="font-medium text-ink">detection zone</strong> limits where vehicles are looked for; an{" "}
                  <strong className="font-medium text-ink">exclusion zone</strong> ignores whatever is detected inside it.
                </p>
                <p>
                  A <strong className="font-medium text-ink">stop sign</strong> checks whether vehicles stop before its line.
                </p>
                <p>
                  A <strong className="font-medium text-ink">speed calibration</strong> puts the picture in metres, so that speeds can be measured.
                </p>
                <p>
                  Drag a shape, or a corner of it, into place on the picture. From the keyboard: Tab to a corner of the shape that is selected, and the arrow keys move it (with Shift,
                  ten times as far).
                </p>
              </HowItWorks>

              {unreadable && (
                <p role="status" className="mb-3 flex items-start gap-2 rounded-lg border border-edge bg-sunken p-3 text-sm text-ink">
                  <span className="font-medium">The saved lines and zones could not be read.</span>
                  <span className="text-ink-2">{unreadable} Saving replaces them.</span>
                </p>
              )}

              <div className="mb-3 flex flex-wrap items-center gap-2" role="toolbar" aria-label="Add and undo">
                <Button size="sm" onClick={() => add("line")}>
                  <Route className="size-4" aria-hidden="true" />
                  Add counting line
                </Button>
                <Button size="sm" onClick={() => add("detection")}>
                  <Pentagon className="size-4" aria-hidden="true" />
                  Add detection zone
                </Button>
                <Button size="sm" onClick={() => add("exclusion")}>
                  <Ban className="size-4" aria-hidden="true" />
                  Add exclusion zone
                </Button>
                <Button size="sm" onClick={() => add("stop")}>
                  <Octagon className="size-4" aria-hidden="true" />
                  Add stop sign
                </Button>
                <Button size="sm" onClick={() => add("calibration")} disabled={draft.calibration !== null}>
                  <Ruler className="size-4" aria-hidden="true" />
                  Add speed calibration
                </Button>
                <span className="mx-1 hidden h-5 w-px bg-edge sm:block" aria-hidden="true" />
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!canUndo(state)} onClick={() => dispatch({ type: "undo" })}>
                    <Undo2 className="size-4" aria-hidden="true" />
                    Undo
                  </Button>
                  <Button size="sm" variant="ghost" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" disabled={!canRedo(state)} onClick={() => dispatch({ type: "redo" })}>
                    <Redo2 className="size-4" aria-hidden="true" />
                    Redo
                  </Button>
                </div>
              </div>

              <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_21rem]">
                <div className="min-w-0">
                  <ZoneCanvas
                    profile={draft}
                    selection={state.selection}
                    problems={found}
                    pictureUrl={pictureUrl}
                    noPictureText={
                      saved.referenceAt
                        ? "The saved picture could not be loaded."
                        : "The camera is not available right now. You can still place lines and zones on the blank frame."
                    }
                    onPictureError={() => setPictureFailed(true)}
                    onSelect={(ref) => dispatch({ type: "select", ref })}
                    onLive={(profile) => dispatch({ type: "live", profile })}
                    onSettle={() => dispatch({ type: "settle" })}
                    onChange={(profile) => dispatch({ type: "change", profile })}
                    unit={lengthUnit}
                    believed={believed}
                  />
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-ink-2">
                    <span>
                      {pictureFailed ? (
                        "No picture."
                      ) : saved.referenceAt && zone === null ? (
                        "Picture saved."
                      ) : saved.referenceAt && zone !== null ? (
                        <>
                          Picture saved <time dateTime={new Date(saved.referenceAt).toISOString()}>{atText(saved.referenceAt, zone, now)}</time>.
                        </>
                      ) : (
                        "This is the live view, not saved."
                      )}
                    </span>
                    {(pictureFailed || !saved.referenceAt) && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setPictureFailed(false);
                          setStillAt(Date.now());
                        }}
                      >
                        <RefreshCw className="size-4" aria-hidden="true" />
                        Take a new picture
                      </Button>
                    )}
                    {saved.referenceAt ? (
                      <ConfirmButton
                        size="sm"
                        variant="ghost"
                        busy={busy === "picture"}
                        disabled={busy !== null}
                        question="Press again to replace it"
                        onConfirm={() => void keepCurrentView()}
                      >
                        <Camera className="size-4" aria-hidden="true" />
                        Replace the saved picture
                      </ConfirmButton>
                    ) : (
                      <Button size="sm" variant="ghost" busy={busy === "picture"} disabled={busy !== null} onClick={() => void keepCurrentView()}>
                        <Camera className="size-4" aria-hidden="true" />
                        Keep this picture
                      </Button>
                    )}
                  </div>
                </div>

                <ZoneInspector
                  profile={draft}
                  selection={state.selection}
                  problems={found}
                  onSelect={(ref) => dispatch({ type: "select", ref })}
                  onLive={(profile) => dispatch({ type: "live", profile })}
                  onSettle={() => dispatch({ type: "settle" })}
                  onChange={(profile) => dispatch({ type: "change", profile })}
                  onDelete={remove}
                  calibration={{ report, unit: lengthUnit, onUnit: setChosenUnit, shade, onShade: setShade }}
                />
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-edge pt-4">
                <Button variant="primary" onClick={() => void save()} busy={busy === "save"} disabled={!dirty || blocked || busy !== null}>
                  Save
                </Button>
                <Button onClick={discard} disabled={!dirty || busy !== null}>
                  Discard changes
                </Button>
                {dirty && !blocked && <StatusBadge level="warning">Unsaved changes</StatusBadge>}
                {blocked && <StatusBadge level="critical">Fix the marked problems to save</StatusBadge>}
                <span className="grow" />
                <Button variant="ghost" onClick={exportProfile}>
                  <Download className="size-4" aria-hidden="true" />
                  Export
                </Button>
                <Button variant="ghost" busy={busy === "import"} disabled={busy !== null} onClick={() => fileInput.current?.click()}>
                  <Upload className="size-4" aria-hidden="true" />
                  Import
                </Button>
                <input
                  ref={fileInput}
                  type="file"
                  accept="application/json,.json"
                  aria-label="Profile file to import"
                  className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = ""; // so that the same file can be chosen again
                    if (file) void importFile(file);
                  }}
                />
              </div>

              {conflict !== null && (
                <div role="alert" data-testid="profile-conflict" className="mt-3 rounded-lg border border-edge bg-sunken p-3 text-sm">
                  <StatusBadge level="warning" className="border-transparent p-0">
                    Not saved. {conflict}
                  </StatusBadge>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <ConfirmButton
                      size="sm"
                      busy={busy === "load"}
                      disabled={busy !== null}
                      question="Press again to discard this draft"
                      onConfirm={() => void loadNewer()}
                    >
                      Load the newer one
                    </ConfirmButton>
                    <Button size="sm" disabled={busy !== null || blocked} onClick={() => void save(true)}>
                      Save over it
                    </Button>
                  </div>
                </div>
              )}

              {/* No room is kept for a message that is not there: the live region is empty until there is one, and the message brings its own space. */}
              <div aria-live="polite" className="text-sm">
                {outcome && (
                  <p role={outcome.kind === "error" ? "alert" : undefined} className="mt-3 text-ink">
                    <span
                      className={`mr-1.5 inline-block size-2 rounded-full align-middle ${outcome.kind === "error" ? "bg-critical" : "bg-good"}`}
                      aria-hidden="true"
                    />
                    <span className="font-medium">{outcome.kind === "error" ? "Not done. " : ""}</span>
                    {outcome.text}
                  </p>
                )}
              </div>
            </div>
          </CardBody>
        )}
      </details>
    </Card>
  );
}

