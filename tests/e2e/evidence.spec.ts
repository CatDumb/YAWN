import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

const mailDirectory = path.resolve(__dirname, "../../backend/.e2e/mail");
const api = `http://127.0.0.1:${process.env.E2E_BACKEND_PORT ?? "8100"}/api/v1`;
// 4x4 red PNG.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEUlEQVR4nGP8z4AATEhsPBwAM9EBBzDn4UwAAAAASUVORK5CYII=",
  "base64",
);

test.use({
  launchOptions: {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
    ],
  },
  viewport: { width: 375, height: 812 },
});

async function signIn(page: Page, email: string) {
  const known = new Set(await readdir(mailDirectory).catch(() => []));
  await page.goto("/");
  await page.getByRole("button", { name: "Already approved? Sign in" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send code" }).click();
  let code = "";
  await expect
    .poll(async () => {
      for (const name of await readdir(mailDirectory).catch(() => [])) {
        if (known.has(name)) continue;
        const mail = await readFile(path.join(mailDirectory, name), "utf8");
        if (mail.includes(email))
          code = mail.match(/sign-in code is (\d{6})\./)?.[1] ?? "";
      }
      return code;
    })
    .toMatch(/^\d{6}$/);
  await page.getByLabel("Six-digit code").fill(code);
  await page.getByRole("button", { name: "Verify code" }).click();
  await expect(page).toHaveURL("/dashboard");
}

async function expectLoaded(page: Page, count: number) {
  const images = page.getByRole("img", { name: /^Evidence photo/ });
  await expect(images).toHaveCount(count);
  for (const image of await images.all())
    await expect
      .poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth))
      .toBeGreaterThan(0);
}

test("evidence from a file and a webcam reaches the manager and nobody else", async ({
  browser,
  page,
}) => {
  // Watch every camera track and object URL that the page creates.
  await page.addInitScript(() => {
    const watched = { tracks: [] as MediaStreamTrack[], urls: new Set() };
    Object.assign(window, { watched });
    const devices = navigator.mediaDevices;
    const getUserMedia = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async (constraints) => {
      const stream = await getUserMedia(constraints);
      watched.tracks.push(...stream.getTracks());
      return stream;
    };
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (source: Blob) => {
      const url = create(source);
      watched.urls.add(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      watched.urls.delete(url);
      revoke(url);
    };
  });
  const watched = () =>
    page.evaluate(() => {
      const { tracks, urls } = (
        window as unknown as {
          watched: { tracks: MediaStreamTrack[]; urls: Set<string> };
        }
      ).watched;
      return {
        states: tracks.map((track) => track.readyState),
        urls: urls.size,
      };
    });

  await signIn(page, "e2e.photographer@example.com");
  await page.goto("/work-in-office/new");
  await expect(page.getByLabel("Work date")).toHaveValue(/^\d{4}-/);
  await page
    .getByLabel("Did you work in the office?")
    .selectOption("in_office");
  await page
    .getByRole("button", { name: "Add photos (saves a draft)" })
    .click();
  await expect(page).toHaveURL(/\/work-in-office\/\d+$/);
  const recordId = page.url().split("/").pop();

  await page.getByLabel(/Add a photo from a file/).setInputFiles({
    name: "private name.png",
    mimeType: "image/png",
    buffer: png,
  });
  await expect(page.getByText("Photo added.")).toBeVisible();
  await expectLoaded(page, 1);

  expect((await watched()).states).toEqual([]);
  await page.getByRole("button", { name: "Use camera" }).click();
  await page.getByRole("button", { name: "Take photo" }).click();
  await page.getByRole("button", { name: "Retake" }).click();
  await page.getByRole("button", { name: "Take photo" }).click();
  for (const name of ["Submit record", "Save draft"]) {
    await page.getByRole("button", { name }).click();
    await expect(
      page.getByText("You took a photo but have not attached it."),
    ).toBeVisible();
  }
  await expect(page).toHaveURL(/\/work-in-office\/\d+$/);
  await page.getByRole("button", { name: "Attach photo" }).click();
  await expectLoaded(page, 2);
  const { states } = await watched();
  expect(states.length).toBeGreaterThanOrEqual(2);
  expect(new Set(states)).toEqual(new Set(["ended"]));
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);

  await page.getByRole("button", { name: "Submit record" }).click();
  await expect(page).toHaveURL(/\/work-in-office\?saved=\d+/);
  await expect.poll(async () => (await watched()).urls).toBe(0);

  const managerPage = await (await browser.newContext()).newPage();
  await signIn(managerPage, "e2e.evidence-manager@example.com");
  await managerPage.goto("/approvals");
  const imageResponse = managerPage.waitForResponse(/\/evidence\/\d+\/image\//);
  await managerPage.getByRole("button", { name: "View evidence" }).click();
  await expectLoaded(managerPage, 2);
  const image = await imageResponse;
  expect(image.headers()["cache-control"]).toBe("private, no-store");
  expect(image.headers()["x-content-type-options"]).toBe("nosniff");

  const colleague = await (await browser.newContext()).newPage();
  await signIn(colleague, "e2e.evidence-colleague@example.com");
  for (const url of [
    image.url(),
    `${api}/work-in-office/${recordId}/evidence/`,
  ])
    expect((await colleague.request.get(url)).status()).toBe(404);
  await colleague.goto(`/work-in-office/${recordId}`);
  await expect(
    colleague.getByRole("alert").filter({ hasText: /\S/ }),
  ).toBeVisible();
  await expect(colleague.getByRole("img", { name: /^Evidence/ })).toHaveCount(
    0,
  );
});
