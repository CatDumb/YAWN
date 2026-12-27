import { isValidElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import RootLayout, { metadata } from "./layout";

describe("RootLayout", () => {
  it("sets app metadata and renders supplied content", () => {
    const layout = RootLayout({ children: "Dashboard" });

    expect(metadata.title).toBe("YAWN — Yet Another WIO Tracker");
    expect(isValidElement(layout)).toBe(true);
    expect(layout.props.lang).toBe("en");
  });

  describe("first-paint script", () => {
    const root = document.documentElement;
    const run = (
      stored: string | null,
      browserLanguage = "en-US",
      path = "/dashboard",
    ) => {
      window.history.replaceState(null, "", path);
      delete root.dataset.theme;
      root.lang = "en";
      localStorage.clear();
      if (stored) localStorage.setItem("yawn.preferences", stored);
      vi.spyOn(navigator, "language", "get").mockReturnValue(browserLanguage);
      const [head] = RootLayout({ children: null }).props.children;
      new Function(head.props.children.props.dangerouslySetInnerHTML.__html)();
    };
    afterEach(() => vi.restoreAllMocks());

    it("applies the stored choice before React starts", () => {
      run('{"theme":"dark","language":"vi","reduced_motion":true}');
      expect(root.dataset.theme).toBe("yawn-dark");
      expect(root.lang).toBe("vi");
      expect(root.dataset.reducedMotion).toBe("reduce");
    });

    it("shows only a visitor's own choice on the sign-in page", () => {
      run('{"theme":"dark","language":"vi"}', "en-US", "/");
      expect(root.dataset.theme).toBeUndefined();
      expect(root.lang).toBe("en");
      run('{"theme":"dark","language":"vi","chosen":true}', "en-US", "/");
      expect(root.dataset.theme).toBe("yawn-dark");
      expect(root.lang).toBe("vi");
    });

    it("follows the system theme and hints at the browser language", () => {
      run(null, "vi-VN");
      expect(root.dataset.theme).toBeUndefined();
      expect(root.lang).toBe("vi");
      run('{"theme":"system","language":"en"}', "vi-VN");
      expect(root.dataset.theme).toBeUndefined();
      expect(root.lang).toBe("en");
    });

    it("keeps the defaults when storage is damaged", () => {
      run("{broken");
      expect(root.dataset.theme).toBeUndefined();
      expect(root.lang).toBe("en");
    });
  });
});
