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
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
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
