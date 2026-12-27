import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiFetch }));

import ApprovalsPage from "./page";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const claim = {
  id: 7,
  employee_name: "Ada Lovelace",
  employee_email: "ada@example.com",
  base_location_name: "HCM",
  work_date: "2026-07-24",
  note_present: true,
  review_state: "pending",
  version: 1,
  submitted_at: "2026-07-24T01:00:00Z",
};
let replies: Record<string, () => Response | Promise<Response>>;

describe("Approvals page", () => {
  beforeEach(() => {
    document.documentElement.lang = "en";
    replies = {
      "/api/v1/users/me/": () => json({ memberships: [{ role: "manager" }] }),
      "/api/v1/approvals/?page=1": () => json([claim]),
      "/api/v1/approvals/count/": () => json({ count: 1 }),
      "/api/v1/approvals/7/": () => json({ ...claim, note: "Badge failed" }),
    };
    apiFetch.mockImplementation(async (path: string) => replies[path]());
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    document.documentElement.lang = "en";
  });

  it("lets the manager read the note on demand", async () => {
    render(<ApprovalsPage />);

    const toggle = await screen.findByRole("button", { name: "Read note" });
    expect(apiFetch).not.toHaveBeenCalledWith("/api/v1/approvals/7/");
    fireEvent.click(toggle);

    expect(await screen.findByText("Badge failed")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Hide note" }));
    expect(screen.queryByText("Badge failed")).toBeNull();
  });

  it("reports a note that cannot load and allows another try", async () => {
    replies["/api/v1/approvals/7/"] = () => json({}, 503);
    render(<ApprovalsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Read note" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Unable to load the note. Try again.",
    );
    expect(screen.getByRole("button", { name: "Read note" })).toBeEnabled();
  });

  it.each([
    [409, "Claim changed. Reload latest state and retry.", /^Claim changed/],
    [
      400,
      "The fiscal reconciliation cutoff has passed.",
      "The fiscal reconciliation cutoff has passed.",
    ],
    [503, "Internal", "Unable to save the decision. Try again."],
  ])("explains a %i decision failure", async (status, detail, shown) => {
    replies["/api/v1/approvals/7/approve/"] = () => json({ detail }, status);
    render(<ApprovalsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(shown);
  });

  it("explains a failed decision and the claim date in Vietnamese", async () => {
    document.documentElement.lang = "vi";
    replies["/api/v1/approvals/7/approve/"] = () =>
      json({ detail: "The fiscal reconciliation cutoff has passed." }, 400);
    render(<ApprovalsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Phê duyệt" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Đã qua hạn đối soát của kỳ tài chính.",
    );
    expect(screen.getByText("24 thg 7, 2026")).toBeVisible();
  });

  it("recovers when undo cannot reach the service", async () => {
    replies["/api/v1/approvals/7/approve/"] = () => json({ version: 2 });
    replies["/api/v1/approvals/7/undo/"] = () =>
      Promise.reject(new TypeError("offline"));
    render(<ApprovalsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    // The queue reloads after an approval; wait so it cannot clear the undo error.
    await waitFor(() =>
      expect(
        apiFetch.mock.calls.filter(
          ([path]) => path === "/api/v1/approvals/?page=1",
        ),
      ).toHaveLength(2),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Undo approval" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Unable to save the decision. Try again.",
    );
    expect(screen.getByRole("button", { name: "Undo approval" })).toBeEnabled();
  });

  it("names undo and reversal events in the history", async () => {
    replies["/api/v1/approvals/7/timeline/?page=1"] = () =>
      json({
        results: [
          "work_logs.approval_undone",
          "work_logs.approval_reversed_by_admin",
        ].map((event_type, id) => ({
          id,
          event_type,
          details: { from_state: "expired_pending", to_state: "pending" },
          created_at: "2026-07-24T00:00:00Z",
        })),
        next_page: null,
      });
    render(<ApprovalsPage />);
    fireEvent.click(
      await screen.findByRole("button", { name: "View history" }),
    );

    await waitFor(() =>
      expect(screen.getByText("Approval undone")).toBeVisible(),
    );
    expect(screen.getByText("Approval reversed by HR/admin")).toBeVisible();
    expect(screen.getAllByText(/Expired pending/)).toHaveLength(2);
  });
});
