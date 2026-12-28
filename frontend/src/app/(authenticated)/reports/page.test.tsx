import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiFetch }));

import ReportsPage from "./page";

const periods = [
  {
    id: 2,
    name: "FY26 H2",
    state: "active",
    start_date: "2026-07-01",
    end_date: "2026-12-31",
  },
  {
    id: 1,
    name: "FY26 H1",
    state: "final",
    start_date: "2026-01-15",
    end_date: "2026-06-30",
  },
];
const day = (date: string, extra = {}) => ({
  date,
  eligible: true,
  reason: null,
  assignment_status: "benched",
  rule_version: 4,
  expected_fraction: "0.60",
  approval_credit: "0",
  self_submitted_credit: "0",
  review_state: null,
  approval_method: null,
  location_choice: null,
  ...extra,
});
const report = {
  approved_days: "1",
  self_submitted_days: "1",
  expected_fraction_sum: "3.00",
  expected_display: "3.00",
  ratio_display: "33.34%",
  balance: "-2.00",
  self_submitted_ratio_display: "33.34%",
  self_submitted_balance: "-2.00",
  percentage: "33.34",
  unrounded_percentage: "33.333333",
  pending_count: 2,
  pending_assignment_count: 1,
  remaining_eligible_days: 9,
  company_date: "2026-07-24",
  timezone: "Asia/Ho_Chi_Minh",
  periods,
  period_id: 2,
  period_state: "active",
  reconciliation_cutoff: "2027-01-14T16:59:59Z",
  revision: null,
  corrects_revision: null as number | null,
  start_date: "2026-07-01",
  end_date: "2026-07-24",
  ledger: [
    day("2026-07-17", {
      approval_credit: "1",
      location_choice: "in_office",
      review_state: "approved",
    }),
    day("2026-07-18", { eligible: false, reason: "Weekend" }),
    day("2026-07-19", {
      eligible: false,
      reason: "Weekend",
      review_state: "expired_pending",
    }),
    day("2026-07-20", {
      eligible: false,
      reason: "Public holiday; Approved leave",
    }),
  ],
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

function screenWidth(narrow: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      addEventListener: vi.fn(),
      matches: narrow,
      removeEventListener: vi.fn(),
    }),
  });
}

