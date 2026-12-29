"use strict";

const $ = (id) => document.getElementById(id);

/* ---------- Kodi JSON-RPC over its WebSocket ---------- */

class KodiError extends Error {}

const PORT = 9090;
let socket = null; // the open connection, or null
let rpcId = 0;
const pending = new Map(); // first request id of a batch -> { resolve, reject, timer }

const withPort = (host) => (/:\d+$/.test(host) ? host : `${host}:${PORT}`);

// Opens a connection and resolves once Kodi accepts it.
function openSocket(host, timeout) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${withPort(host)}/jsonrpc`); // throws where the browser forbids it
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("timeout")); // Safari can take long to report the close
    }, timeout);
    ws.onopen = () => {
      clearTimeout(timer);
      ws.onclose = null;
      resolve(ws);
    };
    ws.onclose = () => {
      clearTimeout(timer);
      reject(new Error("closed"));
    };
  });
}

// Sends one or more [method, params] calls in a single request and resolves to
// their responses in the same order.
function send(calls, timeout) {
  const batch = calls.map(([method, params]) => ({ jsonrpc: "2.0", id: ++rpcId, method, params }));
  const key = batch[0].id;
  return new Promise((resolve, reject) => {
    if (!socket) throw new Error("not connected");
    const timer = setTimeout(() => {
      pending.delete(key);
      reject(new Error("timeout"));
    }, timeout);
    pending.set(key, { timer, reject, resolve: (replies) => resolve(batch.map((c) => replies.find((r) => r.id === c.id))) });
    socket.send(JSON.stringify(batch));
  });
}

function receive({ data }) {
  const message = JSON.parse(data);
  if (!Array.isArray(message)) {
    if (message.method === "Input.OnInputRequested") askForText(message.params.data);
    if (message.method === "Input.OnInputFinished") stopAsking();
    refreshSoon(); // Kodi announces changes on its own, such as a new file starting
    return;
  }
  const key = Math.min(...message.map((reply) => reply.id));
  const request = pending.get(key);
  if (!request) return;
  pending.delete(key);
  clearTimeout(request.timer);
  request.resolve(message);
}

async function rpc(method, params = {}, timeout = 10000) {
  const [reply] = await send([[method, params]], timeout);
  if (!reply || reply.error) throw new KodiError(reply?.error?.message ?? "Kodi neodpovedalo");
  return reply.result;
}

// Runs a user action: reports a failure, then refreshes the player state.
async function act(task) {
  try {
    await task();
  } catch (error) {
    toast(error instanceof KodiError ? "Kodi túto akciu odmietlo." : "Kodi neodpovedá.");
  }
  refreshSoon();
}

/* ---------- Helpers ---------- */

let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 3500);
}

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

function setIcon(button, name) {
  button.querySelector("use").setAttribute("href", `#i-${name}`);
}

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

const toSeconds = (t) => (t ? t.hours * 3600 + t.minutes * 60 + t.seconds : 0);

function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const pad = (n) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

function fileSize(bytes) {
  if (!(bytes > 0)) return "";
  const units = ["B", "kB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** i).toLocaleString("sk", { maximumFractionDigits: i > 2 ? 1 : 0 })} ${units[i]}`;
}

const baseName = (path) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
// Kodi's own marks for bold or coloured text, which add-ons like to use.
const unmarked = (text) => text.replace(/\[CR\]/gi, " ")
  .replace(/\[\/?(?:B|I|LIGHT|UPPERCASE|LOWERCASE|CAPITALIZE|TABS|COLOR)(?: [^\]]*)?\]/gi, "").trim();
const plain = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function setRange(input, value) {
  input.value = value;
  input.style.setProperty("--fill", `${(input.value / input.max) * 100}%`);
}

/* ---------- Player state ---------- */

const PLAYER_PROPS = ["speed", "time", "totaltime", "canseek", "audiostreams", "currentaudiostream",
  "subtitles", "currentsubtitle", "subtitleenabled"];
const ITEM_PROPS = ["title", "artist", "showtitle", "season", "episode", "file", "art", "thumbnail"];

let player = null; // { id, type, total, file, canSeek } while something plays
let seeking = false;
let volumeHeldUntil = 0;
let refreshTimer;
let refreshing = false;
let refreshAgain = false;
let foldersLoading = 0; // Kodi answers nothing else until it has read a folder

function refreshSoon() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, 250);
}

async function refresh() {
  if (!socket) return;
  if (refreshing) {
    refreshAgain = true;
    return;
  }
  clearTimeout(refreshTimer);
  if (foldersLoading) {
    refreshTimer = setTimeout(refresh, 1000);
    return;
  }
  refreshing = true;
  const asked = socket;
  try {
    const [players, app] = await send([
      ["Player.GetActivePlayers", {}],
      ["Application.GetProperties", { properties: ["volume", "muted"] }],
    ], 8000);
    if (app?.result) showVolume(app.result);

    const active = players?.result ?? [];
    const current = ["video", "audio", "picture"].map((t) => active.find((p) => p.type === t)).find(Boolean);
    if (current) {
      const [props, item] = await send([
        ["Player.GetProperties", { playerid: current.playerid, properties: PLAYER_PROPS }],
        ["Player.GetItem", { playerid: current.playerid, properties: ITEM_PROPS }],
      ], 8000);
      // Playback can end between the two requests; the next refresh settles it.
      if (props?.result && item?.result) showPlayer(current, props.result, item.result.item);
    } else {
      showIdle();
    }
    if (Date.now() < watchUntil || $("question").open) showDialog(await onScreen());
  } catch {
    // Silent for too long, so start a new connection. A newer one stays.
    if (socket === asked && !foldersLoading) loseSocket();
  }
  refreshing = false;
  const delay = refreshAgain ? 100 : 1000;
  refreshAgain = false;
  if (!document.hidden) refreshTimer = setTimeout(refresh, delay);
}

function showIdle() {
  if (player) refreshWatched(player.file);
  player = null;
  $("player").classList.add("idle");
  $("mini").hidden = true;
  openMini(false);
  markPlaying();
}

