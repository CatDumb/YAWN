"use client";

import { MapPin } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { ApiError, isAbortError, userFacingError } from "../../lib/errors";
import { formatMessage, messagesFor } from "../../lib/i18n";
import {
  createFloor,
  createSeat,
  getSeatingEditor,
  removePlan,
  updateFloor,
  updateSeat,
  uploadPlan,
  type EditorFloor,
  type EditorSeat,
  type FloorValues,
  type SeatingEditor,
  type SeatValues,
} from "./api";
import { PlanCanvas } from "./plan-canvas";

type Confirmation = { kind: "floor" | "plan" } | { kind: "seat"; id: number };
/** `base` is the seat as it was when editing started. Null adds a new seat. */
type SeatDraft = SeatValues & { base: EditorSeat | null };
/** The order stays text, so that the field can be empty while typing. */
type FloorDraft = Omit<FloorValues, "sort_order"> & { sort_order: string };

const emptyDraft: SeatDraft = { base: null, label: "", x: "", y: "" };

function floorValues(floor: EditorFloor): FloorValues {
  return {
    name: floor.name,
    base_location_id: floor.base_location_id,
    sort_order: floor.sort_order,
  };
}

function seatValues(seat: EditorSeat): SeatValues {
  return { label: seat.label, x: seat.x, y: seat.y };
}

function sameFloor(a: FloorValues | FloorDraft, b: FloorValues) {
  return (
    a.name === b.name &&
    a.base_location_id === b.base_location_id &&
    Number(a.sort_order) === b.sort_order
  );
}

function sameSeat(a: SeatValues, b: SeatValues) {
  return (
    a.label === b.label &&
    Number(a.x) === Number(b.x) &&
    Number(a.y) === Number(b.y)
  );
}

// Stable, so React calls it on mount only and later renders do not take focus back.
function focusOnMount(element: HTMLElement | null) {
  element?.focus();
}

function StaleValues({
  onLoadLatest,
  values,
}: {
  onLoadLatest: () => void;
  values: string;
}) {
  const copy = messagesFor().seating;
  return (
    <div className="alert alert-warning flex flex-wrap" role="alert">
      <span className="min-w-0">
        {formatMessage(copy.staleValues, { values })}
      </span>
      <button
        className="btn h-auto min-h-10 max-w-full"
        onClick={onLoadLatest}
        type="button"
      >
        {copy.loadLatest}
      </button>
    </div>
  );
}

function FloorForm({
  busy,
  editor,
  floor,
  onSave,
}: {
  busy: boolean;
  editor: SeatingEditor;
  floor: EditorFloor | null;
  onSave: (values: FloorValues, version: number) => unknown;
}) {
  const copy = messagesFor().seating;
  // Null until the user types, so an untouched form always shows the latest values.
  const [edit, setEdit] = useState<{
    base: EditorFloor | null;
    values: FloorDraft;
  } | null>(null);
  const values: FloorDraft = edit?.values ?? {
    name: floor?.name ?? "",
    base_location_id:
      floor?.base_location_id ?? editor.base_locations[0]?.id ?? 0,
    sort_order: String(floor?.sort_order ?? editor.floors.length),
  };
  const base = edit?.base ?? floor;
  const stale =
    base !== null &&
    floor !== null &&
    !sameFloor(base, floor) &&
    !sameFloor(values, floor);
  const setValues = (next: FloorDraft) => setEdit({ base, values: next });

  async function save() {
    // When stale, the old version makes the server refuse to undo the other change.
    const version = (stale ? base : floor)?.version ?? 0;
    const saved = await onSave(
      { ...values, sort_order: Number(values.sort_order) },
      version,
    );
    if (saved) setEdit((current) => (current === edit ? null : current));
  }

  return (
    <form
      className="card bg-base-200 shadow-sm"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="card-body">
        <h2 className="card-title">{copy.floorDetails}</h2>
        {stale ? (
          <StaleValues
            onLoadLatest={() => setEdit(null)}
            values={`${floor.name} / ${floor.base_location} / ${floor.sort_order}`}
          />
        ) : null}
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="fieldset">
            <span className="fieldset-legend">{copy.floorName}</span>
            <input
              className="input w-full"
              maxLength={100}
              onChange={(event) =>
                setValues({ ...values, name: event.target.value })
              }
              required
              value={values.name}
            />
          </label>
          <label className="fieldset">
            <span className="fieldset-legend">{copy.baseLocation}</span>
            <select
              className="select w-full"
              onChange={(event) =>
                setValues({
                  ...values,
                  base_location_id: Number(event.target.value),
                })
              }
              value={values.base_location_id}
            >
              {editor.base_locations.map((location) => (
                <option key={location.id} value={location.id}>
                  {location.name}
                </option>
              ))}
            </select>
          </label>
          <label className="fieldset">
            <span className="fieldset-legend">{copy.sortOrder}</span>
            <input
              className="input w-full"
              max={1000}
              min={0}
              onChange={(event) =>
                setValues({ ...values, sort_order: event.target.value })
              }
              required
              type="number"
              value={values.sort_order}
            />
          </label>
        </div>
        <button
          className="btn btn-primary self-start"
          disabled={busy}
          type="submit"
        >
          {floor ? copy.saveFloor : copy.createFloor}
        </button>
      </div>
    </form>
  );
}

