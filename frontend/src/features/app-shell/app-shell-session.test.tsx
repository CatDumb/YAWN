import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  pathname: "/dashboard",
  router: { replace: vi.fn() },
}));

vi.mock("next/navigation", () => ({
  usePathname: () => state.pathname,
  useRouter: () => state.router,
}));

import { apiFetch } from "../../lib/api";
import { applyPreference, choosePreference } from "../../lib/preferences";
import { AppShell } from "./app-shell";

type Reply = Response | Error | Promise<Response>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const user = (role = "employee") => ({
  email: "ada@example.com",
  first_name: "Ada",
  id: 1,
  last_name: "Lovelace",
  memberships: [{ company: "Example", company_id: 1, role }],
});
const preference = {
  theme: "dark",
  language: "vi",
  reduced_motion: true,
  planner_location: "",
  planner_commitment: "",
  week_start: 1,
  display_name: "",
  version: 2,
};

let replies: Record<string, () => Reply>;
let requests: Array<{ path: string; init?: RequestInit }>;

function shell() {
  return (
    <AppShell>
      <label>
        Draft
        <textarea />
      </label>
    </AppShell>
  );
}

describe("AppShell session", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    delete document.documentElement.dataset.theme;
    document.documentElement.dataset.reducedMotion = "";
    document.documentElement.lang = "en";
    document.cookie = "csrftoken=token";
    state.pathname = "/dashboard";
    requests = [];
    replies = {
      "/api/v1/users/me/": () => json(user()),
      "/api/v1/preferences/": () => json({ detail: "Down" }, 503),
      "/api/v1/approvals/count/": () => json({ count: 3 }),
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const path = new URL(String(url)).pathname;
      requests.push({ path, init });
      const reply = replies[path]?.() ?? json({ detail: "No." }, 403);
      if (reply instanceof Error) throw reply;
      return reply;
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("keeps protected content unmounted until the session resolves", async () => {
    let resolve!: (response: Response) => void;
    replies["/api/v1/users/me/"] = () =>
      new Promise<Response>((next) => {
        resolve = next;
      });
    render(shell());

    expect(screen.getByLabelText("Restoring session")).toBeInTheDocument();
    expect(screen.queryByLabelText("Draft")).toBeNull();
    await waitFor(() => expect(resolve).toBeDefined());
    await act(async () => resolve(json(user())));
    expect(await screen.findByLabelText("Draft")).toBeInTheDocument();
  });

  it("redirects a visitor without a session and never shows the page", async () => {
    replies["/api/v1/users/me/"] = () => json({ detail: "No." }, 403);
    render(shell());

    await waitFor(() => expect(state.router.replace).toHaveBeenCalledWith("/"));
    expect(screen.queryByLabelText("Draft")).toBeNull();
  });

  it("redirects when a request shows that the session has expired", async () => {
    render(shell());
    await screen.findByLabelText("Draft");
    replies["/api/v1/users/me/"] = () => json({ detail: "No." }, 403);

    await act(async () => void (await apiFetch("/api/v1/reports/")));

    await waitFor(() => expect(state.router.replace).toHaveBeenCalledWith("/"));
  });

  it("keeps the user signed in when only the role is denied", async () => {
    render(shell());
    await screen.findByLabelText("Draft");
    const before = requests.length;

    await act(async () => void (await apiFetch("/api/v1/approvals/")));

    await waitFor(() =>
      expect(
        requests.slice(before).some(({ path }) => path.endsWith("/users/me/")),
      ).toBe(true),
    );
    expect(state.router.replace).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Draft")).toBeInTheDocument();
  });

  it("keeps unsaved text through network errors and a failed log out", async () => {
    render(shell());
    const draft = await screen.findByLabelText("Draft");
    fireEvent.change(draft, { target: { value: "Unsaved" } });
    replies["/api/v1/users/me/"] = () => new TypeError("offline");
    replies["/api/v1/auth/logout/"] = () => new TypeError("offline");

    await act(async () => void (await apiFetch("/api/v1/reports/")));
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Unable to reach service. Try again.",
    );
    expect(screen.getByLabelText("Draft")).toBe(draft);
    expect(draft).toHaveValue("Unsaved");
    expect(state.router.replace).not.toHaveBeenCalled();
  });

  it("offers a retry when the first session check cannot reach the service", async () => {
    replies["/api/v1/users/me/"] = () => new TypeError("offline");
    render(shell());
    await screen.findByRole("alert");
    replies["/api/v1/users/me/"] = () => json(user());

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByLabelText("Draft")).toBeInTheDocument();
  });

  it("applies the saved theme, language and motion before showing a page", async () => {
    replies["/api/v1/preferences/"] = () => json(preference);
    render(shell());

    await screen.findByLabelText("Draft");
    expect(document.documentElement.dataset.theme).toBe("yawn-dark");
    expect(document.documentElement.lang).toBe("vi");
    expect(document.documentElement.dataset.reducedMotion).toBe("reduce");
    expect(screen.getByRole("link", { name: "Báo cáo" })).toBeVisible();
    expect(JSON.parse(localStorage.getItem("yawn.preferences")!)).toEqual({
      theme: "dark",
      language: "vi",
      reduced_motion: true,
    });
  });

  it("saves the pre-login choice when the account has none yet", async () => {
    choosePreference({
      theme: "system",
      language: "vi",
      reduced_motion: false,
    });
    replies["/api/v1/preferences/"] = () =>
      json({
        ...preference,
        theme: "system",
        language: "en",
        reduced_motion: false,
        version: 1,
      });
    render(shell());

    await screen.findByLabelText("Draft");
    const saved = requests.find(({ init }) => init?.method === "PUT");
    expect(JSON.parse(String(saved?.init?.body))).toMatchObject({
      language: "vi",
      theme: "system",
      version: 1,
    });
    expect(document.documentElement.lang).toBe("vi");
  });

  it.each(["log out", "expiry"])(
    "gives the next person nothing from the previous account after %s",
    async (ending) => {
      replies["/api/v1/preferences/"] = () => json(preference);
      replies["/api/v1/auth/logout/"] = () =>
        new Response(null, { status: 204 });
      const first = render(shell());
      await screen.findByLabelText("Draft");
      if (ending === "log out")
        fireEvent.click(screen.getByRole("button", { name: "Đăng xuất" }));
      else {
        replies["/api/v1/users/me/"] = () => json({ detail: "No." }, 403);
        await act(async () => void (await apiFetch("/api/v1/reports/")));
      }
      await waitFor(() =>
        expect(state.router.replace).toHaveBeenCalledWith("/"),
      );
      // The redirect is mocked, so this proves the content went before it finished.
      expect(screen.queryByLabelText("Draft")).toBeNull();
      expect(localStorage.getItem("yawn.preferences")).toBeNull();
      expect(document.documentElement.lang).toBe("en");
      expect(document.documentElement.dataset.theme).toBeUndefined();
      act(() =>
        applyPreference({ ...preference, theme: "dark", language: "vi" }),
      );
      expect(localStorage.getItem("yawn.preferences")).toBeNull();
      first.unmount();

      replies["/api/v1/users/me/"] = () => json({ ...user(), id: 2 });
      replies["/api/v1/preferences/"] = () =>
        json({
          ...preference,
          theme: "system",
          language: "en",
          reduced_motion: false,
          version: 1,
        });
      render(shell());
      await screen.findByLabelText("Draft");
      expect(requests.some(({ init }) => init?.method === "PUT")).toBe(false);
      expect(document.documentElement.lang).toBe("en");
    },
  );

  it("does not wait for hung preferences and ignores their late answer", async () => {
    vi.useFakeTimers();
    let answer!: (response: Response) => void;
    replies["/api/v1/preferences/"] = () =>
      new Promise<Response>((resolve) => {
        answer = resolve;
      });
    render(shell());
    await act(() => vi.advanceTimersByTimeAsync(2_900));
    expect(screen.queryByLabelText("Draft")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(screen.getByLabelText("Draft")).toBeInTheDocument();
    await act(async () => answer(json(preference)));
    expect(document.documentElement.lang).toBe("en");
    vi.useRealTimers();
  });

  describe("when the browser restores a frozen page", () => {
    const transition = (type: string) =>
      Object.assign(new Event(type), { persisted: true });
    const freeze = () => window.dispatchEvent(transition("pagehide"));
    const restore = () =>
      act(async () => void window.dispatchEvent(transition("pageshow")));

    it("stays hidden and leaves when the session is gone", async () => {
      render(shell());
      const draft = await screen.findByLabelText("Draft");
      act(freeze);
      expect(draft.closest(".drawer")).toHaveClass("hidden!");
      replies["/api/v1/users/me/"] = () => json({ detail: "No." }, 403);
      await restore();

      await waitFor(() =>
        expect(state.router.replace).toHaveBeenCalledWith("/"),
      );
      expect(screen.queryByLabelText("Draft")).toBeNull();
    });

    it("shows the same page and input when the session is alive", async () => {
      render(shell());
      const draft = await screen.findByLabelText("Draft");
      fireEvent.change(draft, { target: { value: "Unsaved" } });
      act(freeze);
      replies["/api/v1/users/me/"] = () => new TypeError("offline");
      await restore();
      expect(await screen.findByRole("alert")).toBeVisible();
      expect(draft.closest(".drawer")).toHaveClass("hidden!");

      replies["/api/v1/users/me/"] = () => json(user());
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() =>
        expect(draft.closest(".drawer")).not.toHaveClass("hidden!"),
      );
      expect(screen.getByLabelText("Draft")).toHaveValue("Unsaved");
    });

    it("starts empty when another person has signed in", async () => {
      render(shell());
      fireEvent.change(await screen.findByLabelText("Draft"), {
        target: { value: "Private" },
      });
      act(freeze);
      replies["/api/v1/users/me/"] = () => json({ ...user(), id: 2 });
      await restore();

      await waitFor(() =>
        expect(screen.getByLabelText("Draft")).toHaveValue(""),
      );
    });
  });

  it("opens Django Admin on the API origin and shows a readable role", async () => {
    replies["/api/v1/users/me/"] = () => json(user("hr_admin"));
    render(shell());

    expect(
      await screen.findByRole("link", { name: "Administration" }),
    ).toHaveAttribute("href", "http://localhost:8000/admin/");
    expect(screen.getByText("HR/admin · Example")).toBeInTheDocument();
  });

  it("refreshes the approval badge after navigation", async () => {
    replies["/api/v1/users/me/"] = () => json(user("manager"));
    const view = render(shell());
    await screen.findByRole("link", { name: "Approvals: 3 pending claim(s)" });
    replies["/api/v1/approvals/count/"] = () => json({ count: 1 });

    state.pathname = "/reports";
    view.rerender(shell());

    expect(
      await screen.findByRole("link", {
        name: "Approvals: 1 pending claim(s)",
      }),
    ).toBeVisible();
  });
});