// Kodi keeps the web address of the pictures it downloaded for films, shows and albums
// in its library. Other pictures are inside Kodi, where this page can't reach them.
function artwork({ art = {}, thumbnail }) {
  const addresses = [art.poster, art["season.poster"], art["tvshow.poster"], art["album.thumb"], art.thumb, thumbnail]
    .filter(Boolean)
    .map((image) => {
      try {
        return decodeURIComponent(image.replace(/^image:\/\//, "").replace(/\/$/, ""));
      } catch {
        return ""; // a name in an old encoding
      }
    });
  return addresses.find((address) => /^https?:/.test(address)) ?? "";
}

function showArt(item, type) {
  const image = $("art").querySelector("img");
  setIcon($("art"), { audio: "music", picture: "picture" }[type] ?? "video");
  const address = artwork(item);
  if (image.dataset.address === address) return;
  image.dataset.address = address;
  image.hidden = true; // until it loads
  if (address) image.src = address;
  else image.removeAttribute("src");
}
$("art").querySelector("img").addEventListener("load", ({ target }) => { target.hidden = false; });

// Kodi often doesn't know the name of a film from an add-on, so the one in the list is kept.
const PLAYED_KEY = "kodifi.played";
let played = JSON.parse(localStorage.getItem(PLAYED_KEY)) ?? {};
function rememberPlayed(items) {
  played = Object.fromEntries(items.filter(({ path }) => isAddon(path)).map(({ path, label }) => [path, label]));
  localStorage.setItem(PLAYED_KEY, JSON.stringify(played));
}

function describe(item) {
  const file = item.file ?? "";
  const title = unmarked(item.title || item.label || "") || played[file] || (isAddon(file) ? "" : baseName(file)) || "Bez názvu";
  if (item.showtitle) {
    const number = item.season > 0 && item.episode > 0 ? `, ${item.season}. séria, ${item.episode}. časť` : "";
    return [title, item.showtitle + number];
  }
  return [title, (item.artist ?? []).join(", ")];
}

function showPlayer(current, props, item) {
  const total = toSeconds(props.totaltime);
  if (player && player.file !== item.file) refreshWatched(player.file);
  player = { id: current.playerid, type: current.type, total, file: item.file, canSeek: props.canseek && total > 0 };

  const [title, subtitle] = describe(item);
  const playing = props.speed !== 0;
  $("player").classList.remove("idle");
  $("title").textContent = title;
  $("subtitle").textContent = subtitle;
  $("mini-title").lastElementChild.textContent = title;
  $("mini").hidden = false;
  showArt(item, current.type);

  for (const button of document.querySelectorAll("[data-act=toggle]")) {
    setIcon(button, playing ? "pause" : "play");
    button.setAttribute("aria-label", playing ? "Pozastaviť" : "Prehrať");
  }

  $("progress").hidden = !total;
  $("seek").disabled = !player.canSeek;
  for (const button of document.querySelectorAll("[data-act=rewind], [data-act=forward]")) button.disabled = !player.canSeek;
  if (total && !seeking) {
    const elapsed = toSeconds(props.time);
    setRange($("seek"), (elapsed / total) * 1000);
    $("elapsed").textContent = clock(elapsed);
    $("total").textContent = clock(total);
  }

  const audio = props.audiostreams ?? [];
  $("audio-wrap").hidden = audio.length < 2;
  fillTracks($("audio"), audio, props.currentaudiostream?.index);

  const subs = props.subtitles ?? [];
  $("subs-wrap").hidden = !subs.length;
  fillTracks($("subs"), [{ index: -1, name: "Vypnuté" }, ...subs],
    props.subtitleenabled ? props.currentsubtitle?.index : -1);

  markPlaying();
}

const languages = new Intl.DisplayNames(["sk"], { type: "language", fallback: "none" });
function trackName(track) {
  let language;
  try {
    language = track.language && languages.of(track.language);
  } catch { /* Kodi can report codes that are not valid language tags. */ }
  return [language || track.language, track.name].filter(Boolean).join(" – ") || `Stopa ${track.index + 1}`;
}

function fillTracks(select, tracks, selected) {
  const names = tracks.map(trackName);
  const key = JSON.stringify([tracks.map((t) => t.index), names]);
  if (select.dataset.key !== key) {
    select.dataset.key = key;
    select.replaceChildren(...tracks.map((t, i) => new Option(names[i], t.index)));
    select.blur(); // a list left open belongs to the previous file
  }
  if (document.activeElement !== select) select.value = String(selected ?? -1); // leave an open list alone
}

function showVolume({ volume, muted }) {
  $("mute").setAttribute("aria-pressed", muted);
  setIcon($("mute"), muted ? "muted" : "sound");
  if (Date.now() >= volumeHeldUntil) setVolume(volume);
}

function setVolume(volume) {
  setRange($("volume"), volume);
  $("volume-value").textContent = volume;
}

/* ---------- Remote controls ---------- */

const PLAYER_ACTIONS = {
  toggle: (playerid) => rpc("Player.PlayPause", { playerid }),
  stop: (playerid) => rpc("Player.Stop", { playerid }),
  prev: (playerid) => rpc("Player.GoTo", { playerid, to: "previous" }),
  next: (playerid) => rpc("Player.GoTo", { playerid, to: "next" }),
  rewind: (playerid) => rpc("Player.Seek", { playerid, value: { seconds: -30 } }),
  forward: (playerid) => rpc("Player.Seek", { playerid, value: { seconds: 30 } }),
};

for (const button of document.querySelectorAll("[data-act]")) {
  button.addEventListener("click", () => {
    if (player) act(() => PLAYER_ACTIONS[button.dataset.act](player.id));
  });
}

function pressKey(key) {
  if (key !== "Menu") return rpc(`Input.${key}`);
  // During a video the useful menu is the on-screen display.
  return rpc(player?.type === "video" ? "Input.ShowOSD" : "Input.ContextMenu");
}

for (const button of document.querySelectorAll("[data-key]")) {
  const { key } = button.dataset;
  const repeats = ["Up", "Down", "Left", "Right"].includes(key);
  let timer;
  let held = false;
  button.addEventListener("click", () => {
    if (held) held = false;
    else act(() => pressKey(key));
  });
  if (!repeats) continue;
  button.addEventListener("contextmenu", (event) => event.preventDefault());
  button.addEventListener("pointerdown", () => {
    held = false;
    const repeat = async () => {
      held = true;
      const next = timer;
      try {
        await pressKey(key);
      } catch {
        return;
      }
      if (timer === next) timer = setTimeout(repeat, 120);
    };
    timer = setTimeout(repeat, 450);
  });
  for (const type of ["pointerup", "pointerleave", "pointercancel"]) {
    button.addEventListener(type, () => {
      clearTimeout(timer);
      timer = undefined;
      // The click that ends a long press comes right after this; forget it then.
      setTimeout(() => { held = false; }, 300);
    });
  }
}

$("seek").addEventListener("input", () => {
  seeking = true;
  setRange($("seek"), $("seek").value);
  if (player) $("elapsed").textContent = clock(($("seek").value / 1000) * player.total);
});
$("seek").addEventListener("change", async () => {
  if (player) {
    const { id } = player;
    await act(() => rpc("Player.Seek", { playerid: id, value: { percentage: $("seek").value / 10 } }));
  }
  seeking = false;
});

// A drag that ends without a change must not hold the slider for good.
for (const type of ["pointerup", "pointercancel", "touchend", "touchcancel"]) {
  $("seek").addEventListener(type, () => setTimeout(() => { seeking = false; }, 1000));
}

// Dragging sends one volume change at a time and always ends on the last value.
let volumeSending = false;
$("volume").addEventListener("input", async () => {
  volumeHeldUntil = Date.now() + 1500;
  setVolume($("volume").value);
  if (volumeSending) return;
  volumeSending = true;
  let sent;
  await act(async () => {
    while (sent !== $("volume").value) {
      sent = $("volume").value;
      await rpc("Application.SetVolume", { volume: Number(sent) });
    }
  });
  volumeSending = false;
});
$("mute").addEventListener("click", () => act(() => rpc("Application.SetMute", { mute: "toggle" })));

$("audio").addEventListener("change", ({ target }) => {
  target.blur();
  if (player) act(() => rpc("Player.SetAudioStream", { playerid: player.id, stream: Number(target.value) }));
});
$("subs").addEventListener("change", ({ target }) => {
  target.blur();
  if (!player) return;
  const index = Number(target.value);
  act(() => rpc("Player.SetSubtitle", index < 0
    ? { playerid: player.id, subtitle: "off" }
    : { playerid: player.id, subtitle: index, enable: true }));
});

/* ---------- Typing for the TV ---------- */

let typingCancelled = false;
const TYPING = { keyboard: "text", password: "text", number: "numeric", numericpassword: "numeric" };

// Kodi opened a keyboard on the TV, so offer the one on the phone.
function askForText({ type, title, value }) {
  if (!TYPING[type]) return; // dates and times are easier with the arrows
  const secret = type.endsWith("password");
  $("typing-title").textContent = unmarked(title ?? "") || "Napíšte text";
  $("typing-text").type = secret ? "password" : "text";
  $("typing-text").inputMode = TYPING[type];
  $("typing-text").value = secret ? "" : value ?? "";
  $("typing").returnValue = "";
  $("typing").onclose = () => {
    const text = $("typing-text").value;
    $("typing-text").value = "";
    typingCancelled = $("typing").returnValue !== "send";
    act(() => (!typingCancelled ? rpc("Input.SendText", { text, done: true }) : rpc("Input.Back")));
  };
  if (!$("typing").open) $("typing").showModal();
}

// The text was entered or cancelled on the TV.
function stopAsking() {
  $("typing").onclose = null;
  $("typing").close();
}

/* ---------- Files ---------- */

const MEDIA = [["video", "Video", "video"], ["music", "Hudba", "audio"], ["pictures", "Obrázky", "image"]];
const ICONS = { video: "video", music: "music", pictures: "picture" };
const MIXED = "mixed"; // a place with all of them, such as a USB stick
const ROOT = { tab: "files", path: "", label: "Súbory", media: "", depth: 0 };
const ADDONS = { tab: "addons", path: "addons", label: "Doplnky", media: "", depth: 0 };

let place = ROOT;
const opened = { files: ROOT, addons: ADDONS }; // the folder each tab was left in
let entries = [];
let loadToken = 0;
let loadFailed = false;
const visited = new Map(); // folder key -> { entries, scroll }, used when going back

function forgetPlaces() {
  visited.clear();
  opened.files = ROOT;
  opened.addons = ADDONS;
  history.replaceState(ROOT, "");
}

const isAddon = (path) => path.startsWith("plugin://");
const placeKey = (p) => `${p.media}|${p.path}`;

// Paths without a protocol are on the device itself or on a disk connected to it.
function isLocal(path) {
  if (path.startsWith("multipath://")) return isLocal(decodeURIComponent(path.slice(12).split("/")[0]));
  return !path.startsWith("\\\\") && (!/^[a-z][\w+.-]*:\/\//i.test(path) || /^(file|special):/i.test(path));
}

async function loadSources() {
  const kinds = [...MEDIA, [MIXED, ""]];
  const replies = await send([
    ...kinds.map(([media]) => ["Files.GetSources", { media: media === MIXED ? "files" : media }]),
    ["Files.GetDirectory", { directory: "sources://video/", media: "video" }], // also has the connected disks
  ], 10000);
  const items = [];
  const add = (path, label, media, extra) => items.push({ path, label, media, folder: true, ...extra });
  const known = (path) => items.some((item) => item.path === path);
  for (const [i, [media, detail]] of kinds.entries()) {
    for (const { file, label } of replies[i]?.result?.sources ?? []) {
      if (media !== MIXED || !known(file)) add(file, label, media, { detail });
    }
  }
  const disks = (replies.at(-1)?.result?.files ?? []).filter(({ file }) => !known(file));
  for (const { file, label } of disks) add(file, label || baseName(file), MIXED, { icon: "disk" });

  const local = items.filter(({ path }) => isLocal(path));
  const shared = items.filter(({ path }) => !isLocal(path));
  return [{
    name: "Pripojené k telke",
    items: [...local.filter(({ icon }) => icon), ...local.filter(({ icon }) => !icon)],
    note: local.length ? null : ["Nič nie je pripojené.", "Zapojte do telky USB kľúč alebo disk a zobrazí sa tu."],
  }, {
    name: "V sieti",
    items: [...shared, { path: "upnp://", label: "Mediálne servery (UPnP/DLNA)", media: "video", folder: true, icon: "network" }],
    note: shared.length ? null : ["Kodi zatiaľ nemá pridané žiadne zdieľané priečinky.",
      "V Kodi otvorte Videá, potom Súbory a Pridať videá, a vyberte priečinok v sieti. Potom sa zobrazí aj tu."],
  }];
}

// An add-on with both video and music is listed under each, as in Kodi.
async function loadAddons() {
  const replies = await send(MEDIA.map(([, , content]) => ["Addons.GetAddons",
    { type: "xbmc.python.pluginsource", content, enabled: true, properties: ["name"] }]), 10000);
  const lists = replies.map((reply) => reply?.result?.addons ?? []);
  return MEDIA.map(([media, name, content], i) => ({
    name,
    items: lists[i].map((addon) => {
      const several = lists.filter((list) => list.some(({ addonid }) => addonid === addon.addonid)).length > 1;
      return {
        path: `plugin://${addon.addonid}/${several ? `?content_type=${content}` : ""}`,
        label: unmarked(addon.name) || addon.addonid, media, folder: true, icon: "addon",
      };
    }).sort((a, b) => a.label.localeCompare(b.label, "sk", { numeric: true })),
  })).filter((group) => group.items.length);
}

const SYSTEM_FOLDERS = ["lost+found", "System Volume Information", "$RECYCLE.BIN"];

async function loadFolder({ path, media }) {
  const kinds = media === MIXED ? MEDIA.map(([kind]) => kind) : [media];
  const calls = kinds.map((kind) => ["Files.GetDirectory", {
    directory: path, media: kind, properties: kind === "video" ? ["size", "resume", "playcount"] : ["size"],
  }]);
  // A sleeping disk or network drive can take a while to answer.
  foldersLoading++;
  let replies;
  try {
    replies = await send(calls, 30000);
  } finally {
    foldersLoading--;
  }
  if (!replies.some((reply) => reply?.result)) throw new KodiError("Priečinok sa neotvoril");
  const items = new Map(); // each kind lists the same folders
  for (const [i, kind] of kinds.entries()) {
    for (const f of replies[i]?.result?.files ?? []) {
      const folder = f.filetype === "directory";
      const label = unmarked(f.label ?? "") || baseName(f.file);
      if (items.has(f.file) || (folder && SYSTEM_FOLDERS.includes(label))) continue;
      items.set(f.file, {
        path: f.file, label, folder,
        media: folder ? media : kind,
        size: f.size,
        resume: f.resume?.position > 0 ? f.resume.position : 0,
        seen: f.playcount > 0,
      });
    }
  }
  return [{ items: [...items.values()].sort((a, b) => b.folder - a.folder || a.label.localeCompare(b.label, "sk", { numeric: true })) }];
}

/* An add-on that Kodi reads for this page can't ask anything: Kodi answers nobody until it
   is done. So the add-on is always opened on the TV, where it can show a message or ask for
   a login, and its list is read from the screen. */
const WINDOWS = { video: "videos", music: "music", pictures: "pictures" };
let watchUntil = 0; // an add-on may show something on the TV until then
let addonLoading = 0;
let filmCovered = false; // an add-on was opened over a playing film
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function onScreen() {
  const labels = ["Container.FolderPath", "Container.PluginName", "Container.NumAllItems",
    ...[1, 9, 11, 10, 12].map((id) => `Control.GetLabel(${id})`)];
  const topmost = (name) => `Window.IsModalDialogTopmost(${name})`;
  const busy = ["busydialog", "busydialognocancel"].map((name) => `Window.IsActive(${name})`);
  const known = ["busydialog", "busydialognocancel", "progressdialog", "virtualkeyboard", "numericinput"].map(topmost);
  const simple = ["okdialog", "yesnodialog"].map(topmost);
  const [texts, states] = await send([
    ["XBMC.GetInfoLabels", { labels }],
    ["XBMC.GetInfoBooleans", { booleans: ["System.HasActiveModalDialog", ...busy, ...known, ...simple] }],
  ], 10000);
  if (!texts?.result || !states?.result) throw new KodiError("Kodi neodpovedalo");
  const [path, plugin, count, ...shown] = labels.map((label) => texts.result[label]);
  const [title, text, yes, no, other] = shown.map((label) => unmarked(label ?? ""));
  const on = (name) => states.result[name];
  const open = on("System.HasActiveModalDialog");
  return {
    path, plugin, count: Number(count),
    waiting: open || busy.some(on),
    // A message or a yes/no question can be answered here, other windows only with the arrows.
    dialog: simple.some(on) ? { title, text, buttons: [[11, yes], [10, no], [12, other]].filter(([, label]) => label) } : null,
    other: open && !known.some(on) && !simple.some(on) ? title || "Pozrite sa na telku." : "",
  };
}

let dialogShown = "";
let dialogAnswered = 0;

// Repeats a message or a question from the TV on the phone.
function showDialog({ dialog }) {
  const sheet = $("question");
  if (!dialog) {
    sheet.onclose = null;
    sheet.close();
    dialogAnswered = 0;
    return;
  }
  watchUntil = Math.max(watchUntil, Date.now() + 30000);
  const key = JSON.stringify(dialog);
  if (sheet.open ? key === dialogShown : Date.now() - dialogAnswered < 1500) return;
  dialogShown = key;
  $("question-title").textContent = dialog.title || "Kodi";
  $("question-text").textContent = dialog.text;
  const buttons = dialog.buttons.length ? dialog.buttons : [[11, "OK"]];
  $("question-buttons").replaceChildren(...buttons.map(([id, label], i) => {
    const button = el("button", label, i ? null : "primary");
    button.value = id;
    return button;
  }));
  sheet.returnValue = "";
  sheet.onclose = () => {
    dialogAnswered = Date.now();
    const id = sheet.returnValue;
    act(() => (!id ? rpc("Input.Back") : buttons.length < 2 ? rpc("Input.Select") : pressOnTv(id)));
  };
  if (!sheet.open) sheet.showModal();
}

// Moves to a button in the window on the TV and presses it.
async function pressOnTv(id) {
  const focused = `Control.HasFocus(${id})`;
  for (const key of ["", "Right", "Left", "Down", "Up"]) {
    if (key) await rpc(`Input.${key}`);
    await pause(150);
    if ((await rpc("XBMC.GetInfoBooleans", { booleans: [focused] }))[focused]) return rpc("Input.Select");
  }
  toast("Odpovedzte šípkami.");
  showView("remote");
}

async function loadFromTv(item, isCurrent) {
  addonLoading++;
  try {
    return await openOnTv(item, isCurrent);
  } finally {
    addonLoading--;
  }
}

async function openOnTv({ path, media }, isCurrent) {
  const addon = path.split("/")[2];
  if (player?.type === "video") filmCovered = true;
  const before = await onScreen();
  await rpc("GUI.ActivateWindow", { window: WINDOWS[media], parameters: [path, "return"] });
  let last = "";
  let asked = "";
  let idleSince = Date.now();
  while (isCurrent()) {
    await pause(250);
    const now = await onScreen();
    if (!isCurrent()) break;
    watchUntil = Date.now() + 5000;
    showDialog(now);
    if (now.other !== asked) {
      asked = now.other;
      if (asked) showQuestion(asked);
      else showLoading();
    }
    if (now.waiting) {
      last = "";
      idleSince = Date.now();
      continue;
    }
    const state = `${now.path} ${now.count}`;
    const settled = state === last;
    last = state;
    if (!settled) continue;
    // An add-on can also lead on to another of its folders.
    if (now.plugin === addon && now.count && (now.path === path || now.path !== before.path)) return readScreen(now.count, media);
    if (Date.now() - idleSince > 2500) throw new KodiError("Doplnok sa neotvoril");
  }
  return [];
}

async function readScreen(count, media) {
  const items = [];
  const texts = ["Label", "FolderPath", "FileNameAndPath", "Property(IsPlayable)", "PlayCount"];
  const states = ["IsFolder", "IsResumable"];
  for (let start = 0; start < count; start += 100) {
    const names = Array.from({ length: Math.min(100, count - start) }, (_, i) => `Container.ListItemAbsolute(${start + i})`);
    const [labels, booleans] = await send([
      ["XBMC.GetInfoLabels", { labels: names.flatMap((name) => texts.map((key) => `${name}.${key}`)) }],
      ["XBMC.GetInfoBooleans", { booleans: names.flatMap((name) => states.map((key) => `${name}.${key}`)) }],
    ], 20000);
    if (!labels?.result || !booleans?.result) throw new KodiError("Kodi neodpovedalo");
    for (const name of names) {
      const [label, folderPath, filePath, playable, playCount] = texts.map((key) => labels.result[`${name}.${key}`]);
      const [folder, resumable] = states.map((key) => booleans.result[`${name}.${key}`]);
      const path = folder ? folderPath : filePath;
      if (label === ".." || !path) continue;
      items.push({
        path, media, folder, label: unmarked(label) || baseName(path),
        action: !folder && isAddon(path) && playable !== "true", // such as a login or settings
        resume: resumable ? -1 : 0, // where to is not known here
        seen: Number(playCount) > 0,
      });
    }
  }
  return [{ items }];
}

// Something in an add-on that does a job instead of playing.
async function runAction(item) {
  const from = place;
  const token = ++loadToken;
  showLoading();
  try {
    await loadFromTv(item, () => token === loadToken);
  } catch (error) {
    if (!(error instanceof KodiError)) toast("Kodi neodpovedá.");
  }
  if (token === loadToken) showPlace(from); // it may offer something else now
}

function showLoading() {
  $("list").replaceChildren(el("p", "Načítavam…", "note"));
}

function showQuestion(text) {
  showNote("Doplnok sa na niečo pýta.", text);
  const button = el("button", "Odpovedať šípkami");
  button.addEventListener("click", () => showView("remote"));
  $("list").firstElementChild.append(el("br"), button);
}

async function showPlace(next, { cached = false } = {}) {
  if (place !== next) {
    const old = visited.get(placeKey(place));
    if (old) old.scroll = filesShown() ? scrollY : scrolls.browse ?? 0;
  }
  place = next;
  opened[place.tab] = place;
  history.replaceState(place, ""); // for a reload
  markTab();
  const token = ++loadToken;
  loadFailed = false;
  typingCancelled = false;
  $("folder").textContent = place.label;
  $("up").hidden = place.depth === 0;
  $("play-all").hidden = true;
  $("search").hidden = true;
  $("filter").value = "";

  const saved = cached && visited.get(placeKey(place));
  if (saved) {
    entries = saved.entries;
    renderEntries();
    scrollFiles(saved.scroll);
    if (!place.depth) renewStart(token); // a USB stick could have been plugged in
    return;
  }
  showLoading();
  scrollFiles(0);
  try {
    const loaded = await loadEntries(token);
    if (token !== loadToken) return;
    entries = loaded;
    visited.set(placeKey(place), { entries, scroll: 0 });
    renderEntries();
  } catch (error) {
    if (token !== loadToken) return;
    loadFailed = true;
    if (error instanceof KodiError && isAddon(place.path) && typingCancelled) {
      $("up").click(); // the person changed their mind
    } else if (error instanceof KodiError && isAddon(place.path)) {
      showNote("Doplnok sa nepodarilo otvoriť.",
        "Možno ho treba najprv nastaviť alebo sa v ňom prihlásiť.", true);
    } else if (error instanceof KodiError) {
      showNote("Kodi tento priečinok neotvorilo.",
        "Skontrolujte, či je zdieľaný disk zapnutý. Ak vyžaduje heslo, otvorte ho najprv raz priamo v Kodi a heslo uložte.", true);
    } else {
      showNote("Kodi neodpovedá.", "Skontrolujte, či je zapnuté a v rovnakej sieti.", true);
      if (!isAddon(place.path) && socket) loseSocket(); // a new connection loads the folder again
    }
  }
}

const loadEntries = (token) => (isAddon(place.path) ? loadFromTv(place, () => token === loadToken)
  : place.depth ? loadFolder(place) : place.tab === "addons" ? loadAddons() : loadSources());

async function renewStart(token) {
  try {
    const loaded = await loadEntries(token);
    if (token !== loadToken || JSON.stringify(loaded) === JSON.stringify(entries)) return;
    entries = loaded;
    visited.get(placeKey(place)).entries = entries;
    renderEntries();
  } catch { /* The list stays as it was. */ }
}

const bothColumns = matchMedia("(min-width: 52rem)");
const filesShown = () => bothColumns.matches || document.body.dataset.view in opened;
function scrollFiles(top) {
  if (filesShown()) scrollTo(0, top);
  else scrolls.browse = top;
}

// How far a file was watched changes when it stops playing. Kodi needs a moment to save it.
function refreshWatched(file) {
  if (isAddon(place.path)) return; // it would run the add-on again
  setTimeout(async () => {
    const holdsFile = ({ entries }) => entries.some((group) => group.items.some((item) => item.path === file));
    for (const [key, folder] of visited) if (holdsFile(folder)) visited.delete(key);
    if (!["video", MIXED].includes(place.media) || loadFailed || !holdsFile({ entries })) return;
    const token = loadToken;
    try {
      const loaded = await loadFolder(place);
      if (token !== loadToken) return;
      entries = loaded;
      visited.set(placeKey(place), { entries, scroll: 0 });
      renderEntries();
    } catch { /* The list stays as it was. */ }
  }, 1500);
}

function showNote(title, text, retry) {
  const note = el("div", null, "note");
  note.append(el("b", title), text);
  if (retry) {
    const button = el("button", "Skúsiť znova");
    button.addEventListener("click", () => showPlace(place));
    note.append(el("br"), button);
  }
  $("list").replaceChildren(note);
}

function renderEntries() {
  const all = entries.flatMap((group) => group.items);
  $("search").hidden = all.length <= 12;
  $("play-all").hidden = !place.depth || (isAddon(place.path) && place.media === "video") || queue().length < 2;

  const wanted = plain($("filter").value.trim());
  const nodes = [];
  for (const { name, items, note } of entries) {
    const shown = wanted ? items.filter((i) => plain(i.label).includes(wanted)) : items;
    if (!shown.length && (!note || wanted)) continue;
    if (name) nodes.push(el("h2", name));
    const list = el("ul");
    list.append(...shown.map(renderRow));
    nodes.push(list);
    if (note && !wanted) {
      const hint = el("div", null, "note");
      hint.append(el("b", note[0]), note[1]);
      nodes.push(hint);
    }
  }
  $("list").replaceChildren(...nodes);

  if (!all.length && !place.depth) {
    showNote("V Kodi zatiaľ nie sú žiadne doplnky.", "Nainštalujte ich v Kodi v časti Doplnky, potom sa zobrazia aj tu.");
  } else if (!all.length) {
    showNote("Priečinok je prázdny.", "Kodi tu nenašlo nič, čo vie prehrať.");
  } else if (!nodes.length) {
    showNote("Nič sa nenašlo.", "Skúste kratší výraz.");
  }
  markPlaying();
}

function renderRow(item) {
  const row = el("button", null, "row");
  row.dataset.path = item.path;
  row.append(icon(item.icon ?? (item.folder ? "folder" : ICONS[item.media])));
  const text = el("span");
  text.append(el("b", item.label));

  const details = item.detail ? [item.detail] : [];
  if (!item.folder) {
    const file = baseName(item.path);
    // Kodi shows library titles for known files; keep the real name visible too.
    if (!/^(upnp|plugin):/.test(item.path) && !file.startsWith(item.label)) details.push(file);
    if (item.size > 0) details.push(fileSize(item.size));
    if (item.resume) details.push(item.resume > 0 ? `pozreté do ${clock(item.resume)}` : "rozpozerané");
    else if (item.seen) details.push("pozreté");
  }
  if (details.length) text.append(el("small", details.join(", ")));
  row.append(text);
  row.addEventListener("click", () => (item.folder ? openFolder(item) : item.action ? runAction(item) : playFile(item)));
  const li = el("li");
  li.append(row);
  return li;
}

function markPlaying() {
  for (const row of document.querySelectorAll(".row")) {
    if (player?.file && row.dataset.path === player.file) row.setAttribute("aria-current", "true");
    else row.removeAttribute("aria-current");
  }
}

// Folders never become pages in the browser's history. Safari would then let a swipe move
// between them on every screen, also before connecting, and a page can't turn that off.
function openFolder({ path, label, media }) {
  showPlace({ tab: place.tab, path, label, media, depth: place.depth + 1, parent: place });
}

function folderUp() {
  if (place.depth) showPlace(place.parent, { cached: true });
}
$("up").addEventListener("click", folderUp);

// So a swipe to the right in the files is the app's own: it opens the folder above.
let pull = null;
document.addEventListener("touchstart", ({ target, touches }) => {
  const usable = touches.length === 1 && document.body.dataset.view !== "connect" && filesShown() && !target.closest("#remote, footer, dialog, input");
  pull = usable ? { x: touches[0].clientX, y: touches[0].clientY } : null;
}, { passive: true });
document.addEventListener("touchend", ({ changedTouches: [touch] }) => {
  if (!pull) return;
  const right = touch.clientX - pull.x;
  const aside = Math.abs(touch.clientY - pull.y);
  pull = null;
  if (right > 70 && right > aside * 2) folderUp();
}, { passive: true });
document.addEventListener("touchcancel", () => { pull = null; }, { passive: true }); // it became scrolling
$("filter").addEventListener("input", renderEntries);

function playFile(item) {
  if (item.media === "music") return playList(item);
  if (!item.resume) return openFile(item, false);
  $("resume-title").textContent = item.label;
  $("resume-yes").textContent = item.resume > 0 ? `Pokračovať od ${clock(item.resume)}` : "Pokračovať";
  $("resume").returnValue = "";
  $("resume").onclose = () => {
    const choice = $("resume").returnValue;
    if (choice) openFile(item, choice === "resume");
  };
  $("resume").showModal();
}

function openFile(item, resume) {
  return act(async () => {
    rememberPlayed([item]);
    filmCovered = false;
    if (isAddon(item.path)) watchUntil = Date.now() + 120000; // it can fail with a message
    toast(`Púšťam: ${item.label}`);
    await rpc("Player.Open", { item: { file: item.path }, options: { resume } }, 60000);
  });
}

// Kodi rejects requests over 64 kB, so long folders are queued in parts.
function* chunks(files, limit = 40000) {
  let part = [];
  let size = 0;
  for (const file of files) {
    const length = new TextEncoder().encode(JSON.stringify(file)).length + 12;
    if (part.length && size + length > limit) {
      yield part;
      part = [];
      size = 0;
    }
    part.push({ file });
    size += length;
  }
  if (part.length) yield part;
}

// The files of the open folder that play one after another: all films, or all songs.
function queue(media) {
  const files = entries.flatMap((group) => group.items).filter((item) => !item.folder);
  const kind = media ?? ["video", "music"].find((k) => files.some((item) => item.media === k));
  return files.filter((item) => item.media === kind);
}

// Plays them in order, starting with the given one.
function playList(first) {
  const files = queue(first?.media);
  const playlistid = files[0].media === "music" ? 0 : 1;
  const position = first ? files.indexOf(first) : 0;
  return act(async () => {
    rememberPlayed(files);
    toast(`Púšťam: ${files[position].label}`);
    await rpc("Playlist.Clear", { playlistid });
    for (const part of chunks(files.map((f) => f.path))) {
      await rpc("Playlist.Add", { playlistid, item: part }, 60000);
    }
    await rpc("Player.Open", { item: { playlistid, position } }, 60000);
  });
}
$("play-all").addEventListener("click", () => playList());

/* ---------- Connection ---------- */

const HOST_KEY = "kodifi.host";
const COMMON_NAMES = ["kodi.local", "libreelec.local", "coreelec.local", "osmc.local"];
const COMMON_NETWORKS = ["192.168.1", "192.168.0", "192.168.88", "192.168.100", "192.168.50", "192.168.2",
  "192.168.10", "192.168.178", "10.0.0", "10.0.1"];

let host = localStorage.getItem(HOST_KEY) ?? "";
let connecting = false;
let retryTimer;
let attempt = 0; // the latest search or first connection; older ones give up

// Chrome asks the person before a page may reach the home network.
async function localNetworkPermission() {
  try {
    return await navigator.permissions.query({ name: "local-network" });
  } catch {
    return null; // this browser has no such permission
  }
}

function useSocket(ws, address) {
  dropSocket();
  host = address;
  localStorage.setItem(HOST_KEY, host);
  socket = ws;
  ws.onmessage = receive;
  ws.onclose = loseSocket;
  showOffline(false);
  refresh();
  loadDevice();
  setTimeout(loadDevice, 3000); // Kodi looks up its system only after the first question
}

const isIp = (text) => /^\d+(\.\d+){3}$/.test(text);
const sameDevice = (a, b) => a.address === b.address || a.ip === b.ip;

function renderDevice({ address, name, ip }) {
  const button = el("button", null, "device");
  const text = el("span");
  text.append(el("b", name), el("small", ip));
  button.append(icon("tv"), text);
  button.addEventListener("click", () => connectTo(address, name));
  return button;
}

// Leaves the device and forgets it, so that the next one is the person's choice again.
function disconnect() {
  dropSocket();
  $("host").value = host; // the search starts in the same network
  host = "";
  localStorage.removeItem(HOST_KEY);
  showOffline(false);
  document.body.classList.remove("connected");
  $("device").firstElementChild.textContent = "Nepripojené";
  for (const value of document.querySelectorAll("#settings dd")) value.textContent = "–";
  $("info-state").textContent = "Nepripojené";

  forgetPlaces();
  entries = [];
  place = ROOT;
  loadToken++;
  showIdle();
  $("cancel-connect").hidden = true;
  showView("connect");
  findKodi();
}
$("disconnect").addEventListener("click", disconnect);

/* What the page is connected to, for the header and the settings. */
async function loadDevice() {
  const asked = socket;
  const names = ["System.FriendlyName", "System.OSVersionInfo", "System.BuildVersion", "Network.IPAddress"];
  try {
    const labels = await rpc("XBMC.GetInfoLabels", { labels: names });
    if (socket !== asked) return;
    const [name, system, version, ip] = names.map((label) => labels[label]);
    const address = host.replace(/:\d+$/, "");
    $("device").firstElementChild.textContent = name || address;
    $("info-name").textContent = name || "–";
    $("info-ip").textContent = [address, ip].find(isIp) ?? address;
    $("info-os").textContent = system?.replace(/ \(kernel.*/, "") || "–";
    $("info-version").textContent = version?.split(" ")[0] || "–";
  } catch { /* The connection itself is watched elsewhere. */ }
}

function showOffline(offline) {
  $("offline").hidden = !offline;
  document.body.classList.toggle("connected", !offline);
  $("info-state").textContent = offline ? "Kodi neodpovedá" : "Pripojené";
}

// Closing alone isn't enough: Safari waits for the other side to agree, and a silent Kodi never does.
function loseSocket() {
  dropSocket();
  showOffline(true);
  retryTimer = setTimeout(reconnect, 1000);
}

function dropSocket() {
  clearTimeout(retryTimer);
  if (!socket) return;
  socket.onclose = null;
  socket.onmessage = null;
  socket.close();
  socket = null;
  for (const { reject, timer } of pending.values()) {
    clearTimeout(timer);
    reject(new Error("connection lost"));
  }
  pending.clear();
}

async function reconnect() {
  clearTimeout(retryTimer);
  if (socket || connecting || !host || document.hidden) return;
  connecting = true;
  const address = host;
  try {
    const ws = await openSocket(address, 5000);
    if (socket || address !== host) {
      ws.close();
    } else {
      useSocket(ws, address);
      if (!isAddon(place.path) && (!entries.length || loadFailed)) showPlace(place);
    }
  } catch {
    showOffline(true);
    retryTimer = setTimeout(reconnect, 3000);
  }
  connecting = false;
}

let hiddenSince = 0;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    hiddenSince = Date.now();
    return;
  }
  // A phone cuts the connection while it sleeps, often without telling the page.
  if (socket && Date.now() - hiddenSince > 5000) dropSocket();
  if (socket) refresh();
  else reconnect();
});

// A first connection made by the person, by address or from the search.
async function connectTo(address, name = address) {
  const current = ++attempt;
  $("find").disabled = false;
  $("found").replaceChildren();
  $("connect-status").textContent = `Pripájam sa na ${name}…`;
  try {
    // Leave time to answer the browser's question about the home network.
    const permission = await localNetworkPermission();
    const ws = await openSocket(address, permission?.state === "prompt" ? 60000 : 8000);
    if (current !== attempt) return void ws.close();
    useSocket(ws, address);
    $("connect-status").textContent = "";
    forgetPlaces();
    showPlace(ROOT);
    showView("remote");
  } catch {
    if (current === attempt) $("connect-status").textContent = await whyNot(name === address
      ? `Na adrese ${address} sa Kodi neozvalo. Skontrolujte adresu a nastavenie nižšie.`
      : `${name} sa neozvalo. Skontrolujte, či je zapnuté a v rovnakej sieti.`);
  }
}

async function whyNot(otherwise) {
  const permission = await localNetworkPermission();
  return permission?.state === "denied"
    ? "Prehliadač má pre túto stránku zakázaný prístup k miestnej sieti. Povoľte ho v nastaveniach stránky (ikona vedľa adresy) a skúste znova."
    : otherwise;
}

// Kodi's port answers a plain web request too, which is a quick way to notice it.
async function answers(address, timeout) {
  try {
    await fetch(`http://${withPort(address)}/`, {
      mode: "no-cors", cache: "no-store", targetAddressSpace: "local", signal: AbortSignal.timeout(timeout),
    });
    return true;
  } catch {
    return false;
  }
}

// Brings up the browser's question, if there is one, before the search is timed.
async function askForLocalNetwork() {
  const permission = await localNetworkPermission();
  if (permission?.state !== "prompt") return;
  const answered = new Promise((resolve) => { permission.onchange = resolve; });
  await Promise.race([answered, answers(`${COMMON_NETWORKS[0]}.1`, 60000)]);
  permission.onchange = null;
}

// Other devices can use the same port, so make sure it is really Kodi.
async function identify(address) {
  let ws;
  try {
    ws = await openSocket(address, 4000);
  } catch {
    return null;
  }
  const reply = new Promise((resolve) => {
    setTimeout(resolve, 4000, null);
    ws.onclose = () => resolve(null);
    ws.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.id === "name") resolve(message);
    };
  }).catch(() => null);
  const labels = ["System.FriendlyName", "Network.IPAddress"];
  ws.send(JSON.stringify({ jsonrpc: "2.0", id: "name", method: "XBMC.GetInfoLabels", params: { labels } }));
  const message = await reply;
  ws.onclose = null;
  ws.close();
  if (!message) return null;
  const [name, ip] = labels.map((label) => message.result?.[label]);
  return { address, name: name || "Kodi", ip: [address, ip].find(isIp) ?? address };
}

