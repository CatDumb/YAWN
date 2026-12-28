"use client";

import { Check, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ApiError, isAbortError, userFacingError } from "../../lib/errors";
import {
  formatMessage,
  languageFromDocument,
  messagesFor,
} from "../../lib/i18n";
import {
  bookSeat,
  getSeatMap,
  releaseSeat,
  type MapSeat,
  type SeatMap,
} from "./api";
import { PlanCanvas } from "./plan-canvas";

type SeatingCopy = ReturnType<typeof messagesFor>["seating"];

function reasonLabel(reason: string, copy: SeatingCopy) {
  if (reason === "weekend") return copy.reasonWeekend;
  if (reason === "holiday") return copy.reasonHoliday;
  if (reason === "leave") return copy.reasonLeave;
  if (reason === "remote_work") return copy.reasonRemote;
  return reason;
}

function stateLabel(seat: MapSeat, copy: SeatingCopy) {
  if (seat.is_mine) return copy.mine;
  if (seat.is_taken)
    return formatMessage(copy.takenBy, {
      name: seat.occupant_name || copy.colleague,
    });
  return copy.free;
}

function StateIcon({ seat }: { seat: MapSeat }) {
  if (seat.is_mine) return <Check aria-hidden="true" size={16} />;
  if (seat.is_taken) return <UserRound aria-hidden="true" size={16} />;
  return null;
}