describe("Reports page", () => {
  beforeEach(() => {
    document.documentElement.lang = "en";
    screenWidth(false);
    apiFetch.mockImplementation(async () => json(report));
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    document.documentElement.lang = "en";
  });

  it("explains the result, its rounding and what can still change it", async () => {
    render(<ReportsPage />);

    expect(
      await screen.findByText("1 approved / 3.00 expected = 33.34%"),
    ).toBeVisible();
    expect(screen.getByText(/^33.333333% before rounding/)).toBeVisible();
    const fact = (term: string) =>
      screen.getByText(term, { selector: "dt" }).nextSibling;
    expect(fact("Pending claims")).toHaveTextContent("2");
    expect(fact("Pending assignment")).toHaveTextContent("1");
    expect(fact("Remaining eligible days in period")).toHaveTextContent("9");
    expect(fact("Period state")).toHaveTextContent("Active");
    expect(fact("Reconciliation cutoff")).toHaveTextContent("Jan 14, 2027");
    expect(screen.getByRole("progressbar")).toHaveValue(33.34);
  });

  it("caps visual progress without capping the percentage", async () => {
    apiFetch.mockImplementation(async () =>
      json({ ...report, percentage: "111.12", ratio_display: "111.12%" }),
    );
    render(<ReportsPage />);

    expect(await screen.findByRole("progressbar")).toHaveValue(100);
    expect(screen.getAllByText("111.12%")).not.toHaveLength(0);
  });

  it("hides ordinary weekends until every day is requested", async () => {
    render(<ReportsPage />);
    const ledger = await screen.findByLabelText("Ratio ledger");

    expect(within(ledger).queryByText("Jul 18, 2026")).toBeNull();
    expect(within(ledger).getByText("Jul 19, 2026")).toBeVisible();
    expect(
      within(ledger).getByText("Public holiday; Approved leave"),
    ).toBeVisible();
    expect(within(ledger).getByText("In office")).toBeVisible();
    expect(within(ledger).getAllByText("Rule 4")).not.toHaveLength(0);

    fireEvent.click(screen.getByLabelText("Show every calendar day"));
    expect(within(ledger).getByText("Jul 18, 2026")).toBeVisible();
  });

  it("uses disclosure rows on a narrow screen", async () => {
    screenWidth(true);
    render(<ReportsPage />);
    const ledger = await screen.findByLabelText("Ratio ledger");

    expect(within(ledger).queryByRole("table")).toBeNull();
    const row = within(ledger).getByText("Jul 17, 2026").closest("details");
    expect(row).toHaveTextContent("Expected 0.60, approved 1");
    expect(row).toHaveTextContent("Work locationIn office");
  });

  it.each([
    ["an open period", {}, "alert-warning"],
    [
      "a missed final period",
      {
        period_state: "final",
        period_id: 1,
        start_date: "2026-01-15",
        end_date: "2026-06-30",
      },
      "alert-error",
    ],
  ])("marks the deficit of %s", async (_name, extra, className) => {
    apiFetch.mockImplementation(async () => json({ ...report, ...extra }));
    render(<ReportsPage />);

    expect(
      (await screen.findByText(/2.00 expected day/)).closest('[role="status"]'),
    ).toHaveClass(className);
  });

  it("does not call one short month of a final period a final miss", async () => {
    apiFetch.mockImplementation(async () =>
      json({
        ...report,
        period_state: "final",
        period_id: 1,
        start_date: "2026-05-01",
        end_date: "2026-05-31",
      }),
    );
    render(<ReportsPage />);

    await screen.findByRole("progressbar");
    expect(screen.queryByText(/2.00 expected day/)).toBeNull();
  });

  it("switches the fiscal period and month inside its limits", async () => {
    render(<ReportsPage />);
    await screen.findByRole("progressbar");

    fireEvent.change(screen.getByLabelText("Fiscal period"), {
      target: { value: "1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Calculate" }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenLastCalledWith(
        "/api/v1/reports/?start_date=2026-01-15&end_date=2026-06-30",
      ),
    );

    await waitFor(() =>
      expect(screen.getByLabelText("Fiscal period")).toHaveValue("2"),
    );
    fireEvent.change(screen.getByLabelText("Range"), {
      target: { value: "month" },
    });
    expect(screen.getByLabelText("Month")).toHaveValue("2026-07");
    fireEvent.click(screen.getByRole("button", { name: "Calculate" }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenLastCalledWith(
        "/api/v1/reports/?start_date=2026-07-01&end_date=2026-07-24",
      ),
    );
  });

  it("still offers earlier periods when none covers today", async () => {
    apiFetch.mockImplementationOnce(async () =>
      json(
        {
          detail: "Selected range must be inside one fiscal period.",
          company_date: "2027-02-01",
          periods,
        },
        400,
      ),
    );
    render(<ReportsPage />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Selected range must be inside one fiscal period.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Calculate" }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenLastCalledWith(
        "/api/v1/reports/?start_date=2026-07-01&end_date=2026-12-31",
      ),
    );
    expect(await screen.findByRole("progressbar")).toBeInTheDocument();
  });

  it("names the corrected revision", async () => {
    apiFetch.mockImplementation(async () =>
      json({ ...report, revision: 2, corrects_revision: 1 }),
    );
    render(<ReportsPage />);

    expect(await screen.findByText("Corrects revision 1")).toBeVisible();
    expect(screen.getByText("finalized revision 2")).toBeVisible();
  });

  it("keeps the report and filters when the export fails", async () => {
    render(<ReportsPage />);
    await screen.findByRole("progressbar");
    apiFetch.mockImplementation(async () => json({ detail: "x" }, 503));
    fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Unable to export the current report.",
    );
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
  });

  it("shows no English to a Vietnamese reader", async () => {
    document.documentElement.lang = "vi";
    render(<ReportsPage />);
    const ledger = await screen.findByLabelText("Sổ tính tỷ lệ");

    expect(
      within(ledger).getByText("Ngày nghỉ lễ; Nghỉ phép đã duyệt"),
    ).toBeVisible();
    expect(within(ledger).getByText("17 thg 7, 2026")).toBeVisible();
    expect(document.body.textContent).not.toMatch(
      /Weekend|holiday|Active|Rule|expired|approved/,
    );
  });
});
