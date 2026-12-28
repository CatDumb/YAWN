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

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("../../lib/api", () => ({
  apiFetch,
  apiUrl: (path: string) => `http://api.test${path}`,
}));
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));

import type { SeatingEditor, SeatMap } from "./api";
import { FloorEditor } from "./floor-editor";
import { HeldSeat } from "./held-seat";
import { SeatPicker } from "./seat-picker";

const free = { is_mine: false, is_taken: false, occupant_name: "" };
const plan = { path: "/plan/?v=2", width: 60, height: 40 };
const baseMap: SeatMap = {
  date: "2026-07-27",
  first_date: "2026-07-24",
  last_date: "2026-08-07",
  is_past: false,
  ineligible_reasons: [],
  floors: [{ id: 1, name: "Floor 1", base_location: "HQ" }],
  floor: { id: 1, name: "Floor 1", base_location: "HQ", plan },
  seats: [
    { id: 11, label: "A1", x: "0.00", y: "20.00", ...free },
    { id: 12, label: "A2", x: "30.00", y: "20.00", ...free },
  ],
  my_booking: null,
};
const takenMap: SeatMap = {
  ...baseMap,
  seats: [
    { ...baseMap.seats[0], is_taken: true, occupant_name: "Ann Person" },
    baseMap.seats[1],
  ],
};
const mineMap: SeatMap = {
  ...baseMap,
  seats: [
    { ...baseMap.seats[0], is_taken: true, is_mine: true },
    baseMap.seats[1],
  ],
  my_booking: {
    id: 5,
    date: "2026-07-27",
    seat_id: 11,
    seat_label: "A1",
    floor_id: 1,
    floor_name: "Floor 1",
  },
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

function requests(method: string) {
  return apiFetch.mock.calls.filter(([, init]) => init?.method === method);
}

// Braces matter: Vitest calls a returned function as cleanup.
beforeEach(() => {
  apiFetch.mockReset();
});
afterEach(cleanup);

describe("SeatPicker", () => {
  it("books from the map and offers the release afterwards", async () => {
    apiFetch.mockResolvedValueOnce(json(baseMap));
    render(<SeatPicker initialDate="2026-07-27" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Seat A1: Free" }),
    );
    apiFetch.mockResolvedValueOnce(json(mineMap));
    fireEvent.click(screen.getByRole("button", { name: "Book seat A1" }));

    expect(
      await screen.findByText("Seat A1 is yours on Jul 27, 2026."),
    ).toBeVisible();
    expect(JSON.parse(requests("POST")[0][1].body)).toEqual({
      seat_id: 11,
      date: "2026-07-27",
    });
    expect(
      screen.getByRole("button", { name: "Seat A1: Your seat" }),
    ).toBeVisible();

    apiFetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    apiFetch.mockResolvedValueOnce(json(baseMap));
    fireEvent.click(screen.getByRole("button", { name: "Release seat A1" }));
    expect(
      await screen.findByText("You have no seat on this date."),
    ).toBeVisible();
    expect(requests("DELETE")[0][0]).toBe("/api/v1/seating/bookings/5/");
  });

  it("shows the refreshed map after a lost race", async () => {
    apiFetch.mockResolvedValueOnce(json(baseMap));
    render(<SeatPicker initialDate="2026-07-27" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Seat A1: Free" }),
    );
    apiFetch.mockResolvedValueOnce(
      json({ detail: "English detail", map: takenMap }, 409),
    );
    fireEvent.click(screen.getByRole("button", { name: "Book seat A1" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Seat A1 on Jul 27, 2026 was just taken",
    );
    expect(
      screen.getByRole("button", { name: "Seat A1: Taken by Ann Person" }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Book seat A1" })).toBeNull();
  });

  it("offers the same actions in the list view", async () => {
    apiFetch.mockResolvedValueOnce(json(mineMap));
    render(<SeatPicker initialDate="2026-07-27" />);
    fireEvent.click(await screen.findByRole("button", { name: "List" }));
    expect(
      screen.getByRole("button", { name: "Release seat A1" }),
    ).toBeVisible();
    apiFetch.mockResolvedValueOnce(json(mineMap));
    fireEvent.click(screen.getByRole("button", { name: "Move to seat A2" }));
    await waitFor(() => expect(requests("POST")).toHaveLength(1));
    expect(JSON.parse(requests("POST")[0][1].body).seat_id).toBe(12);
  });

  it("offers no booking on ineligible or past days", async () => {
    apiFetch.mockResolvedValueOnce(
      json({ ...baseMap, ineligible_reasons: ["weekend"] }),
    );
    const view = render(<SeatPicker initialDate="2026-07-25" />);
    expect(
      await screen.findByText("You cannot book a seat on this date: weekend."),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Seat A1: Free" }));
    expect(screen.queryByRole("button", { name: /^Book/ })).toBeNull();
    view.unmount();

    apiFetch.mockResolvedValueOnce(
      json({ ...mineMap, is_past: true, floors: [], floor: null, seats: [] }),
    );
    render(<SeatPicker initialDate="2026-07-23" />);
    expect(await screen.findByText(/Bookings are read-only/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Release/ })).toBeNull();
  });

  it("recovers from a load failure and from a date outside the window", async () => {
    apiFetch.mockRejectedValueOnce(new TypeError("network"));
    render(<SeatPicker initialDate="2027-01-01" />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Unable to load seats. Try again.",
    );
    apiFetch.mockResolvedValueOnce(json({ detail: "no" }, 400));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByText(/Seats can be booked from today/),
    ).toBeVisible();
    apiFetch.mockResolvedValueOnce(json(baseMap));
    fireEvent.click(screen.getByRole("button", { name: "Go to today" }));
    expect(
      await screen.findByRole("group", { name: "Seat view" }),
    ).toBeVisible();
    expect(apiFetch.mock.lastCall?.[0]).toBe("/api/v1/seating/map/?");
  });

  it("keeps the new date usable when an older booking or release finishes late", async () => {
    let finish: (response: Response) => void = () => undefined;
    const maps: Record<string, SeatMap> = {
      "2026-07-27": baseMap,
      "2026-07-28": { ...baseMap, date: "2026-07-28" },
      "2026-07-29": {
        ...mineMap,
        date: "2026-07-29",
        my_booking: { ...mineMap.my_booking!, date: "2026-07-29" },
      },
    };
    apiFetch.mockImplementation((path: string, init?: RequestInit) =>
      init?.method
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.resolve(json(maps[/date=([\d-]+)/.exec(path)![1]])),
    );
    const go = (value: string) =>
      fireEvent.change(screen.getByLabelText("Date"), { target: { value } });
    render(<SeatPicker initialDate="2026-07-27" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Seat A1: Free" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Book seat A1" }));
    await waitFor(() => expect(requests("POST")).toHaveLength(1));
    go("2026-07-29");
    await screen.findByRole("button", { name: "Release seat A1" });
    await act(async () => finish(json({ ...mineMap, seats: [] })));

    expect(screen.getByText("Seat A1 is yours on Jul 27, 2026.")).toBeVisible();
    expect(screen.queryByText("Loading seats")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Release seat A1" }));
    await waitFor(() => expect(requests("DELETE")).toHaveLength(1));
    go("2026-07-28");
    await screen.findByText("You have no seat on this date.");
    await act(async () => finish(new Response(null, { status: 204 })));
    expect(
      await screen.findByText("Seat A1 on Jul 29, 2026 is released."),
    ).toBeVisible();
    expect(
      await screen.findByRole("button", { name: "Seat A1: Free" }),
    ).toBeVisible();
    expect(screen.getByLabelText("Date")).toHaveValue("2026-07-28");
  });

  it("keeps focus on the floor select while another floor loads", async () => {
    const floors = [
      baseMap.floors[0],
      { id: 2, name: "Floor 2", base_location: "HQ" },
    ];
    apiFetch.mockResolvedValueOnce(json({ ...baseMap, floors }));
    render(<SeatPicker initialDate="2026-07-27" />);
    const select = await screen.findByLabelText("Floor");
    select.focus();
    apiFetch.mockResolvedValueOnce(
      json({ ...baseMap, floors, floor: { ...baseMap.floor, ...floors[1] } }),
    );
    fireEvent.change(select, { target: { value: "2" } });
    expect(screen.getByText("Loading seats")).toBeInTheDocument();
    expect(select).toHaveValue("2");
    await screen.findByRole("group", { name: "Seat map of Floor 2" });
    expect(screen.getByLabelText("Floor")).toHaveFocus();
  });

  it("keeps the seats usable when the plan image fails", async () => {
    apiFetch.mockResolvedValueOnce(json(baseMap));
    render(<SeatPicker initialDate={null} />);
    const image = await screen.findByRole("img", {
      name: "Floor plan of Floor 1",
    });
    expect(image).toHaveAttribute("src", "http://api.test/plan/?v=2");
    fireEvent.error(image);
    expect(screen.getByText(/could not be loaded/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Seat A1: Free" })).toBeVisible();
  });
});

describe("HeldSeat", () => {
  it("shows the held seat with a link, no seat, and a failure", async () => {
    apiFetch.mockResolvedValueOnce(json({ booking: mineMap.my_booking }));
    const view = render(<HeldSeat date="2026-07-27" />);
    expect(
      await screen.findByText(/Seat held for this date: A1, Floor 1\./),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Open seats" })).toHaveAttribute(
      "href",
      "/seats?date=2026-07-27",
    );
    apiFetch.mockResolvedValueOnce(json({ booking: null }));
    view.rerender(<HeldSeat date="2026-07-28" />);
    expect(await screen.findByText(/No seat held for this date/)).toBeVisible();
    apiFetch.mockResolvedValueOnce(json({}, 503));
    view.rerender(<HeldSeat date="2026-07-29" />);
    expect(
      await screen.findByText(/Seat information is unavailable/),
    ).toBeVisible();
  });
});

describe("FloorEditor", () => {
  const editorWith = (upcoming: number): SeatingEditor => ({
    base_locations: [{ id: 3, name: "HQ" }],
    floors: [
      {
        id: 1,
        name: "Floor 1",
        base_location: "HQ",
        base_location_id: 3,
        sort_order: 0,
        is_active: true,
        version: 4,
        upcoming_bookings: upcoming,
        plan: null,
        seats: [
          {
            id: 11,
            label: "A1",
            x: "10.00",
            y: "20.00",
            is_active: true,
            version: 2,
            upcoming_bookings: upcoming,
          },
        ],
      },
    ],
  });

  it("places a seat by click and by typed coordinates", async () => {
    apiFetch.mockImplementation(async () => json(editorWith(0)));
    render(<FloorEditor />);
    const surface = await screen.findByTestId("plan-surface");
    vi.spyOn(surface, "getBoundingClientRect").mockReturnValue({
      left: 100,
      top: 50,
      width: 200,
      height: 100,
    } as DOMRect);
    fireEvent.click(surface, { clientX: 150, clientY: 125 });
    expect(screen.getByLabelText("Left (%)")).toHaveValue(25);
    expect(screen.getByLabelText("Top (%)")).toHaveValue(75);

    fireEvent.change(screen.getByLabelText("Left (%)"), {
      target: { value: "33.5" },
    });
    fireEvent.change(screen.getByLabelText("Seat label"), {
      target: { value: "B7" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add seat" }));
    expect(await screen.findByText("Seat saved.")).toBeVisible();
    expect(requests("POST")[0][0]).toBe("/api/v1/seating/floors/1/seats/");
    expect(JSON.parse(requests("POST")[0][1].body)).toEqual({
      label: "B7",
      x: "33.5",
      y: "75.00",
    });
  });

  it("shows the released bookings before retiring and updates them on conflict", async () => {
    apiFetch.mockResolvedValueOnce(json(editorWith(2)));
    render(<FloorEditor />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Retire seat A1" }),
    );
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveFocus();
    expect(dialog).toHaveTextContent("will be released: 2.");
    expect(requests("PUT")).toHaveLength(0);

    apiFetch.mockResolvedValueOnce(json({ detail: "changed" }, 409));
    apiFetch.mockResolvedValueOnce(json(editorWith(3)));
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Confirm retirement" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("alertdialog")).toHaveTextContent(
        "will be released: 3.",
      ),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("The latest state");

    apiFetch.mockResolvedValueOnce(json({ id: 11, version: 3 }));
    apiFetch.mockResolvedValueOnce(json(editorWith(0)));
    fireEvent.click(screen.getByRole("button", { name: "Confirm retirement" }));
    expect(await screen.findByText("Retired.")).toBeVisible();
    expect(
      requests("PUT").map(([, init]) => JSON.parse(init.body)),
    ).toMatchObject([
      { is_active: false, expected_releases: 2, version: 2 },
      { is_active: false, expected_releases: 3, version: 2 },
    ]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("uploads a plan with the floor version and explains a bad image", async () => {
    apiFetch.mockResolvedValueOnce(json(editorWith(0)));
    render(<FloorEditor />);
    const input = await screen.findByLabelText(/Plan image/);
    apiFetch.mockResolvedValueOnce(json({ detail: "English" }, 400));
    fireEvent.change(input, {
      target: { files: [new File(["x"], "plan.png", { type: "image/png" })] },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Use a valid JPEG, PNG or WebP image of at most 5 MB.",
    );
    expect(requests("PUT")[0][1].body.get("version")).toBe("4");
  });

  /** A colleague's change, as the next load returns it. */
  function changedByColleague() {
    const next = editorWith(0);
    Object.assign(next.floors[0], { name: "Renamed", version: 5 });
    Object.assign(next.floors[0].seats[0], { label: "Z9", version: 3 });
    return next;
  }

  it("never saves old floor values over a colleague's change", async () => {
    let current = editorWith(0);
    apiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method !== "PUT") return json(current);
      const sent = JSON.parse(String(init.body)).version;
      return sent === current.floors[0].version
        ? json({ id: 1, version: sent + 1 })
        : json({ detail: "changed" }, 409);
    });
    render(<FloorEditor />);
    const name = await screen.findByLabelText("Floor name");
    fireEvent.change(name, { target: { value: "Mine" } });
    current = changedByColleague();
    fireEvent.click(screen.getByRole("button", { name: "Save floor" }));

    expect(await screen.findByText(/Latest: Renamed \/ HQ \/ 0/)).toBeVisible();
    expect(name).toHaveValue("Mine");
    fireEvent.click(screen.getByRole("button", { name: "Save floor" }));
    await waitFor(() => expect(requests("PUT")).toHaveLength(2));
    expect(
      requests("PUT").map(([, init]) => JSON.parse(init.body).version),
    ).toEqual([4, 4]);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save floor" })).toBeEnabled(),
    );

    fireEvent.click(screen.getByRole("button", { name: /^Discard my typing/ }));
    expect(name).toHaveValue("Renamed");
    fireEvent.change(name, { target: { value: "Final" } });
    fireEvent.click(screen.getByRole("button", { name: "Save floor" }));
    expect(await screen.findByText("Floor saved.")).toBeVisible();
    expect(JSON.parse(requests("PUT")[2][1].body)).toMatchObject({
      name: "Final",
      version: 5,
    });
  });

  it("an untouched floor form follows a reload caused by another change", async () => {
    apiFetch.mockResolvedValueOnce(json(editorWith(0)));
    render(<FloorEditor />);
    fireEvent.change(await screen.findByLabelText("Seat label"), {
      target: { value: "B" },
    });
    apiFetch.mockResolvedValueOnce(json({ id: 12, version: 1 }, 201));
    apiFetch.mockResolvedValueOnce(json(changedByColleague()));
    fireEvent.submit(screen.getByLabelText("Seat label"));
    expect(await screen.findByDisplayValue("Renamed")).toBeVisible();
  });

  it("never saves old seat values over a colleague's change", async () => {
    apiFetch.mockResolvedValueOnce(json(editorWith(0)));
    render(<FloorEditor />);
    fireEvent.click(
      (await screen.findAllByRole("button", { name: "Edit seat A1" }))[0],
    );
    fireEvent.change(screen.getByLabelText("Left (%)"), {
      target: { value: "44" },
    });
    for (const count of [1, 2]) {
      apiFetch.mockResolvedValueOnce(json({ detail: "changed" }, 409));
      apiFetch.mockResolvedValueOnce(json(changedByColleague()));
      fireEvent.click(screen.getByRole("button", { name: "Save seat" }));
      await waitFor(() => expect(requests("PUT")).toHaveLength(count));
      expect(
        await screen.findByText(/Latest: Z9 \/ 10\.00 \/ 20\.00/),
      ).toBeVisible();
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Save seat" })).toBeEnabled(),
      );
    }
    expect(
      requests("PUT").map(([, init]) => JSON.parse(init.body).version),
    ).toEqual([2, 2]);
    expect(screen.getByLabelText("Left (%)")).toHaveValue(44);
    fireEvent.click(screen.getByRole("button", { name: /^Discard my typing/ }));
    expect(screen.getByLabelText("Seat label")).toHaveValue("Z9");
    expect(screen.getByLabelText("Left (%)")).toHaveValue(10);
  });

  it("takes focus once per confirmation and lets the order field be empty", async () => {
    const editor = editorWith(0);
    editor.floors[0].seats.push({
      ...editor.floors[0].seats[0],
      id: 12,
      label: "A2",
    });
    apiFetch.mockResolvedValueOnce(json(editor));
    render(<FloorEditor />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Retire seat A1" }),
    );
    const label = screen.getByLabelText("Seat label");
    label.focus();
    fireEvent.change(label, { target: { value: "B" } });
    expect(label).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Retire seat A2" }));
    expect(screen.getByRole("alertdialog")).toHaveFocus();

    const order = screen.getByLabelText("Order");
    fireEvent.change(order, { target: { value: "" } });
    expect(order).toHaveValue(null);
  });

  it("offers a retry when loading fails", async () => {
    apiFetch.mockResolvedValueOnce(json({}, 503));
    render(<FloorEditor />);
    apiFetch.mockResolvedValueOnce(json(editorWith(0)));
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByDisplayValue("Floor 1")).toBeVisible();
  });
});
