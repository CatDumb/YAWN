import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiFetch, getCsrfToken, search } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  getCsrfToken: vi.fn(async () => "token"),
  search: { value: "" },
}));
vi.mock("@/lib/api", () => ({ apiFetch, getCsrfToken }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(search.value),
}));

import PlannerPage from "./page";

const intention = {
  id: 4,
  date: "2026-07-28",
  location: "office",
  commitment: "firm",
  note: "Private",
  excluded_reason: "",
  series_id: 2,
  version: 3,
};
let preference = {};
let intentions = [intention];

const json = (body: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(body), { status });

function respond(url: string, init?: RequestInit) {
  if (init?.method === "DELETE") return json(null, 204);
  if (init?.method === "PATCH") return json({ updated: 1 });
  if (url === "/api/v1/planner/") return json(intentions);
  if (url === "/api/v1/preferences/") return json(preference);
  if (url === "/api/v1/work-in-office/meta/")
    return json({
      company_date: "2026-07-24",
      fiscal_period: { end_date: "2026-12-31" },
    });
  if (url === "/api/v1/planner/projection/")
    return json({
      period_name: "FY26",
      expected_fraction_sum: "6.00",
      approved_days: 1,
      firm_office_days: 2,
      flexible_office_days: 0,
      minimum_covered_days: 3,
      maximum_covered_days: 3,
      gap_after_maximum: "3.00",
      unplanned_eligible_days: 2,
    });
  if (url.startsWith("/api/v1/dashboard/heatmap/?year=2026&month=07"))
    return json(
      ["2026-07-23", "2026-07-28", "2026-07-30", "2026-07-31"].map((date) => ({
        date,
        record_id: null,
        review_state: null,
        intention: null,
        commitment: null,
        ineligible_reason: date === "2026-07-31" ? "Public holiday" : null,
        unavailable_reason: date === "2026-07-31" ? "Public holiday" : null,
        action: null,
      })),
    );
  if (url.startsWith("/api/v1/dashboard/heatmap/")) return json([]);
  return json([]);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

const calls = (method: string) =>
  apiFetch.mock.calls.filter(([, init]) => init?.method === method);
const callsTo = (path: string) =>
  apiFetch.mock.calls.filter(([url]) => url === path).length;
const day = (name: RegExp) => screen.findByRole("button", { name });

describe("PlannerPage", () => {
  beforeEach(() => {
    document.documentElement.lang = "en";
    search.value = "";
    intentions = [intention];
    preference = {
      planner_location: "",
      planner_commitment: "",
      week_start: 1,
    };
    apiFetch.mockImplementation(async (url: string, init?: RequestInit) =>
      respond(url, init),
    );
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("requires an explicit location and commitment without a saved default", async () => {
    render(<PlannerPage />);

    const location = await screen.findByLabelText("Location");
    expect(location).toHaveValue("");
    expect(screen.getByLabelText("Commitment")).toHaveValue("");
    const preview = screen.getByRole("button", { name: "Preview changes" });
    expect(preview).toBeDisabled();
    expect(
      screen.getByText("Choose a location and a commitment to continue."),
    ).toBeVisible();

    fireEvent.change(location, { target: { value: "home" } });
    expect(preview).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Commitment"), {
      target: { value: "flexible" },
    });
    expect(preview).toBeEnabled();
  });

  it("uses saved defaults and starts the week on the preferred day", async () => {
    preference = {
      planner_location: "home",
      planner_commitment: "flexible",
      week_start: 0,
    };
    render(<PlannerPage />);

    await waitFor(() =>
      expect(screen.getByLabelText("Location")).toHaveValue("home"),
    );
    expect(screen.getByLabelText("Commitment")).toHaveValue("flexible");
    const grid = screen.getByRole("grid", { name: "July 2026" });
    expect(
      within(grid)
        .getAllByRole("columnheader")
        .map((heading) => heading.textContent),
    ).toEqual(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
    // 1 July 2026 is a Wednesday, so three blank cells come first.
    expect(within(grid).getAllByRole("row")[1].children[3]).toHaveTextContent(
      "1",
    );
  });

  it("moves through the calendar with the keyboard and keeps one tab stop", async () => {
    render(<PlannerPage />);

    await day(/^Jul 31.*Ineligible: public holiday/);
    const today = await day(/^Jul 24, 2026/);
    expect(today).toHaveAttribute("aria-current", "date");
    today.focus();
    fireEvent.keyDown(today, { key: "ArrowDown" });
    const friday = screen.getByRole("button", { name: /^Jul 31, 2026/ });
    expect(friday).toHaveFocus();
    expect(friday).toHaveAccessibleName(/Ineligible: public holiday/);
    fireEvent.keyDown(friday, { key: "Home" });
    expect(screen.getByRole("button", { name: /^Jul 27/ })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(screen.getByRole("button", { name: /^Aug 2,/ })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "PageUp" });
    expect(screen.getByRole("button", { name: /^Jul 2,/ })).toHaveFocus();
    expect(
      within(screen.getByRole("grid"))
        .getAllByRole("button")
        .filter((button) => button.tabIndex === 0),
    ).toHaveLength(1);
  });

  it("leaves browser shortcuts on a calendar day alone", async () => {
    render(<PlannerPage />);

    const today = await day(/^Jul 24, 2026/);
    today.focus();
    // fireEvent returns false when the page prevented the browser's own action.
    expect(fireEvent.keyDown(today, { altKey: true, key: "ArrowLeft" })).toBe(
      true,
    );
    expect(today).toHaveFocus();
    expect(fireEvent.keyDown(today, { key: "ArrowLeft" })).toBe(false);
  });

  it("ignores a slow retry for a month that is no longer shown", async () => {
    const slowJuly = deferred<Response>();
    let julyRequests = 0;
    apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("month=07")) {
        julyRequests += 1;
        return julyRequests === 1 ? json({}, 503) : slowJuly.promise;
      }
      if (url.endsWith("month=08"))
        return json([
          { date: "2026-08-03", ineligible_reason: "Public holiday" },
        ]);
      return respond(url, init);
    });
    render(<PlannerPage />);

    const alert = await screen.findByRole("alert");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    await day(/^Aug 3.*public holiday/);
    await act(async () => slowJuly.resolve(json([])));

    expect(await day(/^Aug 3.*public holiday/)).toBeVisible();
  });

  it("keeps the newest list and coverage when an older response is slow", async () => {
    const slow: Array<ReturnType<typeof deferred<Response>>> = [];
    let hold = false;
    apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (hold && !init?.method && /planner\/(projection\/)?$/.test(url)) {
        const request = deferred<Response>();
        slow.push(request);
        return request.promise;
      }
      return respond(url, init);
    });
    render(<PlannerPage />);
    await screen.findByText(/covers 3 of/);
    hold = true;

    for (const count of [2, 4]) {
      fireEvent.click(screen.getByRole("button", { name: "Edit" }));
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
      await waitFor(() => expect(slow).toHaveLength(count));
    }
    const coverage = (days: number) =>
      json({ minimum_covered_days: days, maximum_covered_days: days });
    await act(async () => {
      slow[2].resolve(json([{ ...intention, location: "home" }]));
      slow[3].resolve(coverage(9));
    });
    await act(async () => {
      slow[0].resolve(json([intention]));
      slow[1].resolve(coverage(8));
    });

    expect(screen.getByText("Firm Home")).toBeVisible();
    expect(screen.getByText(/covers 9 of/)).toBeVisible();
  });

  it("explains days that cannot be planned", async () => {
    render(<PlannerPage />);

    fireEvent.click(await day(/^Jul 23.*Past days cannot be planned/));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Past days cannot be planned",
    );
    fireEvent.click(await day(/^Jul 31.*Ineligible: public holiday/));
    expect(screen.getByRole("status")).toHaveTextContent("public holiday");
    expect(screen.getByLabelText("Start date")).toHaveValue("2026-07-31");
  });

  it("selects a range on the calendar in bulk mode", async () => {
    render(<PlannerPage />);

    fireEvent.click(await screen.findByRole("radio", { name: "Bulk range" }));
    fireEvent.click(await day(/^Jul 28/));
    fireEvent.click(await day(/^Jul 30/));

    expect(screen.getByLabelText("Start date")).toHaveValue("2026-07-28");
    expect(screen.getByLabelText("End date")).toHaveValue("2026-07-30");
    expect(screen.getAllByRole("gridcell", { selected: true })).toHaveLength(3);
  });

  it("opens the intention for the date in the address and saves a series edit", async () => {
    search.value = "date=2026-07-28";
    render(<PlannerPage />);

    await screen.findByRole("heading", { name: "Edit Jul 28, 2026" });
    fireEvent.change(screen.getByLabelText("Location"), {
      target: { value: "home" },
    });
    fireEvent.change(screen.getByLabelText("Apply changes to"), {
      target: { value: "series" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(
      await screen.findByText("Private intention updated."),
    ).toBeInTheDocument();
    expect(JSON.parse(calls("PATCH")[0][1].body)).toEqual({
      version: 3,
      scope: "series",
      location: "home",
      commitment: "firm",
      note: "Private",
    });
  });

  it("keeps the input and explains recovery after a conflicting edit", async () => {
    search.value = "date=2026-07-28";
    apiFetch.mockImplementation(async (url: string, init?: RequestInit) =>
      init?.method === "PATCH"
        ? json({ detail: "stale" }, 409)
        : respond(url, init),
    );
    render(<PlannerPage />);

    await screen.findByRole("heading", { name: "Edit Jul 28, 2026" });
    fireEvent.change(screen.getByLabelText("Private note"), {
      target: { value: "My new note" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Select its day again to load the latest version.",
    );
    expect(screen.getByLabelText("Private note")).toHaveValue("My new note");
  });

  it("shows an excluded intention read-only with a delete action", async () => {
    intentions = [{ ...intention, excluded_reason: "Approved leave" }];
    search.value = "date=2026-07-28";
    render(<PlannerPage />);

    expect(
      await screen.findByText(/no longer counts: approved leave/),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Location")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Delete this day" }),
    ).toBeEnabled();
  });

  it("lists upcoming intentions only", async () => {
    intentions = [{ ...intention, id: 3, date: "2026-07-23" }, intention];
    render(<PlannerPage />);

    await day(/^Jul 23/);
    expect(await screen.findAllByRole("button", { name: "Edit" })).toHaveLength(
      1,
    );
    expect(await day(/^Jul 23.*firm office intention/)).toBeVisible();
  });

  describe("single delete", () => {
    const path = "/api/v1/planner/4/?version=3";

    async function deletePlan() {
      const view = render(<PlannerPage />);
      const button = await screen.findByRole("button", { name: "Delete" });
      vi.useFakeTimers();
      await act(async () => fireEvent.click(button));
      return view;
    }

    it("reaches the server when the employee leaves inside the undo window", async () => {
      const view = await deletePlan();
      expect(calls("DELETE")).toHaveLength(0);
      expect(getCsrfToken).toHaveBeenCalled();

      view.unmount();

      expect(calls("DELETE")).toEqual([
        [path, { method: "DELETE", keepalive: true }],
      ]);
    });

    it("reaches the server once when the tab closes", async () => {
      const view = await deletePlan();

      fireEvent(window, new Event("pagehide"));
      view.unmount();

      expect(calls("DELETE")).toHaveLength(1);
    });

    it("is never sent after undo", async () => {
      const view = await deletePlan();
      expect(screen.getByRole("button", { name: "Undo" })).toHaveFocus();

      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Undo" })),
      );
      await act(async () => vi.advanceTimersByTimeAsync(6_000));
      expect(screen.getByRole("button", { name: "Delete" })).toBeVisible();
      view.unmount();

      expect(calls("DELETE")).toHaveLength(0);
    });

    const second = { ...intention, id: 5, date: "2026-07-30" };
    const deleteButtons = () =>
      screen.getAllByRole("button", { name: "Delete" });

    it("keeps a second delete undoable while the first is on its way", async () => {
      intentions = [intention, second];
      const first = deferred<Response>();
      apiFetch.mockImplementation(async (url: string, init?: RequestInit) =>
        init?.method === "DELETE" ? first.promise : respond(url, init),
      );
      render(<PlannerPage />);
      await waitFor(() => expect(deleteButtons()).toHaveLength(2));
      vi.useFakeTimers();
      fireEvent.click(deleteButtons()[0]);
      await act(async () => vi.advanceTimersByTimeAsync(5_000));
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();

      fireEvent.click(deleteButtons()[0]);
      intentions = [second];
      await act(async () => first.resolve(json(null, 204)));

      expect(calls("DELETE")).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(calls("DELETE")).toHaveLength(1);
      expect(deleteButtons()).toHaveLength(1);
    });

    it("sends both deletes when a second one starts at once", async () => {
      intentions = [intention, second];
      const view = render(<PlannerPage />);
      await waitFor(() => expect(deleteButtons()).toHaveLength(2));

      fireEvent.click(deleteButtons()[0]);
      fireEvent.click(deleteButtons()[0]);
      view.unmount();

      expect(calls("DELETE").map(([url]) => url)).toEqual([
        path,
        "/api/v1/planner/5/?version=3",
      ]);
    });

    it("reports a failed delete even when another action follows", async () => {
      intentions = [intention, second];
      apiFetch.mockImplementation(async (url: string, init?: RequestInit) =>
        init?.method === "DELETE"
          ? json({ detail: "stale" }, 409)
          : respond(url, init),
      );
      render(<PlannerPage />);
      await waitFor(() => expect(deleteButtons()).toHaveLength(2));

      fireEvent.click(deleteButtons()[0]);
      fireEvent.click(deleteButtons()[0]);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Jul 28, 2026: this intention was not deleted.",
      );

      // Saving an edit sends the second delete first. Its failure must stay visible too.
      fireEvent.click(await day(/^Jul 28/));
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
      expect(
        await screen.findByText("Private intention updated."),
      ).toBeVisible();
      expect(screen.getByRole("alert")).toHaveTextContent(
        /Jul 28, 2026.*Jul 30, 2026/,
      );
      fireEvent.click(
        within(screen.getByRole("alert")).getByRole("button", {
          name: "Close",
        }),
      );
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("is sent after five seconds and refreshes plan coverage", async () => {
      await deletePlan();
      const before = callsTo("/api/v1/planner/projection/");

      await act(async () => vi.advanceTimersByTimeAsync(5_000));

      expect(calls("DELETE")).toHaveLength(1);
      expect(screen.getByText("Intention deleted.")).toBeVisible();
      expect(callsTo("/api/v1/planner/projection/")).toBe(before + 1);
    });
  });
});
