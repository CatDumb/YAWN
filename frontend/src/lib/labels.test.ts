import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { responseDetail } from "./errors";
import { formatDay, reasonLabel } from "./labels";
import english from "./messages/en.json";

const reply = (detail: string) =>
  new Response(JSON.stringify({ detail }), { status: 400 });

describe("API text for the reader's language", () => {
  afterEach(() => {
    document.documentElement.lang = "en";
  });

  it("leaves English untouched", async () => {
    expect(await responseDetail(reply("Anything specific."), "Fallback")).toBe(
      "Anything specific.",
    );
  });

  it("translates known messages with their parameters", async () => {
    document.documentElement.lang = "vi";
    expect(
      await responseDetail(
        reply("This date is ineligible: Weekend; Approved leave."),
        "Dự phòng",
      ),
    ).toBe("Ngày này không đủ điều kiện: Cuối tuần; Nghỉ phép đã duyệt.");
    expect(
      await responseDetail(
        reply("No effective policy rule covers same_base on 2026-07-24."),
        "Dự phòng",
      ),
    ).toBe("Không có quy tắc hiệu lực cho Cùng cơ sở vào ngày 24 thg 7, 2026.");
  });

  it("uses the localized fallback for unknown English text", async () => {
    document.documentElement.lang = "vi";
    expect(await responseDetail(reply("Brand new error."), "Dự phòng")).toBe(
      "Dự phòng",
    );
  });

  it("keeps reasons it does not know", () => {
    document.documentElement.lang = "vi";
    expect(reasonLabel("Weekend; Office move")).toBe("Cuối tuần; Office move");
  });

  it("does not shift calendar dates", () => {
    expect(formatDay("2026-07-01")).toBe("Jul 1, 2026");
    expect(formatDay("")).toBe("");
  });

  it("matches the text the backend really sends", () => {
    const files = (directory: string): string[] =>
      readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) return files(path);
        return path.endsWith(".py") ? [readFileSync(path, "utf8")] : [];
      });
    // Join Python strings that are split over several lines.
    const anonymous = (text: string) => text.replace(/\{\w+\}/g, "{}");
    const source = anonymous(
      files(join(process.cwd(), "../backend/apps"))
        .join("\n")
        .replace(/"\s*\n\s*f?"/g, ""),
    );
    const stale = [
      ...Object.values(english.apiErrors),
      ...Object.values(english.reasons),
    ].filter((text) => !source.includes(anonymous(text)));

    expect(stale).toEqual([]);
  });
});
