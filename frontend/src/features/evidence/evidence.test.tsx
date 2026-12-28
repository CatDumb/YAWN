import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("../../lib/api", () => ({ apiFetch }));

import { EvidenceEditor } from "./evidence-editor";
import { EvidenceViewer } from "./evidence-viewer";

const item = (id: number) => ({
  id,
  created_at: "2026-07-23T00:00:00Z",
  purge_after: null,
});
let page = { results: [item(1)], can_edit: true, held: false };
let uploadResponse: () => Response;

const createObjectURL = vi.fn(
  () => `blob:${createObjectURL.mock.calls.length}`,
);
const revokeObjectURL = vi.fn();
const getUserMedia = vi.fn();

function stream() {
  const track = Object.assign(new EventTarget(), { stop: vi.fn() });
  return {
    track,
    media: { getTracks: () => [track], getVideoTracks: () => [track] },
  };
}

function calls(method?: string) {
  return apiFetch.mock.calls.filter(([, init]) => init?.method === method);
}

function editor(recordId: number | undefined = 5) {
  const props = {
    onBusyChange: vi.fn(),
    onPhotoPendingChange: vi.fn(),
    onSaveDraft: vi.fn(),
    saving: false,
  };
  const view = render(<EvidenceEditor recordId={recordId} {...props} />);
  return { ...view, ...props };
}

const chooseFile = (file: File) =>
  fireEvent.change(screen.getByLabelText(/Add a photo from a file/), {
    target: { files: [file] },
  });

beforeEach(() => {
  page = { results: [item(1)], can_edit: true, held: false };
  uploadResponse = () =>
    Response.json(
      { ...page, results: [...page.results, item(2)] },
      { status: 201 },
    );
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") return uploadResponse();
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    if (url.endsWith("/image/")) return new Response("jpeg");
    return Response.json(page);
  });
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  getUserMedia.mockReset();
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL, revokeObjectURL }),
  );
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) =>
    done(new Blob(["photo"], { type: "image/jpeg" })),
  );
});
afterEach(cleanup);

