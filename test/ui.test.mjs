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
  await button("O úroveň vyššie").click();
  await row("Hudba na NAS").waitFor();
  assert.ok(await button("O úroveň vyššie").isHidden());
});

test("plays a file and controls it", async () => {
  await files();
  await row("Filmy na NAS").click();
  await row("Big Buck Bunny").click();
  await until(() => kodi.state.playing === "smb://NAS/Video/Big Buck Bunny.mp4");
  await page.locator(".row[aria-current]", { hasText: "Big Buck Bunny" }).waitFor();
  await button("Ovládač").click();
  await page.getByRole("button", { name: "Dopredu o 30 sekúnd" }).click();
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
  await button("Vybrať zo súborov").click();
  await row("Big Buck Bunny").waitFor();
  assert.ok(await page.locator("#mini").isHidden());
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
// Each is { name, ip }, reached by its ip and by the names in "also".
async function network(kodis, others = []) {
  const at = (url) => kodis.find(({ ip, also = [] }) => [ip, ...also].includes(new URL(url).hostname));
  await page.route(/^http:\/\/(192|10)\.|\.local:/, (route) => {
    const url = route.request().url();
    return at(url) || others.includes(new URL(url).hostname) ? route.fulfill({ status: 400 }) : route.abort();
  });
  await page.routeWebSocket(/^ws:\/\/((192|10)\.|\w+\.local)/, (ws) => {
    const device = at(ws.url());
    if (!device) return void ws.close();
    const answer = (request) => {
      const reply = kodi.answer(request);
      if (request.method === "XBMC.GetInfoLabels") {
        Object.assign(reply.result, { "System.FriendlyName": device.name, "Network.IPAddress": device.ip });
      }
      return reply;
    };
    ws.onMessage((data) => {
      const request = JSON.parse(data);
      ws.send(JSON.stringify(Array.isArray(request) ? request.map(answer) : answer(request)));
    });
  });
}
const savedHost = () => page.evaluate(() => localStorage.getItem("kodifi.host"));
const device = (name) => page.locator("#found .device", { hasText: name });

test("lets the person choose even when there is only one Kodi", async () => {
  await close();
  await open({ saved: false });
  await network([{ name: "Obývačka", ip: "192.168.0.200" }], ["192.168.1.5"]);
  await button("Nájsť Kodi v sieti").click();
  await page.getByText("Našlo sa 1 zariadenie. Vyberte, kam sa pripojiť.").waitFor();
  assert.equal(await savedHost(), null);
  await device("192.168.0.200").click();
  await button("OK").waitFor();
  assert.equal(await savedHost(), "192.168.0.200");
});

test("finds every Kodi, lists each once and lets the person leave for another", async () => {
  await close();
  await open({ saved: false });
  // The first one also answers to a common name, which must not end the search.
  await network([
    { name: "Obývačka", ip: "192.168.7.20", also: ["kodi.local"] },
    { name: "Spálňa", ip: "192.168.7.150" },
    { name: "Detská izba", ip: "192.168.7.31" },
  ]);
  await button("Nájsť Kodi v sieti").click();
  await page.getByText("Našli sa 3 zariadenia. Vyberte, kam sa pripojiť.").waitFor();
  assert.equal(await page.locator("#found .device").count(), 3);
  await device("Spálňa").click();
  await page.locator("#device", { hasText: "Spálňa" }).waitFor();

  await button("Nastavenia").click();
  await button("Odpojiť sa z relácie").click();
  await page.locator("#device", { hasText: "Nepripojené" }).waitFor();
  assert.equal(await savedHost(), null);
  await page.getByText("Našli sa 3 zariadenia.").waitFor(); // it searches again by itself
  await device("Detská izba").click();
  await page.locator("#device", { hasText: "Detská izba" }).waitFor();
  await button("OK").waitFor();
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

test("shows the poster Kodi knows and nothing broken for the rest", async () => {
  await page.route("https://image.example/**", (route) => route.fulfill({
    contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="3"/>',
  }));
  kodi.state.art = { thumb: "image://video@smb%3a%2f%2fNAS%2ffilm.mkv/", poster: "image://https%3a%2f%2fimage.example%2fposter.jpg/" };
  kodi.state.playing = "smb://NAS/Video/film.mkv";
  await page.locator("#art img").waitFor();
  kodi.state.art = { thumb: "image://video@smb%3a%2f%2fNAS%2ffilm.mkv/" };
  await page.locator("#art img").waitFor({ state: "hidden" });
});

test("switches between light, dark and the look of the system", async () => {
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
  const choose = async (name) => {
    await button("Nastavenia").click();
    await page.locator(".segments label", { hasText: name }).click();
    await button("Hotovo").click();
  };
  await page.emulateMedia({ colorScheme: "light" });
  assert.equal(await theme(), "light");
  await choose("Tmavý");
  assert.equal(await theme(), "dark");
  await page.reload();
  assert.equal(await theme(), "dark");
  await choose("Podľa systému");
  assert.equal(await theme(), "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await until(async () => (await theme()) === "dark");
  await choose("Svetlý");
  assert.equal(await theme(), "light");
  await button("Nastavenia").click();
  await button("Odpojiť sa z relácie").click();
  await page.getByText("Pripojte sa ku Kodi").waitFor();
  assert.ok(await page.locator("#settings").isHidden());
});

test("the small player beside the files grows into the whole one", async () => {
  await files();
  await row("Filmy na NAS").click();
  await row("Big Buck Bunny").click();
  await page.locator("#mini-title").click();
  await button("Dopredu o 30 sekúnd").click();
  await until(() => kodi.state.time === 30);
  await page.locator("#volume").fill("25");
  await until(() => kodi.state.volume === 25);
  await button("Zmenšiť prehrávač").click();
  await button("Dopredu o 30 sekúnd").waitFor({ state: "hidden" });
  await page.waitForTimeout(500); // it is still shrinking

  // A swipe that starts on the pause button opens the player and doesn't pause.
  const box = await page.locator(".mini-bar .play").boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 20, box.y - 20, { steps: 5 });
  await page.mouse.up();
  await button("Zmenšiť prehrávač").waitFor();
  assert.equal(called("Player.PlayPause").length, 0);

  await button("Ovládač").click();
  await page.locator("#remote #player").waitFor();
  await files();
  await button("Zmenšiť prehrávač").waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.locator("#remote #player").waitFor();
});

test("an unreadable picture name does not break the connection", async () => {
  kodi.state.art = { thumb: "image://video@smb%3a%2f%2fNAS%2fp%F8%EDb%ECh.avi/" };
  kodi.state.playing = "smb://NAS/Video/film.avi";
  await page.locator("#title", { hasText: "film.avi" }).waitFor();
  await page.waitForTimeout(1300);
  assert.ok(await page.locator("#offline").isHidden());
});

test("offers to resume a file that was stopped a moment ago", async () => {
  await files();
  await row("Filmy na NAS").click();
  await row("Sintel").click();
  await page.locator("#mini-title").waitFor();
  kodi.folders["smb://NAS/Video/"].find((file) => file.label.startsWith("Sintel")).resume = { position: 600, total: 5400 };
  kodi.state.playing = null;
  await row("pozreté do 10:00").click();
  await button("Pokračovať od 10:00").waitFor();
});

test("a folder that failed to open loads by itself once Kodi is back", async () => {
  await files();
  kodi.state.silent = true;
  await row("Filmy na NAS").click();
  await page.getByText("Kodi neodpovedá.", { exact: true }).waitFor({ timeout: 35000 });
  kodi.state.silent = false;
  await row("Big Buck Bunny").waitFor();
});

test("a tap inside a sheet keeps it open and a tap beside it closes it", async () => {
  await button("Nastavenia").click();
  await page.waitForTimeout(500); // it is still rising
  const box = await page.locator("#settings").boundingBox();
  await page.mouse.click(box.x + 8, box.y + box.height / 2);
  assert.ok(await page.locator("#settings").isVisible());
  await page.mouse.click(box.x + 50, box.y - 40);
  await page.locator("#settings").waitFor({ state: "hidden" });
});

test("always shows which device it is connected to", async () => {
  await page.locator("#device", { hasText: "Obývačka" }).click();
  const info = page.locator("#settings dl");
  for (const text of ["Pripojené", "Obývačka", "192.168.1.20", "LibreELEC", "21.2"]) await info.getByText(text).waitFor();
  await button("Hotovo").click();
  kodi.state.name = "Veľmi dlhý názov prehrávača v obývacej izbe";
  await button("Nastavenia").click();
  await page.locator("#device", { hasText: "Veľmi dlhý" }).waitFor();
  await button("Hotovo").click();
  const box = await page.locator("#device").boundingBox();
  assert.ok(box.x + box.width < 390 - 44, `${box.x + box.width}`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  kodi.stop();
  await page.locator("#info-state", { hasText: "Kodi neodpovedá" }).waitFor({ state: "attached" });
});

test("the header is the same on every screen and stays when scrolling", async () => {
  const header = () => page.evaluate(() => {
    const { x, y, width, height } = document.querySelector("#top").getBoundingClientRect();
    return JSON.stringify({ x, y, width, height, device: document.querySelector("#device").textContent });
  });
  await page.locator("#device", { hasText: "Obývačka" }).waitFor();
  const remote = await header();
  await files();
  assert.equal(await header(), remote);
  await row("Hudba na NAS").click();
  await row("číslo 900").waitFor();
  await page.evaluate(() => scrollTo(0, 3000));
  assert.equal(await header(), remote);
  assert.ok(await page.locator("#up").evaluate((up) => up.getBoundingClientRect().top >= document.querySelector("#top").offsetHeight));
  await button("Nastavenia").click();
  await button("Odpojiť sa z relácie").click();
  assert.equal((await header()).split(',"device"')[0], remote.split(',"device"')[0]);
});

test("after leaving, a reload stays disconnected", async () => {
  await close();
  const address = await open({ saved: false });
  await page.getByLabel("Alebo zadajte adresu Kodi").fill(address);
  await button("Pripojiť").click();
  await button("OK").waitFor();
  await files();
  await row("Filmy na NAS").click();
  await row("Big Buck Bunny").click();
  await page.locator("#mini-title").waitFor();
  await button("Nastavenia").click();
  await button("Odpojiť sa z relácie").click();
  await page.getByText("Pripojte sa ku Kodi").waitFor();
  await page.waitForTimeout(1500);
  assert.ok(await page.locator("#offline").isHidden());
  await page.reload();
  await page.getByText("Pripojte sa ku Kodi").waitFor();
  assert.ok(await page.locator("#player").isHidden());
  assert.ok(kodi.state.playing); // the film keeps playing on the TV
});

const addons = () => button("Doplnky").click();
const archive = "plugin://plugin.video.archiv/";
const shown = () => page.locator(".row b").allTextContents();

test("an add-on opens like a folder, in its own order, and plays", async () => {
  await addons();
  await row("Filmový archív").waitFor();
  assert.deepEqual(await page.locator("#list h2").allTextContents(), ["Video", "Hudba"]);
  assert.deepEqual(await shown(), ["Filmový archív", "Rádiá", "Rádiá"]);
  await row("Filmový archív").click();
  await row("Zem spieva").waitFor();
  assert.deepEqual(await shown(), ["Hľadať", "Zem spieva", "Jánošík", "Ďalšia strana", "Účet", "Zmazať históriu", "Výpadok"]);
  assert.ok(await button("Prehrať všetko").isHidden());
  await row("Ďalšia strana").click();
  await row("Film 230").waitFor();
  assert.equal((await shown()).length, 230);
  await button("O úroveň vyššie").click();
  await row("Zem spieva").click();
  await until(() => called("Player.Open").length === 1);
  assert.equal(called("Player.Open")[0].item.file, `${archive}?film=1`);
  await page.locator("#mini-title", { hasText: "Zem spieva" }).waitFor();

  // Browsing covers the film on the TV; leaving without a choice brings it back.
  await row("Účet").click();
  await button("Áno").click();
  await row("Moje filmy").waitFor();
  assert.equal(called("GUI.SetFullscreen").length, 0);
  await button("Ovládač").click();
  await until(() => called("GUI.SetFullscreen").length === 1);
});

test("a search in an add-on is typed on the phone and its results open there", async () => {
  await addons();
  await row("Filmový archív").click();
  await row("Hľadať").click();
  await button("Zrušiť").click(); // goes back to the add-on
  await row("Zem spieva").waitFor();
  await row("Hľadať").click();
  await page.getByRole("textbox", { name: "Hľadať film" }).fill("Jánošík");
  await page.keyboard.press("Enter");
  await row("Jánošík 1").waitFor();
  assert.deepEqual(called("Input.SendText"), [{ text: "Jánošík", done: true }]);
  assert.deepEqual(called("GUI.ActivateWindow").at(-1), { window: "videos", parameters: [`${archive}?hladat`, "return"] });
  await row("Jánošík 1").click();
  await button("Pokračovať").click();
  await until(() => called("Player.Open").length === 1);
  assert.deepEqual(called("Player.Open")[0], { item: { file: `${archive}?film=5` }, options: { resume: true } });
});

test("text can be typed whenever Kodi asks, and passwords stay hidden", async () => {
  kodi.announce("Input.OnInputRequested", { type: "password", title: "Heslo", value: "stare" });
  await page.locator("#typing-text[type=password]").waitFor();
  assert.equal(await page.locator("#typing-text").inputValue(), "");
  await button("Zrušiť").click();
  await until(() => called("Input.Back").length === 1);
  kodi.announce("Input.OnInputRequested", { type: "keyboard", title: "Meno", value: "a" });
  await page.getByRole("textbox", { name: "Meno" }).waitFor();
  kodi.announce("Input.OnInputFinished", null); // typed on the TV
  await page.locator("#typing").waitFor({ state: "hidden" });
  await page.waitForTimeout(200);
  assert.equal(called("Input.Back").length + called("Input.SendText").length, 1);
});

test("messages and questions from an add-on are answered on the phone", async () => {
  await addons();
  await row("Filmový archív").click();
  await row("Výpadok").click();
  await page.getByText("Chyba pri pripojení").waitFor();
  await page.locator("#question").getByRole("button", { name: "OK" }).click();
  await page.getByText("Doplnok sa nepodarilo otvoriť.").waitFor();
  assert.ok(await page.locator("#question").isHidden());
  await button("O úroveň vyššie").click();
  await row("Účet").click();
  await page.getByText("Prihlásiť sa?").waitFor();
  assert.deepEqual(await page.locator("#question button").allTextContents(), ["Áno", "Nie"]);
  await button("Áno").click();
  await row("Moje filmy").waitFor();
  assert.equal(called("Input.Right").length, 1);
  await button("O úroveň vyššie").click();
  await row("Zmazať históriu").click();
  await until(() => called("GUI.ActivateWindow").at(-1).parameters[0] === `${archive}?zmazat`);
  await until(() => called("GUI.ActivateWindow").at(-1).parameters[0] === archive);
  await row("Zem spieva").waitFor();
  assert.equal(called("Player.Open").length, 0);
});

test("a message during a film doesn't break the connection", async () => {
  await files();
  await row("Filmy na NAS").first().click();
  await row("Big Buck Bunny").click();
  await page.locator("#mini-title").waitFor();
  await addons();
  await row("Filmový archív").click();
  await row("Výpadok").click();
  await page.locator("#question").getByRole("button", { name: "OK" }).click();
  await page.getByText("Doplnok sa nepodarilo otvoriť.").waitFor();
  assert.ok(await page.locator("#offline").isHidden());
  assert.ok(!called("Files.GetDirectory").some(({ directory }) => directory.startsWith("plugin:")));
});

test("a connection that Kodi doesn't close is replaced", async () => {
  await page.evaluate(() => { socket.close = () => {}; }); // Safari with a silent Kodi
  kodi.state.silent = true;
  await page.locator("#offline").waitFor({ timeout: 12000 });
  kodi.state.silent = false;
  await page.locator("#offline").waitFor({ state: "hidden" });
  await button("Dole").click();
  await until(() => called("Input.Down").length === 1);
});

test("files are split into connected disks and the network", async () => {
  await files();
  await row("KINGSTON").waitFor();
  assert.deepEqual(await page.locator("#list h2").allTextContents(), ["Pripojené k telke", "V sieti"]);
  assert.deepEqual(await shown(), ["KINGSTON", "Filmy na NAS", "Starý počítač", "Hudba na NAS", "Celý NAS", "Mediálne servery (UPnP/DLNA)"]);
  await row("KINGSTON").click();
  await row("Pláž.jpg").waitFor();
  assert.deepEqual(await shown(), ["Fotky z dovolenky", "Dovolenka 2025.mp4", "Dovolenka 2026.mp4", "Pesnička.mp3", "Pláž.jpg"]);
  await button("Prehrať všetko").click();
  await until(() => called("Player.Open").length === 1);
  assert.deepEqual(called("Playlist.Add")[0].item.map(({ file }) => file), ["/media/KINGSTON/Dovolenka 2025.mp4", "/media/KINGSTON/Dovolenka 2026.mp4"]);
  await row("Pesnička.mp3").click();
  await until(() => called("Player.Open").length === 2);
  assert.equal(called("Playlist.Clear")[1].playlistid, 0);
  await row("Fotky z dovolenky").click();
  await row("Hory.jpg").waitFor();

  await button("O úroveň vyššie").click();
  await row("Pláž.jpg").waitFor();
  kodi.state.disks = []; // unplugged
  await button("O úroveň vyššie").click();
  await page.getByText("Nič nie je pripojené.").waitFor();
  assert.ok(await row("KINGSTON").isHidden());
});

test("an add-on that fails can be tried again", async () => {
  await addons();
  await row("Rádiá").last().click();
  await page.getByText("Doplnok sa nepodarilo otvoriť.").waitFor();
  assert.deepEqual(called("GUI.ActivateWindow")[0], { window: "music", parameters: ["plugin://plugin.audio.radio/?content_type=audio", "return"] });
  kodi.folders["plugin://plugin.audio.radio/?content_type=audio"] = [{ file: "http://radio/", label: "Rádio", filetype: "file" }];
  await button("Skúsiť znova").click();
  await row("Rádio").click();
  await until(() => called("Player.Open").length === 1);
});

test("files and add-ons each keep their place", async () => {
  await files();
  await row("Filmy na NAS").click();
  await row("Seriály").click();
  await row("Časť 1.mkv").waitFor();
  await addons();
  await row("Filmový archív").click();
  await row("Zem spieva").waitFor();
  await files();
  await row("Časť 1.mkv").waitFor();
  await button("O úroveň vyššie").click();
  await row("Big Buck Bunny").waitFor();
  await button("O úroveň vyššie").click();
  await row("Hudba na NAS").waitFor();
  assert.ok(await button("O úroveň vyššie").isHidden());
  await addons();
  await row("Zem spieva").waitFor();
  await page.reload(); // an add-on doesn't open on the TV by itself
  const windows = called("GUI.ActivateWindow").length;
  await addons();
  await row("Filmový archív").waitFor();
  assert.equal(called("GUI.ActivateWindow").length, windows);
});

test("a slow folder doesn't break the connection", async () => {
  await files();
  kodi.state.slow = 11000; // longer than the page waits for the player
  await row("Filmy na NAS").click();
  await page.waitForTimeout(9500);
  assert.ok(await page.locator("#offline").isHidden());
  await row("Big Buck Bunny").waitFor();
  assert.equal(called("Files.GetDirectory").filter(({ directory }) => directory.startsWith("smb:")).length, 1);
});

// Chrome moves in the history on a swipe too. A home screen icon starts without the blank page before.
const likeFromIcon = async () => (await page.context().newCDPSession(page)).send("Page.resetNavigationHistory");

async function swipe(fromX, toX, fromY = 400, toY = fromY) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  await touch("touchStart", fromX, fromY);
  for (let i = 1; i <= 8; i++) await touch("touchMove", fromX + ((toX - fromX) * i) / 8, fromY + ((toY - fromY) * i) / 8);
  await touch("touchEnd");
  await page.waitForTimeout(200);
}

test("a swipe has no browser history to move in, also after leaving the device", async () => {
  await likeFromIcon();
  const before = await page.evaluate(() => history.length);
  await files();
  await row("Filmy na NAS").click();
  await row("Seriály").click();
  await row("Časť 1.mkv").waitFor();
  await addons();
  await row("Filmový archív").waitFor();
  await files();
  await button("O úroveň vyššie").click();
  await row("Big Buck Bunny").waitFor();
  await button("Nastavenia").click();
  await button("Odpojiť sa z relácie").click();
  await page.getByText("Pripojte sa ku Kodi").waitFor();
  assert.equal(await page.evaluate(() => history.length), before);
  await swipe(5, 300);
  await swipe(300, 5);
  assert.equal(await page.evaluate(() => document.body.dataset.view), "connect");
});

test("a swipe to the right in the files opens the folder above", async () => {
  await likeFromIcon();
  await files();
  await row("Filmy na NAS").click();
  await row("Seriály").click();
  await row("Časť 1.mkv").waitFor();
  await swipe(300, 60);
  await swipe(100, 160, 500, 200);
  assert.equal(await page.locator("#folder").textContent(), "Seriály");
  await swipe(60, 300);
  await row("Big Buck Bunny").waitFor();
  assert.equal(kodi.state.playing, null);
  await swipe(60, 300);
  await row("Hudba na NAS").waitFor();
  await swipe(60, 300);
  assert.equal(await page.locator("#folder").textContent(), "Súbory");
});

test("the settings open without a frame around a theme that isn't chosen", async () => {
  const framed = () => page.locator(".segments label").evaluateAll((labels) =>
    labels.filter((label) => getComputedStyle(label).outlineStyle !== "none").map((label) => label.textContent));
  await button("Nastavenia").focus();
  await page.keyboard.press("Enter"); // Chrome shows the frame only to a keyboard, Safari always
  await page.locator("#settings[open]").waitFor();
  assert.deepEqual(await framed(), []);
  assert.equal(await page.locator("#settings").evaluate((dialog) => getComputedStyle(dialog).outlineStyle), "none");
  await page.keyboard.press("Tab"); // a keyboard still sees where it is, on the chosen one
  assert.deepEqual(await framed(), ["Podľa systému"]);
});
