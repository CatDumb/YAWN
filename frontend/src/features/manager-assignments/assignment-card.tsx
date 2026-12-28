"use client";

import { useRef, useState, type FormEvent } from "react";

import { apiFetch } from "../../lib/api";
import { responseDetail } from "../../lib/errors";
import { formatMessage, messagesFor } from "../../lib/i18n";
import { formatDay } from "../../lib/labels";

type Assignment = {
  id: number;
  manager_membership_id: number;
  manager_name: string;
  manager_available: boolean;
  effective_from: string;
  effective_to: string | null;
};
export type AssignmentRow = {
  employee_membership_id: number;
  name: string;
  email: string;
  has_manager: boolean;
  current: Assignment | null;
  upcoming: Assignment[];
};
export type Manager = { id: number; name: string; email: string };
type Action =
  | { kind: "assign" }
  | { kind: "end"; assignment: Assignment }
  | { kind: "cancel"; assignment: Assignment };

function nextDay(day: string) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/** Days before `start` that no assignment covers, or null. */
function uncoveredDays(row: AssignmentRow, start: string, today: string) {
  if (inEffect(row, start)) return null;
  const from = [row.current, ...row.upcoming].reduce((first, assignment) => {
    const end = assignment?.effective_to;
    return end && end < start && nextDay(end) > first ? nextDay(end) : first;
  }, today);
  if (from >= start) return null;
  const to = new Date(`${start}T00:00:00Z`);
  to.setUTCDate(to.getUTCDate() - 1);
  return { from, to: to.toISOString().slice(0, 10) };
}

function inEffect(row: AssignmentRow, day: string) {
  return [...(row.current ? [row.current] : []), ...row.upcoming].find(
    ({ effective_from, effective_to }) =>
      day >= effective_from && (effective_to === null || effective_to >= day),
  );
}

