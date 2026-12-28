import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

const ownerEmail = "e2e.tara@example.com";
const colleagueEmail = "e2e.cora@example.com";
const managerEmail = "e2e.mona@example.com";
const privateNote = "Private note for my manager";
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

async function signOut(page: Page) {
  await page.getByRole("button", { name: /^Account menu for / }).click();
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL("/");
}

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("a colleague endorses and withdraws while the claim waits for its manager", async ({
  page,
}) => {
  await signIn(page, ownerEmail);
  await page.goto("/work-in-office/new");
  await expect(page.getByLabel("Work date")).toHaveValue("2026-07-29");
  await page
    .getByLabel("Did you work in the office?")
    .selectOption("in_office");
  await page.getByLabel(/^Note/).fill(privateNote);
  await page.getByLabel("Search colleagues by name").fill("cora");
  // Reach the result and pick it with the keyboard only.
  const result = page.getByRole("button", { name: "Cora Colleague" });
  await expect(result).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(result).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "Remove Cora Colleague" }),
  ).toBeVisible();
  await page.setViewportSize({ width: 375, height: 800 });
  await expectNoSidewaysScroll(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("button", { name: "Submit record" }).click();
  await expect(page).toHaveURL(/\/work-in-office\?saved=\d+/);
  await page.getByRole("link", { name: "Open", exact: true }).click();
  const panel = page.locator("section.card", {
    has: page.getByRole("heading", { name: "Colleague endorsements" }),
  });
  await expect(panel.getByText("Cora Colleague")).toBeVisible();
  await expect(
    panel.getByRole("button", { name: "Remove Cora Colleague" }),
  ).toBeVisible();

  await signOut(page);
  await signIn(page, colleagueEmail);
  await page
    .getByRole("link", { name: "Endorsements: 1 waiting for your answer" })
    .click();
  await expect(page).toHaveURL("/endorsements");
  const request = page.getByRole("listitem").filter({ hasText: "Tara Tagger" });
  await expect(request).toContainText("Wednesday, July 29, 2026 · In office");
  await expect(page.locator("body")).not.toContainText(privateNote);
  await expect(page.locator("body")).not.toContainText(ownerEmail);
  await request.getByRole("button", { name: /^Endorse / }).click();
  await expect(request).toContainText("You endorsed this day");
  await expect(
    page.getByRole("link", { name: "Endorsements", exact: true }),
  ).toBeVisible();
  await request.getByRole("button", { name: /^Withdraw / }).click();
  await expect(request).toContainText("You do not endorse this day");
  await page.setViewportSize({ width: 375, height: 800 });
  await expectNoSidewaysScroll(page);
  await page.setViewportSize({ width: 1280, height: 800 });

  await signOut(page);
  await signIn(page, managerEmail);
  await page.goto("/approvals");
  const claim = page.getByRole("row").filter({ hasText: ownerEmail });
  await claim.getByRole("button", { name: "View endorsements" }).click();
  await expect(claim.getByText("Cora Colleague")).toBeVisible();
  await expect(
    claim.getByText("Endorsement withdrawn", { exact: true }),
  ).toBeVisible();
  await expect(claim.getByRole("button", { name: "Approve" })).toBeEnabled();
});

test("a failed tag is named once on the saved record and can be repeated", async ({
  page,
}) => {
  await signIn(page, ownerEmail);
  await page.goto("/work-in-office/new");
  await expect(page.getByLabel("Work date")).toHaveValue("2026-07-29");
  await page.getByLabel("Work date").fill("2026-07-28");
  await page
    .getByLabel("Did you work in the office?")
    .selectOption("in_office");
  const search = page.getByLabel("Search colleagues by name");
  await search.fill("cora");
  await page.getByRole("button", { name: "Cora Colleague" }).click();

  const tagUrl = /\/work-in-office\/\d+\/endorsements\/$/;
  await page.route(tagUrl, (route) =>
    route.request().method() === "POST" ? route.abort() : route.continue(),
  );
  await page.getByRole("button", { name: "Submit record" }).click();
  await expect(page).toHaveURL(/\/work-in-office\/\d+$/);
  const alert = page.getByText(/were not tagged: Cora Colleague\./);
  await expect(alert).toBeVisible();
  await page.unroute(tagUrl);

  await page.reload();
  await expect(page.getByText("No colleagues tagged yet.")).toBeVisible();
  await expect(alert).toHaveCount(0);
  await search.fill("cora");
  await page.getByRole("button", { name: "Cora Colleague" }).click();
  await expect(search).toBeFocused();
  await expect(
    page.getByRole("button", { name: "Remove Cora Colleague" }),
  ).toBeVisible();
});