export function SeatPicker({ initialDate }: { initialDate: string | null }) {
  const copy = messagesFor().seating;
  const [date, setDate] = useState(initialDate);
  const dateRef = useRef<HTMLInputElement>(null);
  const [floorId, setFloorId] = useState<number | null>(null);
  const [reload, setReload] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; map: SeatMap }>();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [view, setView] = useState<"map" | "list">("map");
  const [failure, setFailure] = useState<{ key: string; text: string }>();
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const key = `${date}/${floorId}/${reload}`;
  // Never offer actions from the map of a different date or floor.
  const map = loaded?.key === key ? loaded.map : null;
  // From the previous map while the next one loads, so the select keeps keyboard focus.
  const floors = (map ?? loaded?.map)?.floors ?? [];
  const shownDate = date ?? loaded?.map.date ?? "";
  const loadError = failure?.key === key ? failure.text : null;

  useEffect(() => {
    const controller = new AbortController();
    void getSeatMap(date, floorId, copy.loadFailed, controller.signal)
      .then((next) => setLoaded({ key, map: next }))
      .catch((reason: unknown) => {
        if (isAbortError(reason)) return;
        const outOfRange = reason instanceof ApiError && reason.status === 400;
        setFailure({
          key,
          text: outOfRange
            ? copy.dateOutOfRange
            : userFacingError(reason, copy.loadFailed),
        });
      });
    return () => controller.abort();
  }, [copy, date, floorId, key]);

  // Uncontrolled, because a half-typed date reads as empty and React would restore the old one.
  // No min or max either: within one year Chrome locks the year and types its digits as a month.
  useEffect(() => {
    if (dateRef.current && dateRef.current.value !== shownDate)
      dateRef.current.value = shownDate;
  }, [shownDate]);

  function clearMessages() {
    setActionError(null);
    setNotice(null);
  }

  function changeDate(next: string | null) {
    clearMessages();
    setDate(next);
  }

  // Messages name the date, because the user may have moved on before the answer arrives.
  function describe(template: string, seat: string, day: string) {
    return formatMessage(template, {
      seat,
      date: new Intl.DateTimeFormat(
        languageFromDocument() === "vi" ? "vi-VN" : "en-US",
        { dateStyle: "medium" },
      ).format(new Date(`${day}T00:00:00`)),
    });
  }

  async function book(seat: MapSeat) {
    if (!map) return;
    clearMessages();
    setBusy(true);
    try {
      const result = await bookSeat(seat.id, map.date, copy.bookFailed);
      // Leave the map alone when another date or floor has been loaded since.
      setLoaded((current) =>
        current?.key === key ? { key, map: result.map } : current,
      );
      if (result.conflict)
        setActionError(describe(copy.conflict, seat.label, map.date));
      else setNotice(describe(copy.booked, seat.label, map.date));
    } catch (reason) {
      if (reason instanceof ApiError) setReload((count) => count + 1);
      else userFacingError(reason, copy.bookFailed);
      setActionError(describe(copy.bookFailed, seat.label, map.date));
    } finally {
      setBusy(false);
    }
  }

  async function release(booking: NonNullable<SeatMap["my_booking"]>) {
    clearMessages();
    setBusy(true);
    try {
      await releaseSeat(booking.id, copy.releaseFailed);
      setNotice(describe(copy.released, booking.seat_label, booking.date));
    } catch (reason) {
      if (!(reason instanceof ApiError))
        userFacingError(reason, copy.releaseFailed);
      setActionError(
        describe(copy.releaseFailed, booking.seat_label, booking.date),
      );
    } finally {
      setReload((count) => count + 1);
      setBusy(false);
    }
  }

  const canBook =
    map !== null && !map.is_past && !map.ineligible_reasons.length;
  const selected = map?.seats.find((seat) => seat.id === selectedId);
  const bookButton = (seat: MapSeat) =>
    seat.is_taken || !canBook ? null : (
      <button
        className="btn btn-primary h-auto min-h-11 max-w-full"
        disabled={busy}
        onClick={() => void book(seat)}
        type="button"
      >
        {formatMessage(map?.my_booking ? copy.moveHere : copy.book, {
          seat: seat.label,
        })}
      </button>
    );

  return (
    <section className="space-y-6 wrap-anywhere">
      <header>
        <p className="text-primary font-semibold">{copy.eyebrow}</p>
        <h1 className="mt-1 text-3xl font-bold tracking-tight">{copy.title}</h1>
        <p className="text-base-content/70 mt-2">{copy.intro}</p>
      </header>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="fieldset">
          <span className="fieldset-legend">{copy.date}</span>
          <input
            className="input w-full"
            onBlur={(event) => {
              event.target.value = shownDate;
            }}
            onChange={(event) => {
              const next = event.target.value;
              // Typing a year passes through 0002, 0020 and 0202.
              if (next >= "1000") changeDate(next);
            }}
            ref={dateRef}
            type="date"
          />
        </label>
        {floors.length > 1 ? (
          <label className="fieldset">
            <span className="fieldset-legend">{copy.floor}</span>
            <select
              className="select w-full"
              onChange={(event) => {
                clearMessages();
                setFloorId(Number(event.target.value));
              }}
              value={map ? map.floor?.id : (floorId ?? loaded?.map.floor?.id)}
            >
              {floors.map((floor) => (
                <option key={floor.id} value={floor.id}>
                  {`${floor.name} (${floor.base_location})`}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>

      {actionError ? (
        <div className="alert alert-error" role="alert">
          <span>{actionError}</span>
        </div>
      ) : null}
      <div role="status">
        {notice ? (
          <div className="alert alert-success">
            <span>{notice}</span>
          </div>
        ) : null}
      </div>

      {loadError ? (
        <div className="alert alert-error" role="alert">
          <span>{loadError}</span>
          <button
            className="btn btn-sm"
            onClick={() => setReload((count) => count + 1)}
            type="button"
          >
            {messagesFor().common.retry}
          </button>
          <button
            className="btn btn-sm"
            onClick={() => changeDate(null)}
            type="button"
          >
            {copy.goToToday}
          </button>
        </div>
      ) : null}
      {!map && !loadError ? (
        <div className="skeleton h-96 w-full" role="status">
          <span className="sr-only">{copy.loading}</span>
        </div>
      ) : null}

      {map ? (
        <>
          <div className="card bg-base-200 shadow-sm">
            <div className="card-body flex-row flex-wrap items-center justify-between gap-3">
              <p>
                {map.my_booking
                  ? formatMessage(copy.yourSeat, {
                      seat: map.my_booking.seat_label,
                      floor: map.my_booking.floor_name,
                    })
                  : copy.noSeatHeld}
              </p>
              {map.my_booking && !map.is_past ? (
                <button
                  className="btn h-auto min-h-11 max-w-full"
                  disabled={busy}
                  onClick={() => {
                    if (map.my_booking) void release(map.my_booking);
                  }}
                  type="button"
                >
                  {formatMessage(copy.release, {
                    seat: map.my_booking.seat_label,
                  })}
                </button>
              ) : null}
            </div>
          </div>
          {map.is_past ? (
            <div className="alert alert-info alert-soft">
              <span>{copy.pastReadOnly}</span>
            </div>
          ) : null}
          {map.ineligible_reasons.length ? (
            <div className="alert alert-warning">
              <span>
                {formatMessage(copy.ineligible, {
                  reason: map.ineligible_reasons
                    .map((reason) => reasonLabel(reason, copy))
                    .join(", "),
                })}
              </span>
            </div>
          ) : null}
          {!map.is_past && !map.floor ? <p>{copy.noFloors}</p> : null}
          {map.floor && !map.seats.length ? <p>{copy.noSeats}</p> : null}
        </>
      ) : null}

      {map?.floor && map.seats.length ? (
        <>
          <div aria-label={copy.viewLabel} className="join" role="group">
            {(["map", "list"] as const).map((option) => (
              <button
                aria-pressed={view === option}
                className={`btn join-item min-h-11 ${view === option ? "btn-neutral" : ""}`}
                key={option}
                onClick={() => setView(option)}
                type="button"
              >
                {option === "map" ? copy.mapView : copy.listView}
              </button>
            ))}
          </div>
          {view === "map" ? (
            <div className="space-y-4">
              <PlanCanvas floorName={map.floor.name} plan={map.floor.plan}>
                {map.seats.map((seat) => (
                  <button
                    aria-label={formatMessage(copy.seatState, {
                      seat: seat.label,
                      state: stateLabel(seat, copy),
                    })}
                    aria-pressed={seat.id === selectedId}
                    className={`btn absolute h-11 min-w-11 -translate-x-1/2 -translate-y-1/2 gap-1 px-2 ${
                      seat.is_mine
                        ? "btn-primary"
                        : seat.is_taken
                          ? "btn-neutral border-dashed"
                          : "bg-base-100"
                    } ${seat.id === selectedId ? "outline-base-content z-10 outline-2 outline-offset-2" : ""}`}
                    key={seat.id}
                    onClick={() => setSelectedId(seat.id)}
                    style={{ left: `${seat.x}%`, top: `${seat.y}%` }}
                    type="button"
                  >
                    <StateIcon seat={seat} />
                    {seat.label}
                  </button>
                ))}
              </PlanCanvas>
              <div
                aria-live="polite"
                className="flex min-h-11 flex-wrap items-center gap-3"
              >
                {selected ? (
                  <>
                    <p>
                      {formatMessage(copy.seatState, {
                        seat: selected.label,
                        state: stateLabel(selected, copy),
                      })}
                    </p>
                    {bookButton(selected)}
                  </>
                ) : (
                  <p className="text-base-content/70">{copy.mapHint}</p>
                )}
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">{copy.seat}</th>
                    <th scope="col">{copy.status}</th>
                    <th scope="col">{copy.action}</th>
                  </tr>
                </thead>
                <tbody>
                  {map.seats.map((seat) => (
                    <tr key={seat.id}>
                      <th scope="row">{seat.label}</th>
                      <td>
                        <span className="flex items-center gap-1">
                          <StateIcon seat={seat} />
                          {stateLabel(seat, copy)}
                        </span>
                      </td>
                      <td>{bookButton(seat)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : null}
    </section>
  );
}