async function searchGroup(addresses, timeout) {
  const hits = await Promise.all(addresses.map(async (address) => ((await answers(address, timeout)) ? address : null)));
  return (await Promise.all(hits.filter(Boolean).map(identify))).filter(Boolean);
}

async function findKodi() {
  const current = ++attempt;
  const status = $("connect-status");
  $("find").disabled = true;
  $("found").replaceChildren();
  status.textContent = "Hľadám Kodi…";
  await askForLocalNetwork();
  if (current !== attempt) return;

  // Everything is searched before the choice is complete, but a device can be picked as soon as it shows up.
  const found = [];
  const add = (hits) => {
    if (current !== attempt) return;
    for (const hit of hits) if (!found.some((device) => sameDevice(device, hit))) found.push(hit);
    $("found").replaceChildren(...found.map(renderDevice));
  };
  const networkOf = (address) => /^(\d+\.\d+\.\d+)\.\d+/.exec(address)?.[1];

  add(await searchGroup(COMMON_NAMES, 2000));
  const known = [...found.map(({ ip }) => ip), $("host").value.trim(), host];
  const near = new Set(known.map(networkOf).filter(Boolean));
  for (const network of new Set([...near, ...COMMON_NETWORKS])) {
    if (found.length && !near.has(network)) break; // a home has one network; the rest are guesses
    if (current !== attempt) return;
    status.textContent = `Hľadám Kodi v sieti ${network}.x…`;
    for (const start of [1, 128]) {
      const group = Array.from({ length: 127 }, (_, i) => `${network}.${start + i}`);
      add(await searchGroup(group, 1500));
    }
  }
  if (current !== attempt) return;
  $("find").disabled = false;

  if (found.length) {
    status.textContent = `${countDevices(found.length)} Vyberte, kam sa pripojiť.`;
  } else {
    status.textContent = await whyNot("Kodi sa nenašlo. Skontrolujte nastavenie nižšie, alebo zadajte adresu. V Kodi ju nájdete v Settings, System information.");
  }
}

