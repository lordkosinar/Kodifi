// Drives the real page in Chrome against the pretend Kodi.
import assert from "node:assert/strict";
import { after, before, beforeEach, afterEach, test } from "node:test";
import { chromium } from "playwright-core";
import { createMock } from "./mock-kodi.mjs";

let browser, kodi, page, errors;

before(async () => {
  browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
});
after(() => browser.close());

async function open(options) {
  kodi = createMock(options);
  await new Promise((resolve) => kodi.server.listen(0, resolve));
  page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "sk" });
  errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://localhost:${kodi.server.address().port}/`);
}
beforeEach(() => open());
afterEach(async () => {
  await page.close();
  kodi.server.closeAllConnections();
  kodi.server.close();
  assert.deepEqual(errors, []);
});

const row = (name) => page.locator(".row", { hasText: name });
const button = (name) => page.getByRole("button", { name, exact: true });
const files = () => button("Súbory").click();
async function until(check) {
  for (let i = 0; i < 60; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`not reached: ${check}`);
}
const called = (method) => kodi.calls.filter(([m]) => m === method).map(([, params]) => params);

test("arrows and keys reach Kodi", async () => {
  for (const name of ["Hore", "Dole", "Doľava", "Doprava", "OK", "Späť", "Domov", "Ponuka"]) await button(name).click();
  await until(() => called("Input.ContextMenu").length === 1);
  assert.deepEqual(kodi.calls.map(([m]) => m).filter((m) => m.startsWith("Input")).sort(),
    ["Back", "ContextMenu", "Down", "Home", "Left", "Right", "Select", "Up"].map((k) => `Input.${k}`));
});

test("holding an arrow repeats it and stops on release", async () => {
  await button("Dole").hover();
  await page.mouse.down();
  await page.waitForTimeout(900);
  await page.mouse.up();
  await page.waitForTimeout(100);
  const count = called("Input.Down").length;
  assert.ok(count >= 2, `${count}`);
  await page.waitForTimeout(400);
  assert.equal(called("Input.Down").length, count);
  await button("Dole").click();
  await until(() => called("Input.Down").length === count + 1);
});

test("browses folders, goes back and keeps the place after a reload", async () => {
  await files();
  await row("Filmy na NAS").click();
  await row("Seriály").click();
  await row("Časť 1.mkv").waitFor();
  assert.deepEqual((await page.locator(".row b").allTextContents()).slice(0, 3), ["Časť 1.mkv", "Časť 2.mkv", "Časť 3.mkv"]);
  await page.locator("#filter").fill("cast 12");
  assert.equal(await page.locator(".row").count(), 1);
  await page.reload();
  await files();
  await row("Časť 24.mkv").waitFor();
  await button("O úroveň vyššie").click();
  await row("Domáce videá").waitFor();
  await page.goBack();
  await row("Hudba na NAS").waitFor();
  assert.ok(await button("O úroveň vyššie").isHidden());
});

test("plays a file and controls it", async () => {
  await files();
  await row("Filmy na NAS").click();
  await row("Big Buck Bunny").click();
  await until(() => kodi.state.playing === "smb://NAS/Video/Big Buck Bunny.mp4");
  await page.locator(".row[aria-current]", { hasText: "Big Buck Bunny" }).waitFor();
  await page.locator("#mini-title").click();
  await button("Dopredu o 30 sekúnd").click();
  await until(() => kodi.state.time === 30);
  await button("Pozastaviť").click();
  await button("Prehrať").waitFor();
  assert.equal(kodi.state.speed, 0);
  await page.locator("#seek").fill("500");
  await until(() => kodi.state.time === 2700);
  await page.locator("#volume").fill("25");
  await until(() => kodi.state.volume === 25);
  await button("Stlmiť zvuk").click();
  await until(() => kodi.state.muted);
  await page.locator("#subs").selectOption("-1");
  await until(() => !kodi.state.subOn);
  await page.locator("#subs").selectOption("1");
  await until(() => kodi.state.subOn && kodi.state.sub === 1);
  await page.locator("#audio").selectOption("1");
  await until(() => kodi.state.audio === 1);
  await button("Zastaviť").click();
  await page.getByText("Nič sa neprehráva").waitFor();
});

test("offers to resume a partly watched file", async () => {
  await files();
  await row("Filmy na NAS").click();
  await row("Obchod na korze").click();
  await button("Zrušiť").click();
  assert.equal(kodi.state.playing, null);
  await row("Obchod na korze").click();
  await button("Pokračovať od 43:10").click();
  await until(() => kodi.state.time === 2590);
  await row("Obchod na korze").click();
  await button("Prehrať od začiatku").click();
  await until(() => kodi.state.time === 0);
});

test("a song starts its whole folder, even a very long one", async () => {
  await files();
  await row("Hudba na NAS").click();
  await page.locator("#filter").fill("číslo 700");
  await row("číslo 700").click();
  await until(() => kodi.state.playing?.endsWith("číslo 700.flac"));
  assert.equal(kodi.state.playlist.length, 900);
  assert.ok(called("Playlist.Add").length > 1);
  await button("Ovládač").click();
  await button("Nasledujúce").click();
  await until(() => kodi.state.playing.endsWith("číslo 701.flac"));
});

test("explains an unreachable share, an empty folder and a lost Kodi", async () => {
  await files();
  await row("Starý počítač").click();
  await page.getByText("Kodi tento priečinok neotvorilo.").waitFor();
  await button("O úroveň vyššie").click();
  await row("Filmy na NAS").click();
  await row("Domáce videá").click();
  await page.getByText("Priečinok je prázdny.").waitFor();
  kodi.server.closeAllConnections();
  kodi.server.close();
  await page.locator("#offline").waitFor();
});

test("explains how to add a share when Kodi has none", async () => {
  await page.close();
  kodi.server.closeAllConnections();
  kodi.server.close();
  await open({ sources: false });
  await files();
  await page.getByText("Kodi zatiaľ nemá pridané žiadne zdieľané priečinky.").waitFor();
});
