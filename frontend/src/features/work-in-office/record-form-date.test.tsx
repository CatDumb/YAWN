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

  it("carries the input to the existing record after a duplicate conflict", async () => {
    api.saveWorkInOffice.mockRejectedValue(
      new ApiError("A record already exists for this date.", 409),
    );
    api.listWorkInOffice.mockResolvedValue([record]);
    const view = render(<RecordForm initialDate="2026-07-23" />);
    fireEvent.change(screen.getByLabelText("Did you work in the office?"), {
      target: { value: "in_office" },
    });
    fireEvent.change(screen.getByLabelText(/Note/), {
      target: { value: "Client visit" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit record" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Reload latest state" }),
    );

    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith("/work-in-office/8"),
    );
    expect(api.listWorkInOffice).toHaveBeenCalledWith(
      "?work_date=2026-07-23",
      expect.any(String),
    );
    view.unmount();
    render(<RecordForm record={record} />);
    expect(screen.getByLabelText(/Note/)).toHaveValue("Client visit");
  });

  it("never shows a carried draft on a locked record", async () => {
    window.sessionStorage.setItem(
      "wio-conflict-draft:8",
      JSON.stringify({ choice: "in_office", note: "Mine" }),
    );
    render(
      <RecordForm
        record={{
          ...record,
          location_choice: "in_office",
          review_state: "approved",
          note: "Approved note",
        }}
      />,
    );

    expect(screen.getByLabelText(/Note/)).toHaveValue("Approved note");
  });
});
