import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

const managerLabel = "E2E Manager (e2e.manager@example.com)";
const mailDirectory = path.resolve(__dirname, "../../backend/.e2e/mail");

async function messageNames(): Promise<Set<string>> {
  try {
    return new Set(await readdir(mailDirectory));
  } catch {
    return new Set();
  }
}

async function latestOtp(
  email: string,
  existingMessages: Set<string>,
): Promise<string | null> {
  try {
    const messages = (await readdir(mailDirectory)).filter(
      (message) => !existingMessages.has(message),
    );
    for (const message of messages) {
      const contents = await readFile(
        path.join(mailDirectory, message),
        "utf8",
      );
      if (!contents.includes(email)) continue;
      const match = contents.match(/sign-in code is (\d{6})\./);
      if (match) return match[1];
    }
  } catch {
    // Delivery is asynchronous; Playwright polling waits for the file backend.
  }
  return null;
}

async function signIn(page: Page, email: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "Already approved? Sign in" }).click();
  await page.getByLabel("Email").fill(email);
  const existingMessages = await messageNames();
  await page.getByRole("button", { name: "Send code" }).click();
  await expect
    .poll(() => latestOtp(email, existingMessages))
    .toMatch(/^\d{6}$/);
  const code = await latestOtp(email, existingMessages);
  if (!code) throw new Error(`OTP disappeared for ${email}.`);
  await page.getByLabel("Six-digit code").fill(code);
  await page.getByRole("button", { name: "Verify code" }).click();
  await expect(page).toHaveURL("/dashboard");
}

async function submitOfficeDay(page: Page, workDate: string) {
  await page.goto("/work-in-office/new");
  await page.getByLabel("Work date").fill(workDate);
  await page
    .getByLabel("Did you work in the office?")
    .selectOption("in_office");
  await page.getByRole("button", { name: "Submit record" }).click();
  await expect(page).toHaveURL(/\/work-in-office\?saved=\d+/);
}

test("HR assigns a manager who approves two claims together", async ({
  browser,
  page,
}) => {
  test.setTimeout(120_000);
  const open = async (email: string) => {
    const context = await browser.newContext({
      baseURL: test.info().project.use.baseURL,
    });
    const opened = await context.newPage();
    await signIn(opened, email);
    return opened;
  };

  await signIn(page, "e2e.hr@example.com");
  await page.getByRole("link", { name: "Manager assignments" }).click();
  await page
    .getByRole("button", { name: "Assign manager: Nguyễn Đặng" })
    .click();
  await page.getByLabel("New manager").selectOption({ label: managerLabel });
  await expect(page.getByLabel("Start date")).toHaveValue("2026-07-29");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(
    page.getByText("Saved the change for Nguyễn Đặng."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Change manager: Nguyễn Đặng" }),
  ).toBeVisible();

  const employee = await open("e2e.unassigned@example.com");
  await submitOfficeDay(employee, "2026-07-28");
  await submitOfficeDay(employee, "2026-07-29");

  // The assignment starts today, so yesterday's claim waits for HR to name an owner.
  await page.getByRole("link", { name: "Reassign pending claims" }).click();
  const unowned = page
    .getByRole("article")
    .filter({ hasText: "Nguyễn Đặng" })
    .filter({ hasText: "Jul 28, 2026" });
  await unowned.getByRole("button", { name: "Assign manager" }).click();
  await unowned
    .getByLabel("Active manager")
    .selectOption({ label: managerLabel });
  await unowned.getByLabel("Assignment reason").fill("New assignment");
  await unowned.getByRole("button", { name: "Assign manager" }).click();
  await expect(
    unowned.getByRole("button", { name: "Reassign manager" }),
  ).toBeVisible();

  const manager = await open("e2e.manager@example.com");
  await manager.setViewportSize({ width: 375, height: 812 });
  await manager.goto("/approvals");
  await manager.getByLabel("Employee", { exact: true }).fill("nguyen dang");
  await manager.getByRole("button", { name: "Apply filters" }).click();
  await expect(manager).toHaveURL(/\?search=nguyen\+dang$/);
  await expect(
    manager.getByLabel("Select all 2 claims shown on this page"),
  ).toBeVisible();
  await expect(
    manager.getByRole("button", { name: "Apply filters" }),
  ).toBeFocused();
  await manager.reload();
  await expect(manager.getByLabel("Employee", { exact: true })).toHaveValue(
    "nguyen dang",
  );
  await manager
    .getByLabel("Select all 2 claims shown on this page")
    .press("Space");
  expect(
    await manager.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await manager.getByRole("button", { name: "Approve selected (2)" }).click();
  await expect(manager.getByText("Approved claims: 2.")).toBeVisible();
  await expect(
    manager.getByText("No claims match these filters."),
  ).toBeVisible();
  await manager.goBack();
  await expect(manager.getByLabel("Employee", { exact: true })).toHaveValue("");

  await manager.getByRole("link", { name: "My decisions" }).click();
  await expect(manager).toHaveURL("/approvals/history");
  for (const day of ["Jul 28, 2026", "Jul 29, 2026"])
    await expect(
      manager
        .getByRole("row")
        .filter({ hasText: "Nguyễn Đặng" })
        .filter({ hasText: day }),
    ).toContainText("Approved");

  const decision = manager.getByRole("row").filter({ hasText: "Jul 29, 2026" });
  await decision.getByRole("button", { name: "View evidence" }).click();
  await decision.getByRole("button", { name: "View endorsements" }).click();
  await expect(decision.getByRole("status")).toHaveCount(2);
  await expect(decision.getByRole("alert")).toHaveCount(0);
});
