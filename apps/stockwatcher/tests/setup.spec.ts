import { expect, test } from "@playwright/test";

test("setup keeps an unfinished desk private and commits the edited layout once", async ({
  page,
}) => {
  test.setTimeout(90000);
  const charged: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/api\/(brief|chat|billing)/.test(r.url()))
      charged.push(r.url());
  });
  await page.goto("/");
  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  await page.getByRole("link", { name: "Continue as Casey" }).click();
  const intro = page.locator("#desk-prompt");
  await expect(intro).toBeVisible({ timeout: 30000 });
  const workspace = async () =>
    (await (await page.request.get("/api/workspace")).json()).data;
  await page.reload();
  await expect(intro).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".setup-example").last().click();
  if (process.env.STOCKWATCHER_E2E_AI_KEY) {
    const billing = async () => {
      const result = await page.request.get("/api/billing");
      expect(result.ok()).toBe(true);
      const { enabled, balance, ledger } = await result.json();
      expect(enabled).toBe(true);
      return { available: balance.available, held: balance.held, ledger };
    };
    const before = process.env.STOCKWATCHER_E2E_DATABASE_URL
      ? await billing()
      : null;
    const response = page.waitForResponse("**/api/desk-setup");
    await page.getByRole("button", { name: "Suggest with AI" }).click();
    expect((await response).status()).toBe(200);
    if (before) expect(await billing()).toEqual(before);
    await expect(page.locator(".desk-cell").first()).toBeVisible();
    expect((await workspace()).desk).toBeUndefined();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("button", { name: "Customize manually" }).click();
    await page.getByRole("button", { name: "Remove Morning brief" }).click();
  } else await page.getByRole("button", { name: "Preview layout" }).click();
  const count = await page.locator(".desk-cell").count();
  const move = page.getByRole("button", { name: "Move Watchlist up" });
  while (await move.isEnabled()) await move.click();
  await page.getByRole("button", { name: "Remove Alerts" }).click();
  await expect(page.locator(".desk-cell").first()).toHaveAttribute(
    "data-kind",
    "watchlist",
  );
  expect((await workspace()).desk).toBeUndefined();
  expect(
    await page
      .locator(".setup-page")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await page.getByRole("button", { name: "Save and open desk" }).click();
  await expect(page.locator(".setup-page")).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".desk-cell")).toHaveCount(count - 1);
  expect((await workspace()).deskSetup).toBe(true);
  expect(charged).toEqual([]);
  const result = await page.request.post("/api/desk-setup", {
    data: { prompt: "charts" },
    headers: { origin: "http://127.0.0.1:3290" },
  });
  expect(result.status()).toBe(409);
});
