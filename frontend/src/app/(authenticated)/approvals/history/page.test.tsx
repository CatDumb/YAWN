import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiFetch, search } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  search: { value: "" },
}));
vi.mock("@/lib/api", () => ({ apiFetch }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(search.value),
}));

import DecisionHistoryPage from "./page";

const decision = {
  id: 1,
  record_id: 7,
  employee_name: "Ada Lovelace",
  employee_email: "ada@example.com",
  work_date: "2026-07-24",
  outcome: "rejected",
  reason: "No badge",
  decided_at: "2026-07-24T01:00:00Z",
  ended_by: "work_logs.record_resubmitted",
};
const reply = (results: unknown[], next_page: number | null = null) =>
  new Response(JSON.stringify({ results, next_page }));

describe("Decision history page", () => {
  beforeEach(() => {
    search.value = "";
    window.history.replaceState(null, "", "/approvals/history");
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows each decision with what happened to it later", async () => {
    search.value = "outcome=rejected";
    apiFetch.mockImplementation(async () =>
      reply(
        [
          decision,
          { ...decision, id: 2, reason: "", record_id: null, ended_by: null },
        ],
        2,
      ),
    );
    render(<DecisionHistoryPage />);

    expect(await screen.findByText("No badge")).toBeVisible();
    expect(screen.getByText("Corrected and resubmitted")).toBeVisible();
    expect(screen.getByRole("cell", { name: "None" })).toBeVisible();
    expect(apiFetch).toHaveBeenCalledWith(
      "/api/v1/approvals/history/?page=1&outcome=rejected",
    );
    expect(screen.queryByRole("button", { name: /Undo|Approve/ })).toBeNull();
    expect(screen.getByText(/no longer belongs to you/)).toBeVisible();
    expect(apiFetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "View evidence" }));
    fireEvent.click(screen.getByRole("button", { name: "View endorsements" }));
    expect(apiFetch.mock.calls.slice(1).map(([url]) => url)).toEqual([
      "/api/v1/work-in-office/7/evidence/",
      "/api/v1/endorsements/claims/7/",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(window.location.search).toBe("?outcome=rejected&page=2");
  });

  it("recovers from a failed load", async () => {
    apiFetch.mockResolvedValueOnce(new Response("{}", { status: 503 }));
    apiFetch.mockResolvedValueOnce(reply([]));
    render(<DecisionHistoryPage />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Unable to load your decisions. Try again.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByText("You have not decided any claims yet."),
    ).toBeVisible();
  });
});
