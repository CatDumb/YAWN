import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiFetch, replace, saveWorkInOffice } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  replace: vi.fn(),
  saveWorkInOffice: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, refresh: vi.fn() }),
}));
vi.mock("../../lib/api", () => ({ apiFetch }));
vi.mock("../seating/held-seat", () => ({ HeldSeat: () => null }));
vi.mock("../work-in-office/api", () => ({
  getWorkInOfficeMetadata: vi.fn(async () => ({
    company_date: "2026-07-23",
    timezone: "Asia/Ho_Chi_Minh",
  })),
  saveWorkInOffice,
  undoSelfApproval: vi.fn(),
  WIO_EDITABLE_FIELDS: ["work_date", "location_choice", "note"],
}));

import EndorsementsPage from "../../app/(authenticated)/endorsements/page";
import { RecordForm } from "../work-in-office/record-form";
import { EndorsementPanel } from "./endorsement-panel";
import { EndorsementSummary } from "./endorsement-summary";

const cora = { id: 7, name: "Cora", location: "Hanoi", email_ending: "en2" };
const coraLabel = 'Cora · Hanoi · email name ends in "en2"';
const at = "2026-07-23T01:00:00Z";
const asked = {
  id: 1,
  colleague_id: 7,
  colleague_name: "Cora",
  state: "requested",
  history: [{ state: "requested", at }],
  can_remove: true,
};
const request = {
  id: 3,
  owner_name: "Olive Owner",
  work_date: "2026-07-23",
  location_choice: "in_office",
  state: "requested",
  can_answer: true,
};

type Reply = { status?: number; body?: unknown };
let replies: Record<string, Reply | Reply[]>;

/** Answer by "METHOD path-without-query". A list is used up one call at a time. */
function reply(path: string, init?: RequestInit) {
  const key = `${init?.method ?? "GET"} ${path.split("?")[0]}`;
  const entry = replies[key];
  if (!entry) throw new Error(`Unexpected request: ${key}`);
  const next = Array.isArray(entry)
    ? entry.length > 1
      ? entry.shift()!
      : entry[0]
    : entry;
  const status = next.status ?? 200;
  return Promise.resolve(
    new Response(status === 204 ? null : JSON.stringify(next.body), { status }),
  );
}

function calls(method: string) {
  return apiFetch.mock.calls.filter(
    ([, init]) => (init?.method ?? "GET") === method,
  );
}

const SEARCH = "GET /api/v1/endorsements/colleagues/";
const RECORD = "/api/v1/work-in-office/4/endorsements/";

async function pickCora() {
  fireEvent.change(screen.getByLabelText("Search colleagues by name"), {
    target: { value: "co" },
  });
  fireEvent.click(await screen.findByRole("button", { name: coraLabel }));
}

beforeEach(() => {
  replies = { [SEARCH]: { body: [cora] } };
  apiFetch.mockReset().mockImplementation(reply);
  replace.mockReset();
  saveWorkInOffice.mockReset();
});
afterEach(cleanup);