export function FloorEditor() {
  const { common, seating: copy } = messagesFor();
  const [editor, setEditor] = useState<SeatingEditor | null>(null);
  const [floorId, setFloorId] = useState<number | "new" | null>(null);
  const [draft, setDraft] = useState<SeatDraft>(emptyDraft);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setEditor(await getSeatingEditor(copy.setupLoadFailed, signal));
      } catch (reason) {
        if (!isAbortError(reason))
          setError(userFacingError(reason, copy.setupLoadFailed));
      }
    },
    [copy.setupLoadFailed],
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => void load(controller.signal), 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [load]);

  /** Runs one change, then reloads. Returns whether the change was saved. */
  async function run(action: () => unknown, success: string, invalid: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setConfirmation(null);
      setNotice(success);
      await load();
      return true;
    } catch (reason) {
      const status = reason instanceof ApiError ? reason.status : null;
      if (status === 409 || status === 404) {
        setError(copy.changed);
        await load();
      } else
        setError(
          status === 400 ? invalid : userFacingError(reason, copy.saveFailed),
        );
      return false;
    } finally {
      setBusy(false);
    }
  }

  function open(next: number | "new") {
    setFloorId(next);
    setDraft(emptyDraft);
    setConfirmation(null);
    setError(null);
    setNotice(null);
  }

  const messages = (
    <>
      {error ? (
        <div className="alert alert-error" role="alert">
          <span>{error}</span>
          {editor ? null : (
            <button
              className="btn btn-sm"
              onClick={() => {
                setError(null);
                void load();
              }}
              type="button"
            >
              {common.retry}
            </button>
          )}
        </div>
      ) : null}
      <div role="status">
        {notice ? (
          <div className="alert alert-success">
            <span>{notice}</span>
          </div>
        ) : null}
        {!editor && !error ? (
          <div className="skeleton h-96 w-full">
            <span className="sr-only">{copy.setupLoading}</span>
          </div>
        ) : null}
      </div>
    </>
  );

  const floor =
    floorId === "new"
      ? null
      : (editor?.floors.find((item) => item.id === floorId) ??
        editor?.floors[0] ??
        null);
  const draftSeat = floor?.seats.find((seat) => seat.id === draft.base?.id);
  const draftStale =
    draft.base !== null &&
    draftSeat !== undefined &&
    !sameSeat(draft.base, draftSeat) &&
    !sameSeat(draft, draftSeat);
  const confirmedSeat =
    confirmation?.kind === "seat"
      ? floor?.seats.find((seat) => seat.id === confirmation.id)
      : undefined;
  const releases = confirmedSeat
    ? confirmedSeat.upcoming_bookings
    : (floor?.upcoming_bookings ?? 0);

  function setFloorActive(target: EditorFloor, isActive: boolean) {
    void run(
      () =>
        updateFloor(
          target.id,
          {
            ...floorValues(target),
            is_active: isActive,
            version: target.version,
            expected_releases: isActive ? 0 : releases,
          },
          copy.saveFailed,
        ),
      isActive ? copy.restoredDone : copy.retiredDone,
      copy.floorInvalid,
    );
  }

  function setSeatActive(target: EditorSeat, isActive: boolean) {
    void run(
      () =>
        updateSeat(
          target.id,
          {
            ...seatValues(target),
            is_active: isActive,
            version: target.version,
            expected_releases: isActive ? 0 : releases,
          },
          copy.saveFailed,
        ),
      isActive ? copy.restoredDone : copy.retiredDone,
      copy.seatInvalid,
    );
  }

  function saveSeat(target: EditorFloor) {
    const { label, x, y } = draft;
    const values = { label, x, y };
    void run(
      async () => {
        if (draft.base && draftSeat)
          await updateSeat(
            draftSeat.id,
            {
              ...values,
              is_active: draftSeat.is_active,
              // When stale, the old version makes the server refuse to undo the other change.
              version: (draftStale ? draft.base : draftSeat).version,
            },
            copy.saveFailed,
          );
        else await createSeat(target.id, values, copy.saveFailed);
        setDraft((current) => (current === draft ? emptyDraft : current));
      },
      copy.seatSaved,
      copy.seatInvalid,
    );
  }

  function confirm(target: EditorFloor) {
    if (confirmation?.kind === "plan")
      void run(
        () => removePlan(target, copy.saveFailed),
        copy.planRemoved,
        copy.saveFailed,
      );
    else if (confirmedSeat) setSeatActive(confirmedSeat, false);
    else setFloorActive(target, false);
  }

  const confirmationPanel = (target: EditorFloor) => (
    <div
      aria-labelledby="seating-confirm-title"
      className="alert alert-warning flex flex-wrap"
      key={confirmedSeat?.id ?? confirmation?.kind}
      ref={focusOnMount}
      role="alertdialog"
      tabIndex={-1}
    >
      <div className="min-w-0 basis-full sm:flex-1 sm:basis-0">
        <h3 className="font-semibold" id="seating-confirm-title">
          {confirmation?.kind === "plan"
            ? copy.confirmRemovePlan
            : confirmedSeat
              ? formatMessage(copy.confirmRetireSeat, {
                  seat: confirmedSeat.label,
                })
              : formatMessage(copy.confirmRetireFloor, { floor: target.name })}
        </h3>
        <p>
          {confirmation?.kind === "plan"
            ? copy.removePlanDetail
            : formatMessage(copy.releaseCount, { count: releases })}
        </p>
      </div>
      <button
        className="btn btn-error h-auto min-h-10 max-w-full"
        disabled={busy}
        onClick={() => confirm(target)}
        type="button"
      >
        {confirmation?.kind === "plan"
          ? copy.confirmRemove
          : copy.confirmRetire}
      </button>
      <button
        className="btn"
        disabled={busy}
        onClick={() => setConfirmation(null)}
        type="button"
      >
        {common.cancel}
      </button>
    </div>
  );

  return (
    <section className="space-y-6 wrap-anywhere">
      <header>
        <p className="text-primary font-semibold">{copy.setupEyebrow}</p>
        <h1 className="mt-1 text-3xl font-bold tracking-tight">
          {copy.setupTitle}
        </h1>
        <p className="text-base-content/70 mt-2">{copy.setupIntro}</p>
      </header>
      {messages}
      {editor && !editor.base_locations.length ? (
        <p>{copy.noBaseLocations}</p>
      ) : null}
      {editor?.base_locations.length ? (
        <>
          <div
            aria-label={copy.floorsLabel}
            className="flex flex-wrap gap-2"
            role="group"
          >
            {editor.floors.map((item) => (
              <button
                aria-pressed={item.id === floor?.id}
                className={`btn h-auto min-h-10 max-w-full ${item.id === floor?.id ? "btn-neutral" : ""}`}
                disabled={busy}
                key={item.id}
                onClick={() => open(item.id)}
                type="button"
              >
                {`${item.name} (${item.base_location})`}
                {item.is_active ? null : (
                  <span className="badge badge-sm">{copy.retired}</span>
                )}
              </button>
            ))}
            <button
              aria-pressed={!floor}
              className={`btn ${floor ? "" : "btn-neutral"}`}
              disabled={busy}
              onClick={() => open("new")}
              type="button"
            >
              {copy.newFloor}
            </button>
          </div>

          <FloorForm
            busy={busy}
            editor={editor}
            floor={floor}
            key={floor?.id ?? "new"}
            onSave={(values, version) =>
              run(
                async () => {
                  if (floor)
                    await updateFloor(
                      floor.id,
                      {
                        ...values,
                        is_active: floor.is_active,
                        version,
                      },
                      copy.saveFailed,
                    );
                  else
                    setFloorId((await createFloor(values, copy.saveFailed)).id);
                },
                copy.floorSaved,
                copy.floorInvalid,
              )
            }
          />
        </>
      ) : null}

      {floor ? (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <label className="fieldset">
              <span className="fieldset-legend">{copy.planImage}</span>
              <input
                accept="image/jpeg,image/png,image/webp"
                aria-describedby="seating-plan-help"
                className="file-input w-full"
                disabled={busy}
                onChange={(event) => {
                  const image = event.target.files?.[0];
                  event.target.value = "";
                  if (image)
                    void run(
                      () => uploadPlan(floor, image, copy.saveFailed),
                      copy.planSaved,
                      copy.planInvalid,
                    );
                }}
                type="file"
              />
              <span className="label whitespace-normal" id="seating-plan-help">
                {copy.planHelp}
              </span>
            </label>
            {floor.plan ? (
              <button
                className="btn"
                disabled={busy}
                onClick={() => setConfirmation({ kind: "plan" })}
                type="button"
              >
                {copy.removePlan}
              </button>
            ) : null}
            <button
              className="btn"
              disabled={busy}
              onClick={() =>
                floor.is_active
                  ? setConfirmation({ kind: "floor" })
                  : setFloorActive(floor, true)
              }
              type="button"
            >
              {floor.is_active ? copy.retireFloor : copy.restoreFloor}
            </button>
          </div>
          {confirmation && confirmation.kind !== "seat"
            ? confirmationPanel(floor)
            : null}

          <h2 className="text-xl font-semibold">{copy.seatsTitle}</h2>
          <p className="text-base-content/70">{copy.placeHint}</p>
          <PlanCanvas
            floorName={floor.name}
            onPlace={(x, y) => setDraft((current) => ({ ...current, x, y }))}
            plan={floor.plan}
          >
            {floor.seats
              .filter((seat) => seat.is_active)
              .map((seat) => (
                <button
                  aria-label={formatMessage(copy.editSeat, {
                    seat: seat.label,
                  })}
                  aria-pressed={seat.id === draft.base?.id}
                  className={`btn absolute h-11 min-w-11 -translate-x-1/2 -translate-y-1/2 px-2 ${
                    seat.id === draft.base?.id ? "btn-primary" : "bg-base-100"
                  }`}
                  key={seat.id}
                  onClick={() => setDraft({ base: seat, ...seatValues(seat) })}
                  style={{ left: `${seat.x}%`, top: `${seat.y}%` }}
                  type="button"
                >
                  {seat.label}
                </button>
              ))}
            {draft.x && draft.y ? (
              <MapPin
                aria-hidden="true"
                className="text-error pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full"
                size={32}
                style={{ left: `${draft.x}%`, top: `${draft.y}%` }}
              />
            ) : null}
          </PlanCanvas>

          <form
            className="card bg-base-200 shadow-sm"
            onSubmit={(event) => {
              event.preventDefault();
              saveSeat(floor);
            }}
          >
            <div className="card-body">
              <h3 className="card-title">
                {draft.base === null
                  ? copy.addSeat
                  : formatMessage(copy.editSeat, {
                      seat:
                        floor.seats.find((seat) => seat.id === draft.base?.id)
                          ?.label ?? "",
                    })}
              </h3>
              {draftStale ? (
                <StaleValues
                  onLoadLatest={() =>
                    setDraft({ base: draftSeat, ...seatValues(draftSeat) })
                  }
                  values={`${draftSeat.label} / ${draftSeat.x} / ${draftSeat.y}`}
                />
              ) : null}
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="fieldset">
                  <span className="fieldset-legend">{copy.seatLabel}</span>
                  <input
                    className="input w-full"
                    maxLength={20}
                    onChange={(event) =>
                      setDraft({ ...draft, label: event.target.value })
                    }
                    required
                    value={draft.label}
                  />
                </label>
                {(["x", "y"] as const).map((axis) => (
                  <label className="fieldset" key={axis}>
                    <span className="fieldset-legend">
                      {axis === "x" ? copy.positionX : copy.positionY}
                    </span>
                    <input
                      className="input w-full"
                      max={100}
                      min={0}
                      onChange={(event) =>
                        setDraft({ ...draft, [axis]: event.target.value })
                      }
                      required
                      step={0.01}
                      type="number"
                      value={draft[axis]}
                    />
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  className="btn btn-primary"
                  disabled={busy}
                  type="submit"
                >
                  {draft.base === null ? copy.addSeat : copy.saveSeat}
                </button>
                {draft.base === null ? null : (
                  <button
                    className="btn"
                    onClick={() => setDraft(emptyDraft)}
                    type="button"
                  >
                    {common.cancel}
                  </button>
                )}
              </div>
            </div>
          </form>

          {confirmedSeat ? confirmationPanel(floor) : null}
          {floor.seats.length ? (
            <div className="overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">{copy.seat}</th>
                    <th scope="col">{copy.position}</th>
                    <th scope="col">{copy.status}</th>
                    <th scope="col">{copy.upcoming}</th>
                    <th scope="col">{copy.action}</th>
                  </tr>
                </thead>
                <tbody>
                  {floor.seats.map((seat) => (
                    <tr key={seat.id}>
                      <th scope="row">{seat.label}</th>
                      <td>{`${seat.x} / ${seat.y}`}</td>
                      <td>{seat.is_active ? copy.active : copy.retired}</td>
                      <td>{seat.upcoming_bookings}</td>
                      <td className="flex gap-2">
                        <button
                          aria-label={formatMessage(copy.editSeat, {
                            seat: seat.label,
                          })}
                          className="btn min-h-11"
                          onClick={() =>
                            setDraft({ base: seat, ...seatValues(seat) })
                          }
                          type="button"
                        >
                          {copy.edit}
                        </button>
                        <button
                          aria-label={formatMessage(
                            seat.is_active ? copy.retireSeat : copy.restoreSeat,
                            { seat: seat.label },
                          )}
                          className="btn min-h-11"
                          disabled={busy}
                          onClick={() =>
                            seat.is_active
                              ? setConfirmation({ kind: "seat", id: seat.id })
                              : setSeatActive(seat, true)
                          }
                          type="button"
                        >
                          {seat.is_active ? copy.retire : copy.restore}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>{copy.noSeats}</p>
          )}
        </>
      ) : null}
    </section>
  );
}