export function AssignmentCard({
  managers,
  onChanged,
  row,
  today,
}: {
  managers: Manager[];
  /** Reloads the list. `saved` is false when another change got in first. */
  onChanged: (saved: boolean) => void;
  row: AssignmentRow;
  today: string;
}) {
  const messages = messagesFor();
  const copy = messages.managerAssignments;
  const [action, setAction] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [start, setStart] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);

  const firstStart = row.current ? nextDay(today) : today;

  function open(next: Action) {
    setError(null);
    setStart(firstStart);
    setAction(next);
  }

  function close() {
    setError(null);
    setAction(null);
    // The form disappears with the focused button in it.
    headingRef.current?.focus();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action) return;
    const form = new FormData(event.currentTarget);
    const day = String(form.get("date"));
    const base = "/api/v1/manager-assignments/";
    setBusy(true);
    setError(null);
    try {
      const response =
        action.kind === "assign"
          ? await apiFetch(base, {
              method: "POST",
              body: JSON.stringify({
                employee_membership_id: row.employee_membership_id,
                manager_membership_id: Number(form.get("manager")),
                effective_from: day,
                replaces: inEffect(row, day)?.id ?? null,
              }),
            })
          : action.kind === "end"
            ? await apiFetch(`${base}${action.assignment.id}/end/`, {
                method: "POST",
                body: JSON.stringify({
                  effective_to: day,
                  previous_effective_to: action.assignment.effective_to,
                }),
              })
            : await apiFetch(`${base}${action.assignment.id}/`, {
                method: "DELETE",
              });
      if (response.ok) {
        setAction(null);
        onChanged(true);
      } else if (response.status === 409 || response.status === 404) {
        // An end or cancel form holds the old assignment, so it has to be opened again.
        if (action.kind !== "assign") close();
        setError(copy.changed);
        onChanged(false);
      } else setError(await responseDetail(response, copy.saveFailed));
    } catch {
      setError(copy.saveFailed);
    } finally {
      setBusy(false);
    }
  }

  const period = ({ effective_from, effective_to }: Assignment) =>
    effective_to
      ? formatMessage(copy.fromTo, {
          start: formatDay(effective_from),
          end: formatDay(effective_to),
        })
      : formatMessage(copy.from, { start: formatDay(effective_from) });
  const describe = (assignment: Assignment) => (
    <>
      <span className="font-medium">{assignment.manager_name}</span>{" "}
      <span className="text-base-content/70">{period(assignment)}</span>
      {assignment.manager_available ? null : (
        <span className="text-error block">{copy.unavailable}</span>
      )}
    </>
  );
  const actionButton = (label: string, next: Action) => (
    <button
      aria-label={formatMessage(copy.actionFor, {
        action: label,
        name: row.name,
      })}
      className="btn btn-sm"
      onClick={() => open(next)}
      type="button"
    >
      {label}
    </button>
  );
  const gap = uncoveredDays(row, start, today);
  const assignHint = gap
    ? formatMessage(copy.gapHint, {
        start: formatDay(gap.from),
        end: formatDay(gap.to),
      })
    : row.current && inEffect(row, start)
      ? copy.startTomorrowHint
      : null;
  const hint =
    action?.kind === "assign"
      ? assignHint
      : action?.kind === "end"
        ? copy.endHint
        : copy.cancelHint;
  const hintId = `assignment-hint-${row.employee_membership_id}`;

  return (
    <article
      className={`card bg-base-200 shadow-sm ${row.has_manager ? "" : "border-warning border-2"}`}
    >
      <div className="card-body gap-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2
              className="font-semibold wrap-anywhere"
              ref={headingRef}
              tabIndex={-1}
            >
              {row.name}
            </h2>
            <p className="text-base-content/70 text-sm wrap-anywhere">
              {row.email}
            </p>
          </div>
          {row.has_manager ? null : (
            <span className="badge badge-warning">{copy.noManager}</span>
          )}
        </div>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-base-content/70">{copy.current}</dt>
            <dd>{row.current ? describe(row.current) : "—"}</dd>
          </div>
          {row.upcoming.map((assignment) => (
            <div key={assignment.id}>
              <dt className="text-base-content/70">{copy.upcoming}</dt>
              <dd>{describe(assignment)}</dd>
            </div>
          ))}
        </dl>
        {error ? (
          <p className="text-error text-sm" role="alert">
            {error}
          </p>
        ) : null}
        {action ? (
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(event) => void submit(event)}
          >
            {action.kind === "assign" ? (
              <label className="min-w-0 flex-1 basis-56 space-y-1">
                <span className="block text-sm">{copy.manager}</span>
                <select
                  autoFocus
                  className="select w-full"
                  defaultValue=""
                  name="manager"
                  required
                >
                  <option value="">{copy.chooseManager}</option>
                  {managers
                    .filter(({ id }) => id !== row.employee_membership_id)
                    .map((manager) => (
                      <option key={manager.id} value={manager.id}>
                        {manager.name} ({manager.email})
                      </option>
                    ))}
                </select>
              </label>
            ) : null}
            {action.kind === "cancel" ? null : (
              <label className="space-y-1">
                <span className="block text-sm">
                  {action.kind === "assign" ? copy.startDate : copy.endDate}
                </span>
                <input
                  aria-describedby={hint ? hintId : undefined}
                  autoFocus={action.kind === "end"}
                  className="input"
                  defaultValue={action.kind === "assign" ? firstStart : today}
                  min={action.kind === "assign" ? firstStart : today}
                  name="date"
                  onChange={(event) => setStart(event.target.value)}
                  required
                  type="date"
                />
              </label>
            )}
            <button
              autoFocus={action.kind === "cancel"}
              className="btn btn-primary"
              disabled={busy}
              type="submit"
            >
              {action.kind === "cancel"
                ? copy.confirmCancel
                : messages.common.save}
            </button>
            <button
              className="btn"
              disabled={busy}
              onClick={close}
              type="button"
            >
              {messages.common.cancel}
            </button>
            {hint ? (
              <p
                className="text-base-content/70 w-full text-sm"
                id={hintId}
                role="status"
              >
                {hint}
              </p>
            ) : null}
          </form>
        ) : (
          <div className="flex flex-wrap gap-2">
            {actionButton(row.current ? copy.change : copy.assign, {
              kind: "assign",
            })}
            {row.current
              ? actionButton(copy.end, {
                  kind: "end",
                  assignment: row.current,
                })
              : null}
            {row.upcoming.map((assignment) => (
              <span className="contents" key={assignment.id}>
                {actionButton(copy.cancelUpcoming, {
                  kind: "cancel",
                  assignment,
                })}
              </span>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}
