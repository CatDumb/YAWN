import { formatMessage, type messagesFor } from "../../lib/i18n";
import { apiMessage } from "../../lib/labels";

type DashboardCopy = ReturnType<typeof messagesFor>["dashboard"];

export type HeatmapDay = {
  date: string;
  record_id: number | null;
  review_state: string | null;
  intention: string | null;
  commitment: "firm" | "flexible" | null;
  ineligible_reason: string | null;
  unavailable_reason: string | null;
  action: "open" | "create" | "plan" | "edit_plan" | null;
};

type HeatmapStateKey =
  | "approved"
  | "pending"
  | "pending_assignment"
  | "rejected"
  | "not_required"
  | "draft"
  | "expired_pending"
  | "ineligible"
  | "office_intention"
  | "home_intention"
  | "empty";

export type HeatmapState = {
  key: HeatmapStateKey;
  commitment?: "firm" | "flexible";
};

type HeatmapVisual = {
  className: string;
  label: string;
  symbol: string;
};

export function joinClassNames(...classes: string[]) {
  return classes.join(" ");
}

export function formatDate(value: string) {
  const locale =
    typeof document === "undefined" ? "en" : document.documentElement.lang;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(
    new Date(`${value}T00:00:00`),
  );
}

export function reviewStateLabel(value: string | null, copy: DashboardCopy) {
  if (value === "approved") return copy.stateApproved;
  if (value === "pending") return copy.statePending;
  if (value === "pending_assignment") return copy.statePendingAssignment;
  if (value === "rejected") return copy.stateRejected;
  if (value === "expired_pending") return copy.stateExpiredPending;
  if (value === "not_required") return copy.stateNotRequired;
  if (value === "draft") return copy.stateDraft;
  return value?.replaceAll("_", " ") ?? "";
}

function locationLabel(value: string, copy: DashboardCopy) {
  if (value === "office") return copy.locationOffice;
  if (value === "home") return copy.locationHome;
  return value;
}

function commitmentLabel(value: string, copy: DashboardCopy) {
  if (value === "firm") return copy.commitmentFirm;
  if (value === "flexible") return copy.commitmentFlexible;
  return value;
}

export function heatmapState(day: HeatmapDay): HeatmapState {
  if (day.ineligible_reason) return { key: "ineligible" };
  if (day.review_state === "approved") return { key: "approved" };
  if (day.review_state === "pending") return { key: "pending" };
  if (day.review_state === "pending_assignment")
    return { key: "pending_assignment" };
  if (day.review_state === "rejected") return { key: "rejected" };
  if (day.review_state === "expired_pending") return { key: "expired_pending" };
  if (day.review_state === "not_required") return { key: "not_required" };
  if (day.review_state === "draft") return { key: "draft" };
  if (day.intention === "office")
    return {
      key: "office_intention",
      commitment: day.commitment ?? "flexible",
    };
  if (day.intention === "home")
    return { key: "home_intention", commitment: day.commitment ?? "flexible" };
  return { key: "empty" };
}

export function heatmapVisual(
  state: HeatmapState,
  copy: DashboardCopy,
): HeatmapVisual {
  if (state.key === "approved")
    return {
      className: joinClassNames(
        "border-success",
        "bg-success",
        "text-success-content",
      ),
      label: copy.stateApproved,
      symbol: "✓",
    };
  if (state.key === "pending")
    return {
      className: joinClassNames("border-info", "bg-info", "text-info-content"),
      label: copy.statePending,
      symbol: "◷",
    };
  if (state.key === "pending_assignment")
    return {
      className: joinClassNames(
        "border-accent",
        "bg-accent",
        "text-accent-content",
      ),
      label: copy.statePendingAssignment,
      symbol: "M",
    };
  if (state.key === "rejected")
    return {
      className: joinClassNames(
        "border-[var(--color-heatmap-rejected)]",
        "bg-[var(--color-heatmap-rejected)]",
        "text-[var(--color-heatmap-rejected-content)]",
      ),
      label: copy.stateRejected,
      symbol: "×",
    };
  if (state.key === "not_required")
    return {
      className: joinClassNames(
        "border-base-300",
        "bg-base-300",
        "text-base-content",
      ),
      label: copy.stateNotRequired,
      symbol: "×",
    };
  if (state.key === "draft")
    return {
      className: joinClassNames(
        "border-base-300",
        "bg-base-100",
        "text-base-content",
      ),
      label: copy.stateDraft,
      symbol: "•",
    };
  if (state.key === "expired_pending")
    return {
      className: joinClassNames(
        "border-base-300",
        "bg-base-300",
        "text-base-content",
      ),
      label: copy.stateExpiredPending,
      symbol: "⌛",
    };
  if (state.key === "ineligible")
    return {
      className: joinClassNames(
        "border-base-300",
        "bg-base-200",
        "text-base-content/70",
      ),
      label: copy.stateIneligible,
      symbol: "X",
    };
  if (state.key === "office_intention")
    return {
      className:
        state.commitment === "firm"
          ? joinClassNames(
              "border-warning",
              "bg-warning",
              "text-warning-content",
            )
          : joinClassNames(
              "border-warning",
              "bg-warning/30",
              "text-base-content",
            ),
      label: formatMessage(copy.planIntention, {
        commitment: commitmentLabel(state.commitment ?? "flexible", copy),
        location: copy.locationOffice,
      }),
      symbol: "✓",
    };
  if (state.key === "home_intention")
    return {
      className:
        state.commitment === "firm"
          ? joinClassNames(
              "border-warning",
              "bg-warning",
              "text-warning-content",
            )
          : joinClassNames(
              "border-warning",
              "bg-warning/30",
              "text-base-content",
            ),
      label: formatMessage(copy.planIntention, {
        commitment: commitmentLabel(state.commitment ?? "flexible", copy),
        location: copy.locationHome,
      }),
      symbol: "×",
    };
  return {
    className: joinClassNames(
      "border-base-300",
      "bg-base-100",
      "text-base-content/70",
    ),
    label: copy.stateEmpty,
    symbol: "○",
  };
}

