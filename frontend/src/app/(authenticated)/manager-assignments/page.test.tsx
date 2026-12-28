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

const { apiFetch, search } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  search: { value: "" },
}));
vi.mock("@/lib/api", () => ({ apiFetch }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(search.value),
}));

import ManagerAssignmentsPage from "./page";

const base = "/api/v1/manager-assignments/";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const assignment = {
  id: 5,
  manager_membership_id: 20,
  manager_name: "Max Manager",
  manager_available: false,
  effective_from: "2026-07-01",
  effective_to: null,
};
const list = {
  company_date: "2026-07-31",
  without_manager_count: 2,
  next_page: null,
  results: [
    {
      employee_membership_id: 21,
      name: "Olga Other",
      email: "olga@example.com",
      has_manager: false,
      current: null,
      upcoming: [],
    },
    {
      employee_membership_id: 11,
      name: "Ada Lovelace",
      email: "ada@example.com",
      has_manager: false,
      current: assignment,
      upcoming: [
        {
          ...assignment,
          id: 6,
          manager_name: "Olga Other",
          manager_available: true,
          effective_from: "2026-08-10",
        },
      ],
    },
  ],
};
let change: () => Response | Promise<Response>;

function card(name: string) {
  return within(screen.getByRole("heading", { name }).closest("article")!);
}
const changes = () =>
  apiFetch.mock.calls
    .filter(([, init]) => init)
    .map(([url, init]) => [
      init.method,
      url,
      init.body && JSON.parse(init.body),
    ]);

