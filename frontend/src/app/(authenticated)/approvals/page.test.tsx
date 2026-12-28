import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiFetch }));
vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useSearchParams: () =>
      new URLSearchParams(
        useSyncExternalStore(
          (notify) => {
            window.addEventListener("test:address", notify);
            return () => window.removeEventListener("test:address", notify);
          },
          () => window.location.search,
        ),
      ),
  };
});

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
const grace = {
  ...claim,
  id: 8,
  employee_name: "Grace Hopper",
  employee_email: "grace@example.com",
  note_present: false,
  version: 4,
};
const batchPath = "/api/v1/approvals/batch-approve/";
const bodyOf = (path: string) =>
  JSON.parse(apiFetch.mock.calls.find(([url]) => url === path)![1].body);
const goTo = (search: string) =>
  act(() => {
    window.history.replaceState(null, "", `/approvals${search}`);
    window.dispatchEvent(new Event("test:address"));
  });
let replies: Record<string, () => Response | Promise<Response>>;

describe("Approvals page", () => {
  beforeEach(() => {
    document.documentElement.lang = "en";
    window.history.replaceState(null, "", "/approvals");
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

  it("approves the selected claims together and keeps failures selected", async () => {
    let decided = false;
    const badge = vi.fn();
    window.addEventListener("yawn:approvals", badge);
    replies["/api/v1/approvals/?page=1"] = () =>
      json(decided ? [{ ...grace, version: 5 }] : [claim, grace]);
    replies[batchPath] = () => {
      decided = true;
      return json({
        results: [
          { id: 7, status: "approved", version: 2 },
          { id: 8, status: "changed", detail: "Claim changed." },
        ],
      });
    };
    render(<ApprovalsPage />);

    fireEvent.click(
      await screen.findByLabelText("Select all 2 claims shown on this page"),
    );
    expect(
      screen.getByRole("button", { name: "Approve selected (2)" }),
    ).toHaveAccessibleDescription(/has no undo/);
    fireEvent.click(
      screen.getByRole("button", { name: "Approve selected (2)" }),
    );

    const outcome = await screen.findByRole("alert");
    expect(outcome).toHaveTextContent("Approved claims: 1.");
    expect(outcome).toHaveTextContent(/Grace Hopper, Jul 24, 2026:.*changed/);
    expect(outcome).toHaveTextContent("cannot be undone here");
    await waitFor(() => expect(outcome).toHaveFocus());
    expect(bodyOf(batchPath)).toEqual({
      items: [
        { id: 7, version: 1 },
        { id: 8, version: 4 },
      ],
    });
    expect(badge).toHaveBeenCalledTimes(1);
    window.removeEventListener("yawn:approvals", badge);
    await waitFor(() =>
      expect(screen.queryByText("ada@example.com")).toBeNull(),
    );
    expect(
      await screen.findByLabelText(
        "Select claim of Grace Hopper for Jul 24, 2026",
      ),
    ).toBeChecked();
    expect(screen.queryByRole("button", { name: "Undo approval" })).toBeNull();
  });

  it("keeps the selection when the batch result is unknown", async () => {
    replies[batchPath] = () => Promise.reject(new TypeError("offline"));
    render(<ApprovalsPage />);
    fireEvent.click(await screen.findByLabelText(/^Select claim of Ada/));
    fireEvent.click(
      screen.getByRole("button", { name: "Approve selected (1)" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Some claims may already be approved",
    );
    expect(await screen.findByLabelText(/^Select claim of Ada/)).toBeChecked();
  });

  it("restores filters from the address and clears the selection on change", async () => {
    window.history.replaceState(null, "", "/approvals?search=100%25&page=2");
    replies["/api/v1/approvals/?page=2&search=100%25"] = () => json([claim]);
    render(<ApprovalsPage />);

    fireEvent.click(await screen.findByLabelText(/^Select claim of Ada/));
    expect(screen.getByLabelText("Employee")).toHaveValue("100%");
    goTo("");

    expect(
      await screen.findByLabelText(/^Select claim of Ada/),
    ).not.toBeChecked();
    expect(screen.getByLabelText("Employee")).toHaveValue("");
  });

  it("writes filters to the address from page one and checks the range", async () => {
    window.history.replaceState(null, "", "/approvals?page=2");
    replies["/api/v1/approvals/?page=2"] = () => json([claim]);
    replies[
      "/api/v1/approvals/?page=1&search=ada&end_date=2026-07-24&reconciliation_only=true"
    ] = () => json([]);
    render(<ApprovalsPage />);
    const set = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });

    await screen.findByLabelText(/^Select claim of Ada/);
    set("Employee", " ada ");
    set("Work date from", "2026-07-25");
    set("Work date to", "2026-07-24");
    fireEvent.click(screen.getByLabelText("Reconciliation period only"));
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    expect(screen.getByRole("alert")).toHaveTextContent("must not be before");
    expect(window.location.search).toBe("?page=2");

    set("Work date from", "");
    const apply = screen.getByRole("button", { name: "Apply filters" });
    apply.focus();
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    expect(window.location.search).toBe(
      "?search=ada&end_date=2026-07-24&reconciliation_only=true",
    );
    goTo(window.location.search);
    expect(
      await screen.findByText("No claims match these filters."),
    ).toBeVisible();
    expect(apply).toHaveFocus();
    expect(screen.getByLabelText("Employee")).toHaveValue("ada");
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    goTo(window.location.search);
    expect(await screen.findByLabelText(/^Select claim of Ada/)).toBeVisible();
    expect(screen.getByLabelText("Employee")).toHaveFocus();
    expect(screen.getByLabelText("Employee")).toHaveValue("");
    expect(
      screen.getByLabelText("Reconciliation period only"),
    ).not.toBeChecked();
  });

  it("offers a next page only when the server reports one", async () => {
    replies["/api/v1/approvals/?page=1"] = () =>
      new Response(JSON.stringify([claim]), {
        headers: { "X-Has-Next": "true" },
      });
    render(<ApprovalsPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    expect(window.location.search).toBe("?page=2");
  });

  it("fills an editable rejection reason from a preset", async () => {
    replies["/api/v1/approvals/7/reject/"] = () => json({ version: 2 });
    render(<ApprovalsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
    fireEvent.click(screen.getByRole("button", { name: /^You were on leave/ }));

    const input = screen.getByLabelText("Rejection reason");
    expect(input).toHaveValue(
      "You were on leave or working remotely on this date.",
    );
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "You were on leave." } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm rejection" }));
    await waitFor(() =>
      expect(bodyOf("/api/v1/approvals/7/reject/")).toEqual({
        version: 1,
        reason: "You were on leave.",
      }),
    );
  });
});
