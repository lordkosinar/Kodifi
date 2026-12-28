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

async function open({ saved = true, ...options } = {}) {
  kodi = createMock(options);
  await new Promise((resolve) => kodi.server.listen(0, resolve));
  page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "sk" });
  page.setDefaultTimeout(8000);
  errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const address = `localhost:${kodi.server.address().port}`;
  if (saved) await page.addInitScript((host) => localStorage.setItem("kodifi.host", host), address);
  await page.goto(`http://${address}/`);
  if (saved) await until(() => kodi.calls.some(([m]) => m === "Files.GetSources"));
  return address;
}
beforeEach(() => open());
async function close() {
  await page.close();
  kodi.stop();
}
afterEach(async () => {
  await close();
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
  await page.locator("#player-title").click();
  await page.locator(".transport [data-act=forward]").click();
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
  await button("Zbaliť prehrávač").click();
  await button("Zastaviť").waitFor({ state: "hidden" });
  await page.locator("#player-title").click();
  await button("Zastaviť").click();
  await page.locator("#player").waitFor({ state: "hidden" }); // nothing to control among the files
  await button("Ovládač").click();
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
  kodi.stop();
  await page.locator("#offline").waitFor();
});

test("explains how to add a share when Kodi has none", async () => {
  await close();
  await open({ sources: false });
  await files();
  await page.getByText("Kodi zatiaľ nemá pridané žiadne zdieľané priečinky.").waitFor();
});

test("connects to a typed address and remembers it", async () => {
  await close();
  const address = await open({ saved: false });
  await page.getByLabel("Alebo zadajte adresu Kodi").fill("localhost:1");
  await button("Pripojiť").click();
  await page.getByText("Na adrese localhost:1 sa Kodi neozvalo.").waitFor();
  await page.getByLabel("Alebo zadajte adresu Kodi").fill(`http://${address}/`);
  await button("Pripojiť").click();
  await button("OK").waitFor();
  await page.reload();
  await button("OK").click();
  await until(() => called("Input.Select").length === 1);
});

// Stands in for a home network: only the given addresses answer on Kodi's port.
async function network(kodis, others = []) {
  await page.route(/^http:\/\/(192|10)\.|\.local:/, (route) => {
    const { hostname } = new URL(route.request().url());
    return [...kodis, ...others].includes(hostname) ? route.fulfill({ status: 400 }) : route.abort();
  });
  await page.routeWebSocket(/^ws:\/\/(192|10)\./, (ws) => {
    if (!kodis.includes(new URL(ws.url()).hostname)) return void ws.close();
    ws.onMessage((data) => {
      const request = JSON.parse(data);
      ws.send(JSON.stringify(Array.isArray(request) ? request.map(kodi.answer) : kodi.answer(request)));
    });
  });
}

test("finds the only Kodi in the network and connects", async () => {
  await close();
  await open({ saved: false });
  await network(["192.168.0.200"], ["192.168.1.5"]);
  await button("Nájsť Kodi v sieti").click();
  await button("OK").waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem("kodifi.host")), "192.168.0.200");
});

test("lets the person choose between several Kodis", async () => {
  await close();
  await open({ saved: false });
  await network(["192.168.1.20", "192.168.1.150"]);
  await button("Nájsť Kodi v sieti").click();
  await button("Obývačka (192.168.1.150)").click();
  await button("OK").waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem("kodifi.host")), "192.168.1.150");
});

test("on the http address, only Chrome is told to use another browser", async () => {
  const origin = `http://localhost:${kodi.server.address().port}`;
  const safari = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1";
  for (const [userAgent, visible] of [[undefined, true], [safari, false]]) {
    const context = await browser.newContext({ userAgent });
    const other = await context.newPage();
    await other.route("http://kodifi.test/**", async (route) => {
      await route.fulfill({ response: await route.fetch({ url: origin + new URL(route.request().url()).pathname }) });
    });
    await other.goto("http://kodifi.test/");
    await other.getByText("Pripojte sa ku Kodi").waitFor();
    assert.equal(await other.locator("#wrong-browser").isVisible(), visible);
    await context.close();
  }
});

test("a swipe opens and closes the player without pressing anything", async () => {
  await files();
  await row("Filmy na NAS").click();
  await row("Big Buck Bunny").click();
  const pause = page.locator(".when-closed [data-act=toggle]");
  await pause.waitFor();
  const drag = async (from, distance) => {
    const box = await from.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + distance, { steps: 5 });
    await page.mouse.up();
  };
  await drag(pause, -30);
  await page.locator("#player.open").waitFor();
  await page.waitForTimeout(600);
  await drag(page.locator("#disc"), 40);
  await page.locator("#player:not(.open)").waitFor();
  assert.equal(called("Player.PlayPause").length, 0);
});