describe("Manager assignments page", () => {
  beforeEach(() => {
    search.value = "";
    change = () => json({}, 201);
    apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init) return change();
      if (url === `${base}?page=1`) return json(list);
      return json([
        { id: 20, name: "Max Manager", email: "max@example.com" },
        { id: 21, name: "Olga Other", email: "olga@example.com" },
      ]);
    });
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("highlights people without a manager and explains pending claims", async () => {
    render(<ManagerAssignmentsPage />);

    expect(
      await screen.findByText("Employees without a manager today: 2"),
    ).toBeVisible();
    expect(card("Olga Other").getByText("No manager")).toBeVisible();
    expect(
      card("Ada Lovelace").getByText(/can no longer approve claims/),
    ).toBeVisible();
    expect(screen.getByText(/does not move claims/)).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Reassign pending claims" }),
    ).toHaveAttribute("href", "/approvals");
  });

  it("assigns a first manager from today, never the person themselves", async () => {
    render(<ManagerAssignmentsPage />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Assign manager: Olga Other" }),
    );
    const olga = card("Olga Other");
    expect(olga.getByLabelText("Start date")).toHaveValue("2026-07-31");
    expect(olga.queryByRole("option", { name: /Olga/ })).toBeNull();
    fireEvent.change(olga.getByLabelText("New manager"), {
      target: { value: "20" },
    });
    fireEvent.click(olga.getByRole("button", { name: "Save" }));

    expect(
      await screen.findByText("Saved the change for Olga Other."),
    ).toBeVisible();
    await waitFor(() =>
      expect(
        screen.getByText("Saved the change for Olga Other.").parentElement,
      ).toHaveFocus(),
    );
    expect(changes()).toEqual([
      [
        "POST",
        base,
        {
          employee_membership_id: 21,
          manager_membership_id: 20,
          effective_from: "2026-07-31",
          replaces: null,
        },
      ],
    ]);
  });

  it("names the assignment in effect on the chosen date and keeps input on conflict", async () => {
    change = () => json({ detail: "Assignment changed." }, 409);
    render(<ManagerAssignmentsPage />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Change manager: Ada Lovelace",
      }),
    );
    const ada = card("Ada Lovelace");
    expect(ada.getByLabelText("Start date")).toHaveAttribute(
      "min",
      "2026-08-01",
    );
    fireEvent.change(ada.getByLabelText("New manager"), {
      target: { value: "20" },
    });
    fireEvent.click(ada.getByRole("button", { name: "Save" }));

    expect(await ada.findByRole("alert")).toHaveTextContent("changed");
    expect(ada.getByLabelText("New manager")).toHaveValue("20");
    expect(changes()[0][2].replaces).toBe(5);
    await waitFor(() =>
      expect(
        apiFetch.mock.calls.filter(([url]) => url === `${base}?page=1`),
      ).toHaveLength(2),
    );
  });

  it("ends the current assignment and cancels the upcoming one", async () => {
    render(<ManagerAssignmentsPage />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "End assignment: Ada Lovelace",
      }),
    );
    const ada = card("Ada Lovelace");
    fireEvent.click(ada.getByRole("button", { name: "Save" }));
    fireEvent.click(
      await ada.findByRole("button", { name: /^Cancel upcoming assignment/ }),
    );
    fireEvent.click(ada.getByRole("button", { name: "Confirm cancellation" }));

    await waitFor(() =>
      expect(changes()).toEqual([
        [
          "POST",
          `${base}5/end/`,
          { effective_to: "2026-07-31", previous_effective_to: null },
        ],
        ["DELETE", `${base}6/`, undefined],
      ]),
    );
  });

  it("returns focus to the employee when a form is closed", async () => {
    render(<ManagerAssignmentsPage />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Assign manager: Olga Other" }),
    );
    fireEvent.click(card("Olga Other").getByRole("button", { name: "Cancel" }));

    expect(screen.getByRole("heading", { name: "Olga Other" })).toHaveFocus();
  });

  it("names the days that a later start leaves without a manager", async () => {
    const ending = {
      ...list.results[1],
      current: { ...assignment, effective_to: "2026-08-05" },
      upcoming: [],
    };
    apiFetch.mockImplementation(async (url: string) =>
      json(
        url === `${base}?page=1`
          ? { ...list, results: [list.results[0], ending] }
          : [],
      ),
    );
    render(<ManagerAssignmentsPage />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Change manager: Ada Lovelace",
      }),
    );
    const ada = card("Ada Lovelace");
    const start = (value: string) =>
      fireEvent.change(ada.getByLabelText("Start date"), { target: { value } });
    expect(ada.getByText(/is replaced from the start date/)).toBeVisible();
    start("2026-08-06");
    expect(ada.queryByRole("status")).toBeNull();
    start("2026-08-10");
    expect(ada.getByRole("status")).toHaveTextContent(
      "From Aug 6, 2026 to Aug 9, 2026 this employee has no manager.",
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Assign manager: Olga Other" }),
    );
    const olga = card("Olga Other");
    expect(olga.queryByRole("status")).toBeNull();
    fireEvent.change(olga.getByLabelText("Start date"), {
      target: { value: "2026-08-01" },
    });
    expect(olga.getByRole("status")).toHaveTextContent(
      "From Jul 31, 2026 to Jul 31, 2026",
    );
  });

  it("ignores a slow refresh of a page that is no longer open", async () => {
    let finishSave!: (response: Response) => void;
    let finishRefresh!: (response: Response) => void;
    let firstPageLoads = 0;
    apiFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (init)
        return new Promise((resolve) => {
          finishSave = resolve;
        });
      if (url === `${base}?page=2`)
        return Promise.resolve(
          json({
            ...list,
            results: [{ ...list.results[0], name: "Page Two" }],
          }),
        );
      if (url !== `${base}?page=1`) return Promise.resolve(json([]));
      firstPageLoads += 1;
      if (firstPageLoads === 1) return Promise.resolve(json(list));
      return new Promise((resolve) => {
        finishRefresh = resolve;
      });
    });
    const view = render(<ManagerAssignmentsPage />);
    const endAda = async () => {
      fireEvent.click(
        await screen.findByRole("button", {
          name: "End assignment: Ada Lovelace",
        }),
      );
      fireEvent.click(
        card("Ada Lovelace").getByRole("button", { name: "Save" }),
      );
    };
    await endAda();
    await act(async () => finishSave(json({})));
    await waitFor(() => expect(firstPageLoads).toBe(2));
    await endAda();

    search.value = "page=2";
    view.rerender(<ManagerAssignmentsPage />);
    expect(
      await screen.findByRole("heading", { name: "Page Two" }),
    ).toBeVisible();
    await act(async () => {
      finishRefresh(json(list));
      finishSave(json({}));
    });

    expect(
      await screen.findByRole("heading", { name: "Page Two" }),
    ).toBeVisible();
    expect(firstPageLoads).toBe(2);
  });

  it("offers a retry when the list cannot load", async () => {
    apiFetch.mockResolvedValueOnce(json({}, 503));
    render(<ManagerAssignmentsPage />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Unable to load manager assignments. Try again.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByRole("heading", { name: "Ada Lovelace" }),
    ).toBeVisible();
  });
});
