import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

const email = "e2e.vietnamese@example.com";
const mailDirectory = path.resolve(__dirname, "../../backend/.e2e/mail");

async function codes(recipient = email): Promise<string[]> {
  const files = await readdir(mailDirectory);
  const messages = await Promise.all(
    files.map((file) => readFile(path.join(mailDirectory, file), "utf8")),
  );
  return messages
    .filter((message) => message.includes(recipient))
    .flatMap(
      (message) =>
        message.match(/(?:của bạn là|sign-in code is) (\d{6})/)?.[1] ?? [],
    );
}

/** File names of mails sent in the same second do not sort by time, so compare with the earlier codes. */
async function newCode(before: string[], recipient = email) {
  const after = await codes(recipient);
  for (const code of before) after.splice(after.indexOf(code), 1);
  return after[0] ?? "";
}

async function signInInVietnamese(page: Page) {
  const before = await codes();
  await page.getByRole("button", { name: "Đã được duyệt? Đăng nhập" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Gửi mã" }).click();
  await expect.poll(() => newCode(before)).toMatch(/^\d{6}$/);
  await page.getByLabel("Mã sáu chữ số").fill(await newCode(before));
  await page.getByRole("button", { name: "Xác minh mã" }).click();
  await expect(page).toHaveURL("/dashboard");
}

test("language and theme chosen before sign-in follow the account", async ({
  browser,
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Language").selectOption("vi");
  await page.getByLabel("Giao diện").selectOption("dark");
  await signInInVietnamese(page);
  await expect(page.getByRole("link", { name: "Báo cáo" })).toBeVisible();

  // A new device starts from its own defaults and takes over the account's choice.
  const secondDevice = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    locale: "vi-VN",
  });
  const other = await secondDevice.newPage();
  await other.goto("/");
  await expect(other.locator("html")).not.toHaveAttribute("data-theme");
  await signInInVietnamese(other);
  await expect(other.locator("html")).toHaveAttribute(
    "data-theme",
    "yawn-dark",
  );
  await secondDevice.close();
});

test("system theme follows the operating system on every page", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  const background = () =>
    page.evaluate(
      () => getComputedStyle(document.querySelector("main")!).backgroundColor,
    );
  const light = await background();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(background).not.toBe(light);
  await page.getByLabel("Theme").selectOption("light");
  await expect.poll(background).toBe(light);
});

test("a session that expires during use returns to sign-in", async ({
  context,
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Language").selectOption("vi");
  await signInInVietnamese(page);
  await page.goto("/work-in-office/new");
  const note = page.getByLabel(/^Ghi chú/);
  await page
    .getByLabel("Bạn có làm việc tại văn phòng không?")
    .selectOption("in_office");
  await note.fill("Chưa lưu");

  await page.route("**/api/v1/**", (route) => route.abort());
  await page.getByRole("button", { exact: true, name: "Lưu bản nháp" }).click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  await expect(note).toHaveValue("Chưa lưu");
  await page.unroute("**/api/v1/**");

  await context.clearCookies({ name: "sessionid" });
  await page.getByRole("button", { exact: true, name: "Lưu bản nháp" }).click();
  await expect(page).toHaveURL("/");
  await expect(
    page.getByRole("button", { name: "Request access", exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
});

test("the next person on a shared computer inherits nothing", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Language").selectOption("vi");
  await signInInVietnamese(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "yawn-dark");
  await page.getByRole("button", { name: /^Trình đơn tài khoản/ }).click();
  await page.getByRole("button", { name: "Đăng xuất" }).click();
  await expect(page).toHaveURL("/");
  await expect(page.locator("html")).not.toHaveAttribute("data-theme");

  const employee = "e2e.employee@example.com";
  const saved: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT") saved.push(request.url());
  });
  const before = await codes(employee);
  await page.getByRole("button", { name: "Already approved? Sign in" }).click();
  await page.getByLabel("Email").fill(employee);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect.poll(() => newCode(before, employee)).toMatch(/^\d{6}$/);
  await page.getByLabel("Six-digit code").fill(await newCode(before, employee));
  await page.getByRole("button", { name: "Verify code" }).click();
  await expect(page.getByRole("link", { name: "Reports" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  expect(saved).toEqual([]);
});
