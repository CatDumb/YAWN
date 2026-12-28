import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../lib/errors";

const api = vi.hoisted(() => ({
  getWorkInOffice: vi.fn(),
  getWorkInOfficeMetadata: vi.fn(),
  listWorkInOffice: vi.fn(),
  saveWorkInOffice: vi.fn(),
  undoSelfApproval: vi.fn(),
  WIO_EDITABLE_FIELDS: ["work_date", "location_choice", "note"],
}));
const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("./api", () => api);

import { RecordForm } from "./record-form";

const record = {
  id: 8,
  work_date: "2026-07-23",
  location_choice: "not_in_office" as const,
  review_state: "draft" as const,
  note: "",
  approver_note: "",
  version: 3,
  created_at: "",
  updated_at: "",
};

describe("RecordForm dates and conflicts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    api.getWorkInOfficeMetadata.mockResolvedValue({
      company_date: "2026-07-23",
      timezone: "Asia/Ho_Chi_Minh",
    });
  });
  afterEach(cleanup);

  it("keeps the date editable after it is cleared", async () => {
    render(<RecordForm />);
    const date = screen.getByLabelText("Work date");
    expect(date).toBeDisabled();
    await waitFor(() => expect(date).toHaveValue("2026-07-23"));

    fireEvent.change(date, { target: { value: "" } });

    expect(date).toBeEnabled();
  });

  it("does not save before the company date is known", async () => {
    let answer!: (metadata: object) => void;
    api.getWorkInOfficeMetadata.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    render(<RecordForm />);
    fireEvent.change(screen.getByLabelText("Did you work in the office?"), {
      target: { value: "not_in_office" },
    });
    const buttons = ["Save draft", "Submit record"].map((name) =>
      screen.getByRole("button", { name }),
    );
    for (const button of buttons) expect(button).toBeDisabled();

    answer({ company_date: "2026-07-23", timezone: "Asia/Ho_Chi_Minh" });
    await waitFor(() => expect(buttons[0]).toBeEnabled());
    expect(buttons[1]).toBeEnabled();
  });

  it("lets the user enter a date when the company date cannot load", async () => {
    api.getWorkInOfficeMetadata.mockRejectedValue(new Error("offline"));
    render(<RecordForm />);

    await screen.findByRole("alert");
    expect(screen.getByLabelText("Work date")).toBeEnabled();
  });

  it("fixes the date of an existing record", async () => {
    render(<RecordForm record={record} />);

    await screen.findByText(/Asia\/Ho_Chi_Minh/);
    expect(screen.getByLabelText("Work date")).toBeDisabled();
  });

  async function conflictThenReload(latest: object, props = {}) {
    api.saveWorkInOffice.mockRejectedValueOnce(
      new ApiError("A record already exists for this date.", 409),
    );
    api.listWorkInOffice.mockResolvedValue([latest]);
    api.getWorkInOffice.mockResolvedValue(latest);
    render(<RecordForm initialDate="2026-07-23" {...props} />);
    fireEvent.change(screen.getByLabelText("Did you work in the office?"), {
      target: { value: "in_office" },
    });
    fireEvent.change(screen.getByLabelText(/^Note/), {
      target: { value: "Client visit" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit record" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Reload latest state" }),
    );
  }

  it("keeps the input in memory and updates the existing record after a duplicate", async () => {
    await conflictThenReload({ ...record, note: "Saved elsewhere" });

    expect(
      await screen.findByText("Saved note: Saved elsewhere"),
    ).toBeVisible();
    expect(screen.getByLabelText(/^Note/)).toHaveValue("Client visit");
    expect(window.sessionStorage).toHaveLength(0);
    expect(JSON.stringify(window.localStorage)).not.toContain("Client visit");
    api.saveWorkInOffice.mockResolvedValueOnce({ id: 8 });
    fireEvent.click(screen.getByRole("button", { name: "Submit record" }));
    await waitFor(() =>
      expect(api.saveWorkInOffice).toHaveBeenLastCalledWith(
        expect.objectContaining({ note: "Client visit", version: 3 }),
        "8",
        expect.any(String),
      ),
    );
  });

  it("shows the unapplied text when the existing record is locked", async () => {
    await conflictThenReload({
      ...record,
      location_choice: "in_office",
      review_state: "pending",
      note: "Server note",
    });

    const unapplied = await screen.findByLabelText(
      "Your input that was not applied",
    );
    expect(unapplied).toHaveValue("In office\nClient visit");
    expect(unapplied).toHaveAttribute("readonly");
    expect(screen.getByLabelText(/^Note/)).toHaveValue("Server note");
    expect(screen.getByLabelText(/^Note/)).toBeDisabled();
    expect(window.sessionStorage).toHaveLength(0);
  });

  it("reloads a stale record in place and tells its page", async () => {
    const onReloaded = vi.fn();
    const latest = { ...record, version: 4 };
    await conflictThenReload(latest, { onReloaded, record });

    await waitFor(() => expect(onReloaded).toHaveBeenCalledWith(latest));
    expect(api.getWorkInOffice).toHaveBeenCalledWith("8", expect.any(String));
    expect(screen.getByLabelText(/^Note/)).toHaveValue("Client visit");
  });
});