function countDevices(count) {
  if (count === 1) return "Našlo sa 1 zariadenie.";
  return count < 5 ? `Našli sa ${count} zariadenia.` : `Našlo sa ${count} zariadení.`;
}

$("find").addEventListener("click", findKodi);
$("address").addEventListener("submit", (event) => {
  event.preventDefault();
  // Accept a pasted web address too, such as http://192.168.1.20/
  const address = $("host").value.trim().replace(/^\w+:\/\//, "").replace(/\/.*$/, "");
  if (address) connectTo(address);
});
for (const button of document.querySelectorAll("[data-open=connect]")) {
  button.addEventListener("click", () => {
    $("host").value = host;
    $("found").replaceChildren();
    $("cancel-connect").hidden = false;
    $("connect-status").textContent = "";
    showView("connect");
    findKodi();
  });
}
$("cancel-connect").addEventListener("click", () => {
  attempt++;
  $("find").disabled = false;
  showView("remote");
});

// The page is served over plain http, the only way Safari and iPhone let it reach
// Kodi. Chrome allows that only from a secure page.
$("wrong-browser").hidden = !(/Chrom(e|ium)\//.test(navigator.userAgent) && !isSecureContext);

/* ---------- Settings ---------- */

for (const button of document.querySelectorAll("[data-open=settings]")) {
  button.addEventListener("click", () => {
    document.querySelector(`[name=theme][value=${chosenTheme()}]`).checked = true;
    if (socket) loadDevice();
    $("disconnect").hidden = !host;
    $("settings").showModal();
    $("settings").focus(); // otherwise the first theme gets a frame, as if it were chosen
  });
}
for (const option of document.querySelectorAll("[name=theme]")) {
  option.addEventListener("change", () => {
    localStorage.setItem(THEME_KEY, option.value);
    applyTheme();
  });
}
for (const dialog of document.querySelectorAll("dialog")) {
  // A tap beside the sheet closes it.
  dialog.addEventListener("click", ({ target, clientX, clientY }) => {
    const box = dialog.getBoundingClientRect();
    const inside = clientX >= box.left && clientX <= box.right && clientY >= box.top && clientY <= box.bottom;
    if (target === dialog && !inside) dialog.close("");
  });
}

/* ---------- Views ---------- */

const scrolls = {}; // where each view was left

const scrollKey = (view) => (view in opened ? "browse" : view); // both lists share a place

function showView(view) {
  if (view in opened && place.tab !== view) {
    showPlace(opened[view], { cached: true });
  } else if (view === document.body.dataset.view) {
    return void scrollTo({ top: 0, behavior: "smooth" });
  }
  scrolls[scrollKey(document.body.dataset.view)] = scrollY;
  openMini(false);
  if (view !== "addons") uncoverFilm();
  document.body.dataset.view = view;
  scrollTo(0, scrolls[scrollKey(view)] ?? 0);
  markTab();
  placePlayer();
}

// Leaving the add-ons without choosing anything brings the playing film back to the screen.
function uncoverFilm() {
  if (!filmCovered || addonLoading) return; // it may still ask something
  filmCovered = false;
  if (player?.type === "video") rpc("GUI.SetFullscreen", { fullscreen: true }).catch(() => {});
}

function markTab() {
  const { view } = document.body.dataset;
  const current = bothColumns.matches ? place.tab : view;
  for (const tab of document.querySelectorAll("[data-tab]")) {
    if (tab.dataset.tab === current) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
}

// There is one player. It lives at the top of the remote; while only the files are on
// the screen, it waits inside the small bar at the bottom.
function placePlayer() {
  const beside = document.body.dataset.view in opened && !bothColumns.matches;
  if (beside) $("mini-more").firstElementChild.append($("player"));
  else $("remote").prepend($("player"));
}
bothColumns.addEventListener("change", () => {
  placePlayer();
  markTab();
});

function openMini(open) {
  $("mini").classList.toggle("open", open);
  $("mini-title").setAttribute("aria-expanded", open);
}
$("mini-title").addEventListener("click", () => openMini(true));
$("collapse").addEventListener("click", () => openMini(false));

// A swipe up opens it and a swipe down closes it.
let swipe = null;
$("mini").addEventListener("pointerdown", ({ target, clientY }) => {
  swipe = target.closest("input, select") ? null : { y: clientY, moved: false };
});
window.addEventListener("pointermove", ({ clientY, buttons }) => {
  if (!swipe || !buttons || swipe.moved || Math.abs(clientY - swipe.y) < 28) return;
  swipe.moved = true;
  openMini(clientY < swipe.y);
});
$("mini").addEventListener("click", (event) => {
  if (swipe?.moved) event.stopPropagation(); // the end of a swipe is not a tap on a button
  swipe = null;
}, true);
for (const tab of document.querySelectorAll("[data-tab]")) {
  tab.addEventListener("click", () => showView(tab.dataset.tab));
}
$("browse").addEventListener("click", () => showView("files"));

// An icon on the iPhone home screen can stay shorter than the display after the
// keyboard closes, with a dark strip below. Laying the page out again fixes it.
if (navigator.standalone) {
  document.documentElement.classList.add("standalone");
  const remeasure = () => {
    if (document.activeElement?.matches("input, select") || document.querySelector("dialog[open]")) return;
    if (!matchMedia("(orientation: portrait)").matches || screen.height - innerHeight <= 4) return;
    const top = scrollY;
    document.body.style.display = "none";
    void document.body.offsetHeight;
    document.body.style.display = "";
    scrollTo(0, top);
  };
  for (const type of ["focusout", "pageshow"]) {
    addEventListener(type, () => { for (const ms of [150, 500, 1200]) setTimeout(remeasure, ms); });
  }
}

history.scrollRestoration = "manual";

if (!history.state?.tab) history.replaceState(ROOT, ""); // also one from an older version
if (isAddon(history.state.path)) history.replaceState(ADDONS, ""); // don't open it on the TV unasked
place = history.state;
opened[place.tab] = place;
showIdle();
if (host) {
  $("device").firstElementChild.textContent = "Pripájam…";
  showView("remote");
  reconnect();
}