// The API returns English reasons, joined with "; ".
const reasonKeys = [
  [/^Weekend$/, "reasonWeekend"],
  [/^Public holiday$/, "reasonHoliday"],
  [/^Approved leave$/, "reasonLeave"],
  [/^Approved remote-work exception$/, "reasonRemote"],
  [/^This work date is closed\b/, "reasonClosed"],
  [/^This date is outside the active fiscal period\b/, "reasonOutsidePeriod"],
] as const;

/** Translate the reasons the API can return. An unknown reason stays as it is. */
export function dateReason(reason: string, copy: DashboardCopy) {
  return reason
    .split("; ")
    .map((part) => {
      const known = reasonKeys.find(([pattern]) => pattern.test(part));
      return known ? copy[known[1]] : apiMessage(part, part);
    })
    .join("; ");
}

export function intentionLabel(
  location: string,
  commitment: string,
  copy: DashboardCopy,
) {
  return formatMessage(copy.planIntention, {
    commitment: commitmentLabel(commitment, copy),
    location: locationLabel(location, copy),
  });
}

export function stateLabel(day: HeatmapDay, copy: DashboardCopy) {
  const parts: string[] = [];
  if (day.ineligible_reason)
    parts.push(
      formatMessage(copy.ineligibleReason, {
        reason: dateReason(day.ineligible_reason, copy),
      }),
    );
  if (day.review_state) parts.push(reviewStateLabel(day.review_state, copy));
  else {
    if (day.intention)
      parts.push(
        intentionLabel(day.intention, day.commitment ?? "flexible", copy),
      );
    if (day.unavailable_reason && !day.ineligible_reason)
      parts.push(dateReason(day.unavailable_reason, copy));
  }
  return parts.join(". ") || copy.stateEmpty;
}

export function legendStates(): HeatmapState[] {
  return [
    { key: "approved" },
    { key: "pending" },
    { key: "pending_assignment" },
    { key: "rejected" },
    { key: "not_required" },
    { key: "draft" },
    { key: "expired_pending" },
    { key: "ineligible" },
    { key: "office_intention", commitment: "firm" },
    { key: "office_intention", commitment: "flexible" },
    { key: "home_intention", commitment: "firm" },
    { key: "home_intention", commitment: "flexible" },
    { key: "empty" },
  ];
}

function isoDate(value: Date) {
  const year = String(value.getFullYear()).padStart(4, "0");
  const month = String(value.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}-${String(value.getDate()).padStart(2, "0")}`;
}

export function shiftMonth(value: string, increment: number) {
  const base = value ? new Date(`${value}-01T00:00:00`) : new Date();
  base.setMonth(base.getMonth() + increment);
  return isoDate(base).slice(0, 7);
}

export function addDays(value: string, days: number) {
  const next = new Date(`${value}T00:00:00`);
  next.setDate(next.getDate() + days);
  return isoDate(next);
}

/** Blank cells before day 1. `weekStart` is 1 for Monday or 0 for Sunday. */
export function leadingDays(month: string, weekStart: 0 | 1) {
  return (new Date(`${month}-01T00:00:00`).getDay() - weekStart + 7) % 7;
}