describe("EvidenceViewer", () => {
  it("loads nothing before the click and releases every image", async () => {
    page.results = [item(1), item(2)];
    const { unmount } = render(<EvidenceViewer recordId={5} />);
    expect(apiFetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "View evidence" }));
    expect(
      await screen.findByRole("img", { name: "Evidence photo 2" }),
    ).toBeVisible();
    expect(screen.getByText(/view of each photo is recorded/)).toBeVisible();
    unmount();
    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it("explains a failure and retries", async () => {
    apiFetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    page.results = [];
    render(<EvidenceViewer recordId={5} />);
    fireEvent.click(screen.getByRole("button", { name: "View evidence" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Unable to load photos",
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No photos attached.")).toBeVisible();
  });
});

describe("EvidenceEditor", () => {
  it("asks for a draft first when the record is new", () => {
    const { onSaveDraft } = editor(0);
    fireEvent.click(
      screen.getByRole("button", { name: "Add photos (saves a draft)" }),
    );
    expect(onSaveDraft).toHaveBeenCalledOnce();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it("uploads a file without its name, blocks the form meanwhile, and removes", async () => {
    const { onBusyChange } = editor();
    await screen.findByLabelText(/Add a photo from a file/);
    chooseFile(new File(["x"], "private-name.png", { type: "image/png" }));
    expect(await screen.findByText("Photo added.")).toBeVisible();
    const sent = (calls("POST")[0][1].body as FormData).get("image") as File;
    expect(sent.name).toBe("evidence");
    expect(onBusyChange.mock.calls).toEqual([[true], [false]]);

    fireEvent.click(
      screen.getByRole("button", { name: "Remove evidence photo 1" }),
    );
    expect(await screen.findByText("Photo removed.")).toBeVisible();
    expect(calls("DELETE")[0][0]).toBe("/api/v1/work-in-office/5/evidence/1/");
    expect(screen.getAllByRole("img")).toHaveLength(1);
  });

  it("explains refusals from the browser check and from the API", async () => {
    editor();
    await screen.findByLabelText(/Add a photo from a file/);
    chooseFile(new File(["x"], "a.gif", { type: "image/gif" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Choose a JPEG, PNG or WebP photo.",
    );
    expect(calls("POST")).toHaveLength(0);

    uploadResponse = () =>
      Response.json(
        { detail: "Too many uploads.", code: "rate_limited" },
        { status: 429 },
      );
    chooseFile(new File(["x"], "a.png", { type: "image/png" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "You have uploaded too many photos.",
      ),
    );
  });

  it.each([
    [{ can_edit: false }, false],
    [{ held: true }, true],
    [{ results: [item(1), item(2), item(3)] }, false],
  ])("offers only allowed changes for %o", async (change, canAdd) => {
    page = { ...page, ...change };
    editor();
    await screen.findByRole("img", { name: "Evidence photo 1" });
    expect(Boolean(screen.queryByText("Add a photo from a file"))).toBe(canAdd);
    expect(Boolean(screen.queryAllByText("Remove").length)).toBe(
      page.can_edit && !page.held,
    );
    expect(
      Boolean(screen.queryByText(/only on a draft or a rejected record/)),
    ).toBe(!page.can_edit);
  });
});

describe("webcam", () => {
  async function openCamera() {
    const view = editor();
    const button = await screen.findByRole("button", { name: "Use camera" });
    expect(getUserMedia).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(getUserMedia).toHaveBeenCalled());
    return view;
  }
  const showPicture = async () => {
    await Promise.resolve();
    fireEvent.loadedData(screen.getByLabelText("Live camera picture"));
  };

  it("stops on capture, retakes with a new stream, and attaches", async () => {
    const [first, second] = [stream(), stream()];
    getUserMedia
      .mockResolvedValueOnce(first.media)
      .mockResolvedValueOnce(second.media);
    await openCamera();
    await showPicture();
    fireEvent.click(screen.getByRole("button", { name: "Take photo" }));
    expect(first.track.stop).toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Retake" }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    await showPicture();
    fireEvent.click(screen.getByRole("button", { name: "Take photo" }));
    expect(second.track.stop).toHaveBeenCalled();
    fireEvent.click(
      await screen.findByRole("button", { name: "Attach photo" }),
    );
    expect(await screen.findByText("Photo added.")).toBeVisible();
    expect(screen.queryByRole("group", { name: "Camera" })).toBeNull();
  });

  it("stops on close, on unmount and when permission arrives too late", async () => {
    const closed = stream();
    getUserMedia.mockResolvedValueOnce(closed.media);
    const { unmount } = await openCamera();
    await showPicture();
    fireEvent.click(screen.getByRole("button", { name: "Close camera" }));
    expect(closed.track.stop).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Use camera" })).toHaveFocus();

    const late = stream();
    let allow: (media: unknown) => void = () => undefined;
    getUserMedia.mockReturnValueOnce(
      new Promise((resolve) => (allow = resolve)),
    );
    fireEvent.click(screen.getByRole("button", { name: "Use camera" }));
    unmount();
    expect(late.track.stop).not.toHaveBeenCalled();
    allow(late.media);
    await waitFor(() => expect(late.track.stop).toHaveBeenCalled());
  });

  it("reports a photo as pending until it is attached, retaken or discarded", async () => {
    getUserMedia.mockImplementation(async () => stream().media);
    const { onPhotoPendingChange } = await openCamera();
    const take = async () => {
      await showPicture();
      fireEvent.click(screen.getByRole("button", { name: "Take photo" }));
      expect(onPhotoPendingChange).toHaveBeenLastCalledWith(true);
    };
    await take();
    fireEvent.click(screen.getByRole("button", { name: "Retake" }));
    expect(onPhotoPendingChange).toHaveBeenLastCalledWith(false);
    await take();
    fireEvent.click(screen.getByRole("button", { name: "Close camera" }));
    expect(onPhotoPendingChange).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "Use camera" }));
    await take();
    fireEvent.click(screen.getByRole("button", { name: "Attach photo" }));
    expect(await screen.findByText("Photo added.")).toBeVisible();
    expect(onPhotoPendingChange).toHaveBeenLastCalledWith(false);
  });

  it("stops and explains when the camera disappears", async () => {
    const lost = stream();
    getUserMedia.mockResolvedValueOnce(lost.media);
    await openCamera();
    await showPicture();
    fireEvent(lost.track as unknown as Window, new Event("ended"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The camera stopped working.",
    );
    expect(lost.track.stop).toHaveBeenCalled();
  });

  it.each([
    ["NotAllowedError", "Camera access is blocked."],
    ["NotFoundError", "No camera is available here."],
    ["NotReadableError", "The camera is in use by another app."],
  ])("explains %s and keeps file upload", async (name, message) => {
    getUserMedia.mockRejectedValueOnce(new DOMException("", name));
    await openCamera();
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.getByLabelText(/Add a photo from a file/)).toBeEnabled();
  });

  it("explains a browser without camera support", async () => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: undefined,
    });
    editor();
    fireEvent.click(await screen.findByRole("button", { name: "Use camera" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No camera is available here.",
    );
  });
});
