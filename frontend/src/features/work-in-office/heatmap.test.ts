import { afterEach, describe, expect, it } from "vitest";

import { messagesFor } from "../../lib/i18n";
import {
  addDays,
  dateReason,
  type HeatmapDay,
  leadingDays,
  shiftMonth,
  stateLabel,
} from "./heatmap";

const day: HeatmapDay = {
  date: "2026-07-28",
  record_id: null,
  review_state: null,
  intention: null,
  commitment: null,
  ineligible_reason: null,
  unavailable_reason: null,
  action: null,
};

describe("heatmap helpers", () => {
  afterEach(() => {
    document.documentElement.lang = "en";
  });

  it("combines why a day is unavailable with what is saved on it", () => {
    const copy = messagesFor("en").dashboard;

    expect(stateLabel(day, copy)).toBe("empty eligible date");
    expect(
      stateLabel(
        {
          ...day,
          ineligible_reason: "Weekend",
          unavailable_reason: "Weekend",
          intention: "home",
          commitment: "firm",
        },
        copy,
      ),
    ).toBe("Ineligible: weekend. firm home intention");
    expect(
      stateLabel(
        { ...day, ineligible_reason: "Weekend", review_state: "approved" },
        copy,
      ),
    ).toBe("Ineligible: weekend. approved");
  });

  it("translates known reasons and keeps unknown ones", () => {
    const copy = messagesFor("vi").dashboard;

    expect(
      dateReason("Approved leave; Approved remote-work exception; Other", copy),
    ).toBe(`${copy.reasonLeave}; ${copy.reasonRemote}; Other`);
    expect(
      dateReason(
        "This work date is closed. Ask HR/admin for an audited override.",
        copy,
      ),
    ).toBe(copy.reasonClosed);
    expect(
      dateReason("This date is outside the active fiscal period.", copy),
    ).toBe(copy.reasonOutsidePeriod);
  });

  it("calculates calendar positions across months and week starts", () => {
    expect(leadingDays("2026-07", 1)).toBe(2);
    expect(leadingDays("2026-07", 0)).toBe(3);
    expect(leadingDays("2026-11", 0)).toBe(0);
    expect(leadingDays("2026-11", 1)).toBe(6);
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
  });
});