describe("new record form", () => {
  async function submitWithCora() {
    render(<RecordForm />);
    expect(screen.queryByText(/Colleagues who saw you/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Did you work in the office?"), {
      target: { value: "in_office" },
    });
    await pickCora();
    expect(
      screen.getByRole("button", { name: `Remove ${coraLabel}` }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Submit record" }));
    await waitFor(() => expect(replace).toHaveBeenCalled());
  }

  it("tags the picked colleagues after the record is saved", async () => {
    saveWorkInOffice.mockResolvedValue({ id: 4, location_choice: "in_office" });
    replies[`POST ${RECORD}`] = { body: { can_tag: true, results: [asked] } };
    await submitWithCora();
    expect(JSON.parse(calls("POST")[0][1].body)).toEqual({
      colleague_ids: [7],
    });
    expect(replace).toHaveBeenCalledWith("/work-in-office?saved=4");
  });

  it("names the untagged people once, on the saved record", async () => {
    saveWorkInOffice.mockResolvedValue({ id: 4, location_choice: "in_office" });
    replies[`POST ${RECORD}`] = [
      { status: 503, body: {} },
      { body: { can_tag: true, results: [asked] } },
    ];
    await submitWithCora();
    // No flag and no name in the address: a reload must not bring the alert back.
    expect(replace).toHaveBeenCalledWith("/work-in-office/4");

    cleanup();
    replies[`GET ${RECORD}`] = { body: { can_tag: true, results: [] } };
    render(<EndorsementPanel recordId={5} />);
    expect(screen.queryByRole("alert")).toBeNull();
    cleanup();
    render(<EndorsementPanel recordId={4} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "these colleagues were not tagged: Cora.",
    );

    await screen.findByText("No colleagues tagged yet.");
    await pickCora();
    await waitFor(() => expect(calls("POST")).toHaveLength(2));
    cleanup();
    render(<EndorsementPanel recordId={4} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps keyboard focus in the field after the fifth pick", async () => {
    replies[SEARCH] = {
      body: [1, 2, 3, 4, 5].map((id) => ({
        id,
        name: `Person ${id}`,
        location: null,
        email_ending: null,
      })),
    };
    render(<RecordForm />);
    fireEvent.change(screen.getByLabelText("Did you work in the office?"), {
      target: { value: "in_office" },
    });
    for (const id of [1, 2, 3, 4, 5]) {
      fireEvent.change(screen.getByLabelText("Search colleagues by name"), {
        target: { value: "person" },
      });
      fireEvent.click(
        await screen.findByRole("button", { name: `Person ${id}` }),
      );
      if (id < 5)
        expect(
          screen.getByLabelText("Search colleagues by name"),
        ).toHaveFocus();
    }
    expect(screen.queryByLabelText("Search colleagues by name")).toBeNull();
    expect(
      screen.getByRole("group", { name: /Colleagues who saw you/ }),
    ).toHaveFocus();
  });

  it("does not search for one letter or submit the form on Enter", async () => {
    render(<RecordForm />);
    fireEvent.change(screen.getByLabelText("Did you work in the office?"), {
      target: { value: "in_office" },
    });
    const input = screen.getByLabelText("Search colleagues by name");
    fireEvent.change(input, { target: { value: "c o" } });
    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe("EndorsementPanel", () => {
  it("tags a colleague and hides people who are already tagged", async () => {
    replies[`GET ${RECORD}`] = [
      { body: { can_tag: true, results: [] } },
      { body: { can_tag: true, results: [asked] } },
    ];
    replies[`POST ${RECORD}`] = { body: { can_tag: true, results: [asked] } };
    render(<EndorsementPanel recordId={4} />);
    expect(await screen.findByText("No colleagues tagged yet.")).toBeVisible();
    await pickCora();
    expect(
      await screen.findByRole("button", { name: "Remove Cora" }),
    ).toBeVisible();

    fireEvent.change(screen.getByLabelText("Search colleagues by name"), {
      target: { value: "cor" },
    });
    expect(await screen.findByText("No matching colleague.")).toBeVisible();
  });

  it("saves a second pick made while the first is still being saved", async () => {
    const mona = { id: 8, name: "Mona", location: null, email_ending: null };
    const monaAsked = {
      ...asked,
      id: 2,
      colleague_id: 8,
      colleague_name: "Mona",
    };
    replies[SEARCH] = { body: [cora, mona] };
    replies[`GET ${RECORD}`] = [
      { body: { can_tag: true, results: [] } },
      { body: { can_tag: true, results: [] } },
      { body: { can_tag: false, results: [monaAsked] } },
    ];
    let finishFirst!: (response: Response) => void;
    apiFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (init?.method !== "POST") return reply(path, init);
      if (calls("POST").length > 1)
        return Promise.resolve(new Response("{}", { status: 200 }));
      return new Promise((resolve) => (finishFirst = resolve));
    });
    render(<EndorsementPanel recordId={4} />);
    await screen.findByText("No colleagues tagged yet.");
    await pickCora();
    const box = screen.getByLabelText("Search colleagues by name");
    fireEvent.change(box, { target: { value: "mo" } });
    fireEvent.click(await screen.findByRole("button", { name: "Mona" }));
    expect(box).toHaveFocus();
    expect(calls("POST")).toHaveLength(1);

    finishFirst(new Response("{}", { status: 503 }));
    expect(
      await screen.findByRole("button", { name: "Remove Mona" }),
    ).toBeVisible();
    expect(
      calls("POST").map(([, init]) => JSON.parse(init.body).colleague_ids),
    ).toEqual([[7], [8]]);
    // The first failure stays visible although the second pick succeeded.
    expect(screen.getByRole("alert")).toHaveTextContent("Unable to tag Cora.");
    // The box is gone, so its focus moved to the panel.
    expect(
      screen.getByRole("region", { name: "Colleague endorsements" }),
    ).toHaveFocus();
  });

  it("explains when the colleague answered before the removal", async () => {
    replies[`GET ${RECORD}`] = [
      { body: { can_tag: false, results: [asked] } },
      {
        body: {
          can_tag: false,
          results: [
            {
              ...asked,
              state: "endorsed",
              can_remove: false,
              history: [...asked.history, { state: "endorsed", at }],
            },
          ],
        },
      },
    ];
    replies[`DELETE ${RECORD}1/`] = { status: 409, body: { detail: "x" } };
    render(<EndorsementPanel recordId={4} />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove Cora" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This colleague has already answered",
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Remove Cora" })).toBeNull(),
    );
    expect(screen.queryByLabelText("Search colleagues by name")).toBeNull();
  });

  it("retries a failed load", async () => {
    replies[`GET ${RECORD}`] = [
      { status: 503, body: {} },
      { body: { can_tag: false, results: [] } },
    ];
    render(<EndorsementPanel recordId={4} />);
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No colleagues tagged yet.")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("EndorsementSummary", () => {
  it("loads names, states and history only when the manager opens it", async () => {
    replies["GET /api/v1/endorsements/claims/9/"] = {
      body: [
        {
          id: 1,
          colleague_name: "Cora",
          state: "withdrawn",
          history: ["requested", "endorsed", "withdrawn"].map((state) => ({
            state,
            at,
          })),
        },
        {
          id: 2,
          colleague_name: "",
          state: "withdrawn",
          history: ["requested", "withdrawn"].map((state) => ({ state, at })),
        },
      ],
    };
    render(<EndorsementSummary claimId={9} />);
    expect(apiFetch).not.toHaveBeenCalled();
    const toggle = screen.getByRole("button", { name: "View endorsements" });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByText("Endorsement withdrawn")).toBeVisible();
    // Someone who never endorsed is not shown as having taken it back.
    expect(screen.getByText("Colleague without a name")).toBeVisible();
    expect(screen.getByText("Declined")).toBeVisible();
    expect(screen.getByText(/do not approve the claim/)).toBeVisible();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("shows a failure", async () => {
    replies["GET /api/v1/endorsements/claims/9/"] = { status: 503, body: {} };
    render(<EndorsementSummary claimId={9} />);
    fireEvent.click(screen.getByRole("button"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Unable to load endorsements. Try again.",
    );
  });
});

describe("EndorsementsPage", () => {
  const LIST = "GET /api/v1/endorsements/";

  it("endorses, withdraws and tells the navigation", async () => {
    replies[LIST] = { body: { results: [request], next_page: null } };
    replies["POST /api/v1/endorsements/3/endorse/"] = { status: 204 };
    replies["POST /api/v1/endorsements/3/withdraw/"] = { status: 204 };
    const changed = vi.fn();
    window.addEventListener("yawn:endorsements", changed);
    render(<EndorsementsPage />);

    const card = (await screen.findByText("Olive Owner")).closest("li")!;
    expect(card).toHaveTextContent("Thursday, July 23, 2026 · In office");
    fireEvent.click(within(card).getByRole("button", { name: /^Endorse / }));
    expect(card).toHaveFocus();
    expect(await screen.findByText("You endorsed this day")).toBeVisible();
    fireEvent.click(
      await within(card).findByRole("button", {
        name: "Withdraw endorsement for Olive Owner, Thursday, July 23, 2026",
      }),
    );
    expect(
      await screen.findByText("You do not endorse this day"),
    ).toBeVisible();
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
    window.removeEventListener("yawn:endorsements", changed);
  });

  it("reloads the list when an answer is refused", async () => {
    replies[LIST] = [
      { body: { results: [request], next_page: null } },
      {
        body: { results: [{ ...request, can_answer: false }], next_page: null },
      },
    ];
    replies["POST /api/v1/endorsements/3/withdraw/"] = {
      status: 400,
      body: { detail: "English only" },
    };
    render(<EndorsementsPage />);
    fireEvent.click(await screen.findByRole("button", { name: /^Decline / }));
    expect(await screen.findByText(/fiscal period is closed/)).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Unable to save your answer.",
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("misses no request when answers reorder the list", async () => {
    // Two per page, unanswered first, like the API.
    const rows = [1, 2, 3, 4].map((id) => ({
      ...request,
      id,
      owner_name: `Owner ${id}`,
    }));
    apiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        rows.find((row) => path.includes(`/${row.id}/`))!.state = "endorsed";
        return new Response(null, { status: 204 });
      }
      const page = Number(path.split("page=")[1]);
      const sorted = [
        ...rows.filter((row) => row.state === "requested"),
        ...rows.filter((row) => row.state !== "requested"),
      ];
      return new Response(
        JSON.stringify({
          results: sorted.slice(page * 2 - 2, page * 2),
          next_page: page * 2 < rows.length ? page + 1 : null,
        }),
      );
    });
    render(<EndorsementsPage />);
    for (const id of [1, 2]) {
      const button = await screen.findByRole("button", {
        name: new RegExp(`^Endorse Owner ${id},`),
      });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      await waitFor(() =>
        expect(screen.getAllByText("You endorsed this day")).toHaveLength(id),
      );
    }
    const more = screen.getByRole("button", { name: "Show more requests" });
    await waitFor(() => expect(more).toBeEnabled());
    fireEvent.click(more);
    expect(await screen.findByText("Owner 4")).toBeVisible();
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual(["Owner 1", "Owner 2", "Owner 3", "Owner 4"]);
    await waitFor(() => expect(more).not.toBeInTheDocument());
  });

  it("loads more requests and shows an empty list", async () => {
    replies[LIST] = [
      { body: { results: [request], next_page: 2 } },
      { body: { results: [request], next_page: 2 } },
      {
        body: {
          results: [request, { ...request, id: 4, owner_name: "" }],
          next_page: null,
        },
      },
    ];
    render(<EndorsementsPage />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Show more requests" }),
    );
    expect(await screen.findByText("Colleague without a name")).toBeVisible();
    expect(screen.getAllByText("Olive Owner")).toHaveLength(1);

    cleanup();
    replies[LIST] = { body: { results: [], next_page: null } };
    render(<EndorsementsPage />);
    expect(
      await screen.findByText("No one has asked for your endorsement."),
    ).toBeVisible();
  });
});
