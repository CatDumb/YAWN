import { expect, type Page, test } from "@playwright/test";

const employee = {
  email: "planner@example.com",
  first_name: "Planner",
  id: 1,
  last_name: "Employee",
  memberships: [{ company: "WIO", company_id: 1, role: "employee" }],
};

async function mockPlanner(page: Page) {
  const deleted: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = request.url();
    const fulfill = (body: unknown, status = 200) =>
      route.fulfill({
        body: JSON.stringify(body),
        contentType: "application/json",
        status,
      });

    if (request.method() === "DELETE") {
      deleted.push(url);
      return route.fulfill({ status: 204 });
    }
    if (url.includes("/api/v1/auth/csrf/"))
      return fulfill({ csrfToken: "test" });
    if (url.includes("/api/v1/users/me/")) return fulfill(employee);
    if (url.includes("/api/v1/preferences/"))
      return fulfill({
        language: "en",
        planner_commitment: "",
        planner_location: "",
        week_start: 1,
      });
    if (url.includes("/api/v1/work-in-office/meta/"))
      return fulfill({
        company_date: "2026-07-28",
        fiscal_period: { end_date: "2026-12-31" },
      });
    if (url.includes("/api/v1/planner/projection/"))
      return fulfill({
        approved_days: 1,
        expected_fraction_sum: "6.00",
        firm_office_days: 1,
        flexible_office_days: 1,
        gap_after_maximum: "3.00",
        maximum_covered_days: 3,
        minimum_covered_days: 2,
        period_name: "FY26",
        unplanned_eligible_days: 4,
      });
    if (url.endsWith("/api/v1/planner/"))
      return fulfill([
        {
          commitment: "firm",
          date: "2026-07-30",
          excluded_reason: "",
          id: 4,
          location: "office",
          note: "",
          series_id: null,
          version: 1,
        },
      ]);
    if (url.includes("/api/v1/dashboard/heatmap/")) {
      const month = new URL(url).searchParams.get("month");
      return fulfill(
        Array.from({ length: 31 }, (_, index) => {
          const date = `2026-${month}-${String(index + 1).padStart(2, "0")}`;
          const weekend = [0, 6].includes(new Date(date).getUTCDay());
          return {
            action: null,
            commitment: null,
            date,
            ineligible_reason: weekend ? "Weekend" : null,
            intention: null,
            record_id: null,
            review_state: null,
            unavailable_reason: weekend ? "Weekend" : null,
          };
        }),
      );
    }
    return fulfill({ detail: "Fixture response." }, 503);
  });
  return deleted;
}

const calendar = (page: Page) =>
  page.getByRole("region", { name: "Plan calendar" });
const panel = (page: Page) => page.getByRole("region", { name: "New plan" });

for (const { width, layout } of [
  { width: 1280, layout: "beside" },
  { width: 375, layout: "above" },
] as const)
  test(`planner calendar is ${layout} the editor at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ height: 900, width });
    await mockPlanner(page);
    await page.goto("/planner");
    await expect(
      page.getByRole("button", { name: /Jul 30, 2026: firm office/ }),
    ).toBeVisible();

    const calendarBox = await calendar(page).boundingBox();
    const panelBox = await panel(page).boundingBox();
    if (!calendarBox || !panelBox)
      throw new Error("Planner layout is missing.");
    if (layout === "beside") {
      expect(panelBox.x).toBeGreaterThan(calendarBox.x + calendarBox.width - 1);
      expect(panelBox.y).toBeCloseTo(calendarBox.y, 0);
    } else {
      expect(panelBox.y).toBeGreaterThan(
        calendarBox.y + calendarBox.height - 1,
      );
    }
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBe(0);
  });

test("planner calendar opens an intention with the keyboard only", async ({
  page,
}) => {
  await mockPlanner(page);
  await page.goto("/planner");
  const today = page.getByRole("button", { name: /Jul 28, 2026: no plan yet/ });
  await today.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(
    page.getByRole("button", { name: /Jul 30, 2026: firm office/ }),
  ).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(
    page.getByRole("heading", { name: "Edit Jul 30, 2026" }),
  ).toBeVisible();
});

test("planner delete survives leaving the page inside the undo window", async ({
  page,
}) => {
  const deleted = await mockPlanner(page);
  await page.goto("/planner");
  await page.getByRole("button", { exact: true, name: "Delete" }).click();
  await expect(page.getByRole("button", { name: "Undo" })).toBeFocused();
  expect(deleted).toEqual([]);

  await page
    .getByRole("navigation")
    .getByRole("link", { name: "Reports" })
    .click();
  await page.waitForURL("**/reports");

  await expect.poll(() => deleted.length).toBe(1);
  expect(deleted[0]).toContain("/api/v1/planner/4/?version=1");
});

test("planner delete survives closing the page when the API is on another host", async ({
  context,
  page,
}) => {
  // The cookie of an API on its own host is not visible to this page.
  await page.addInitScript(() =>
    Object.defineProperty(document, "cookie", { get: () => "" }),
  );
  const deleted = await mockPlanner(page);
  let deletedOnClose = 0;
  context.on("request", (request) => {
    if (request.method() === "DELETE") deletedOnClose += 1;
  });
  await page.goto("/planner");
  const token = page.waitForResponse("**/api/v1/auth/csrf/");
  await page.getByRole("button", { exact: true, name: "Delete" }).click();
  await token;
  expect(deleted).toEqual([]);

  await page.goto("about:blank");

  await expect.poll(() => deletedOnClose).toBe(1);
});
