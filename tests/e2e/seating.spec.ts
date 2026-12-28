import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

const mailDirectory = path.resolve(__dirname, "../../backend/.e2e/mail");
const phone = {
  hasTouch: true,
  locale: "en-US",
  viewport: { height: 812, width: 375 },
};

async function latestOtp(email: string) {
  for (const message of await readdir(mailDirectory).catch(() => [])) {
    const contents = await readFile(path.join(mailDirectory, message), "utf8");
    const code = contents.match(/sign-in code is (\d{6})\./)?.[1];
    if (code && contents.includes(email)) return code;
  }
  return "";
}

/** Each person signs in once in this file, so the only mailed code is the current one. */
async function signIn(page: Page, email: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "Already approved? Sign in" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect.poll(() => latestOtp(email)).toMatch(/^\d{6}$/);
  await page.getByLabel("Six-digit code").fill(await latestOtp(email));
  await page.getByRole("button", { name: "Verify code" }).click();
  await expect(page).toHaveURL("/dashboard");
}

async function expectPlanImageLoaded(page: Page) {
  const image = page.getByRole("img", { name: "Floor plan of Journey floor" });
  await expect
    .poll(() =>
      image.evaluate((element) => (element as HTMLImageElement).naturalWidth),
    )
    .toBe(600);
}

async function expectNoSidewaysPageScroll(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

test("HR sets up seats and two employees book different ones", async ({
  browser,
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page, "e2e.seat-hr@example.com");
  await page.getByRole("link", { name: "Seat setup" }).click();
  await page.getByLabel("Floor name").fill("Journey floor");
  await page.getByRole("button", { name: "Create floor" }).click();
  await expect(page.getByText("Floor saved.")).toBeVisible();

  const planImage = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 600;
    canvas.height = 400;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Missing canvas context");
    context.fillStyle = "lightgray";
    context.fillRect(0, 0, 600, 400);
    context.strokeRect(40, 40, 520, 320);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page.getByLabel(/Plan image/).setInputFiles({
    buffer: Buffer.from(planImage, "base64"),
    mimeType: "image/png",
    name: "plan.png",
  });
  await expect(page.getByText("Plan image saved.")).toBeVisible();
  await expectPlanImageLoaded(page);

  // One seat by click, one by keyboard only.
  await page.getByTestId("plan-surface").click({ position: { x: 60, y: 60 } });
  await page.getByLabel("Seat label").fill("A1");
  await page.getByRole("button", { name: "Add seat" }).click();
  await expect(
    page.getByRole("button", { name: "Retire seat A1" }),
  ).toBeVisible();
  await page.getByLabel("Seat label").focus();
  await page.keyboard.type("A2");
  await page.keyboard.press("Tab");
  await page.keyboard.type("75");
  await page.keyboard.press("Tab");
  await page.keyboard.type("50.5");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "Retire seat A2" }),
  ).toBeVisible();

  const one = await (await browser.newContext(phone)).newPage();
  await signIn(one, "e2e.seat-one@example.com");
  await one.goto("/seats");
  await expectPlanImageLoaded(one);
  await expectNoSidewaysPageScroll(one);
  const target = one.getByRole("button", { name: "Seat A1: Free" });
  const box = await target.boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(44);
  expect(box?.height).toBeGreaterThanOrEqual(44);
  await target.tap();
  await one.getByRole("button", { name: "Book seat A1" }).tap();
  await expect(
    one.getByText("Seat A1 is yours on Jul 29, 2026."),
  ).toBeVisible();

  // The day equals the month, because browsers differ in which comes first.
  // Type a date key by key. Half-typed values must not be replaced by the old date.
  const date = one.getByLabel("Date");
  await date.focus();
  await one.keyboard.type("08082026", { delay: 50 });
  await expect(date).toHaveValue("2026-08-08");
  await expect(date).toBeFocused();
  await expect(one.getByText("You have no seat on this date.")).toBeVisible();
  await one.keyboard.press("Shift+Tab");
  await date.focus();
  await one.keyboard.press("Backspace");
  await expect(date).toHaveValue("");
  await date.blur();
  await expect(date).toHaveValue("2026-08-08");

  const two = await (await browser.newContext(phone)).newPage();
  await signIn(two, "e2e.seat-two@example.com");
  await two.goto("/seats");
  await two.getByRole("button", { name: "Seat A1: Taken by Ann Seat" }).tap();
  await expect(two.getByText("Seat A1: Taken by Ann Seat")).toBeVisible();
  await expect(two.getByRole("button", { name: "Book seat A1" })).toHaveCount(
    0,
  );
  await two.getByRole("button", { name: "List" }).tap();
  await expectNoSidewaysPageScroll(two);
  await two.getByRole("button", { name: "Book seat A2" }).tap();
  await expect(
    two.getByText("Seat A2 is yours on Jul 29, 2026."),
  ).toBeVisible();

  await two.goto("/work-in-office/new");
  await expect(
    two.getByText(/Seat held for this date: A2, Journey floor\./),
  ).toBeVisible();
  await two.getByRole("link", { name: "Open seats" }).tap();
  await expect(two).toHaveURL(/\/seats\?date=2026-07-29$/);

  await page.reload();
  await page.getByRole("button", { name: "Retire seat A2" }).click();
  await expect(page.getByRole("alertdialog")).toContainText(
    "will be released: 1.",
  );
  await expectPlanImageLoaded(page);
  await page.getByRole("button", { exact: true, name: "Cancel" }).click();
  await page.setViewportSize(phone.viewport);
  await expectNoSidewaysPageScroll(page);

  // Long names and the longer Vietnamese labels must fit on a phone.
  // "chosen" marks a visitor choice, which an account without a saved preference takes over.
  await page.addInitScript(() =>
    localStorage.setItem(
      "yawn.preferences",
      JSON.stringify({ chosen: true, language: "vi", theme: "system" }),
    ),
  );
  await page.reload();
  for (const name of [
    "Tầng 12 - Khu vực Kỹ thuật và Sản phẩm của văn phòng chính",
    "W".repeat(100),
  ]) {
    await page.getByRole("button", { name: "Tầng mới" }).click();
    await page.getByLabel("Tên tầng").fill(name);
    await page.getByRole("button", { name: "Tạo tầng" }).click();
    await expect(page.getByText("Đã lưu tầng.")).toBeVisible();
    await expect(page.getByLabel("Tên tầng")).toHaveValue(name);
    await page
      .getByRole("button", { exact: true, name: "Ngừng sử dụng tầng" })
      .click();
    const button = page.getByRole("button", { name: "Xác nhận ngừng sử dụng" });
    await expect(button).toBeVisible();
    expect(
      await button.evaluate(
        (element) =>
          element.scrollHeight <= element.clientHeight &&
          element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    await expectNoSidewaysPageScroll(page);
  }
  await two.goto("/seats");
  await two
    .getByRole("combobox", { name: "Floor" })
    .selectOption({ label: `${"W".repeat(100)} (E2E Office)` });
  await expect(two.getByText("This floor has no seats yet.")).toBeVisible();
  await expectNoSidewaysPageScroll(two);
});
