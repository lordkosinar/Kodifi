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
  refreshing = true;
  const asked = socket;
  clearTimeout(refreshTimer);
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
  } catch {
    // Silent for too long; closing it starts a new connection. A newer one stays.
    if (socket === asked) asked.close();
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

function describe(item) {
  const title = item.title || item.label || baseName(item.file ?? "") || "Bez názvu";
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

/* ---------- Files ---------- */

const MEDIA = [["video", "Video"], ["music", "Hudba"], ["pictures", "Obrázky"]];
const ICONS = { video: "video", music: "music", pictures: "picture" };
const ROOT = { path: "", label: "Súbory", media: "", depth: 0 };

let place = ROOT;
let entries = [];
let loadToken = 0;
let loadFailed = false;
const visited = new Map(); // folder key -> { entries, scroll }, used when going back

const placeKey = (p) => `${p.media}|${p.path}`;

async function loadSources() {
  const replies = await send(MEDIA.map(([media]) => ["Files.GetSources", { media }]), 10000);
  const groups = MEDIA.map(([media, name], i) => ({
    name,
    items: (replies[i]?.result?.sources ?? []).map((s) => ({ path: s.file, label: s.label, media, folder: true })),
  })).filter((group) => group.items.length);
  groups.push({
    name: "Zariadenia v sieti",
    items: [{ path: "upnp://", label: "Mediálne servery (UPnP/DLNA)", media: "video", folder: true, icon: "network" }],
  });
  return groups;
}

async function loadFolder({ path, media }) {
  const properties = media === "video" ? ["size", "resume", "playcount"] : ["size"];
  // A sleeping network drive can take a while to answer.
  const { files } = await rpc("Files.GetDirectory", { directory: path, media, properties }, 60000);
  const items = (files ?? []).map((f) => ({
    path: f.file,
    label: f.label || baseName(f.file),
    media,
    folder: f.filetype === "directory",
    size: f.size,
    resume: f.resume?.position > 0 ? f.resume.position : 0,
    seen: f.playcount > 0,
  }));
  items.sort((a, b) => b.folder - a.folder || a.label.localeCompare(b.label, "sk", { numeric: true }));
  return [{ items }];
}

async function showPlace(next, { cached = false } = {}) {
  if (place !== next) {
    const old = visited.get(placeKey(place));
    if (old) old.scroll = filesShown() ? scrollY : scrolls.files ?? 0;
  }
  place = next;
  const token = ++loadToken;
  loadFailed = false;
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
    return;
  }
  $("list").replaceChildren(el("p", "Načítavam…", "note"));
  scrollFiles(0);
  try {
    const loaded = await (place.depth ? loadFolder(place) : loadSources());
    if (token !== loadToken) return;
    entries = loaded;
    visited.set(placeKey(place), { entries, scroll: 0 });
    renderEntries();
  } catch (error) {
    if (token !== loadToken) return;
    loadFailed = true;
    if (error instanceof KodiError) {
      showNote("Kodi tento priečinok neotvorilo.",
        "Skontrolujte, či je zdieľaný disk zapnutý. Ak vyžaduje heslo, otvorte ho najprv raz priamo v Kodi a heslo uložte.", true);
    } else {
      showNote("Kodi neodpovedá.", "Skontrolujte, či je zapnuté a v rovnakej sieti.", true);
    }
  }
}

const bothColumns = matchMedia("(min-width: 52rem)");
const filesShown = () => bothColumns.matches || document.body.dataset.view === "files";
function scrollFiles(top) {
  if (filesShown()) scrollTo(0, top);
  else scrolls.files = top;
}

// How far a file was watched changes when it stops playing. Kodi needs a moment to save it.
function refreshWatched(file) {
  setTimeout(async () => {
    const holdsFile = ({ entries }) => entries.some((group) => group.items.some((item) => item.path === file));
    for (const [key, folder] of visited) if (holdsFile(folder)) visited.delete(key);
    if (place.media !== "video" || loadFailed || !holdsFile({ entries })) return;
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
  $("play-all").hidden = !place.depth || place.media === "pictures" || all.filter((i) => !i.folder).length < 2;

  const wanted = plain($("filter").value.trim());
  const nodes = [];
  for (const { name, items } of entries) {
    const shown = wanted ? items.filter((i) => plain(i.label).includes(wanted)) : items;
    if (!shown.length) continue;
    if (name) nodes.push(el("h2", name));
    const list = el("ul");
    list.append(...shown.map(renderRow));
    nodes.push(list);
  }
  $("list").replaceChildren(...nodes);

  if (!all.length) {
    showNote("Priečinok je prázdny.", "Kodi tu nenašlo nič, čo vie prehrať.");
  } else if (!nodes.length) {
    showNote("Nič sa nenašlo.", "Skúste kratší výraz.");
  } else if (!place.depth && entries.length === 1) {
    const hint = el("div", null, "note");
    hint.append(el("b", "Kodi zatiaľ nemá pridané žiadne zdieľané priečinky."),
      "V Kodi otvorte Videá, potom Súbory a Pridať videá, a vyberte priečinok v sieti. Potom sa zobrazí aj tu.");
    $("list").prepend(hint);
  }
  markPlaying();
}

function renderRow(item) {
  const row = el("button", null, "row");
  row.dataset.path = item.path;
  row.append(icon(item.icon ?? (item.folder ? "folder" : ICONS[item.media])));
  const text = el("span");
  text.append(el("b", item.label));

  const details = [];
  if (!item.folder) {
    const file = baseName(item.path);
    // Kodi shows library titles for known files; keep the real name visible too.
    if (!/^(upnp|plugin):/.test(item.path) && !file.startsWith(item.label)) details.push(file);
    if (item.size > 0) details.push(fileSize(item.size));
    if (item.resume) details.push(`pozreté do ${clock(item.resume)}`);
    else if (item.seen) details.push("pozreté");
  }
  if (details.length) text.append(el("small", details.join(", ")));
  row.append(text);
  row.addEventListener("click", () => (item.folder ? openFolder(item) : playFile(item)));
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

function openFolder({ path, label, media }) {
  const next = { path, label, media, depth: place.depth + 1 };
  history.pushState(next, "");
  showPlace(next);
}

$("up").addEventListener("click", () => history.back());
window.addEventListener("popstate", ({ state }) => {
  if (document.body.dataset.view === "remote") showView("files"); // don't change folders unseen
  showPlace(state ?? ROOT, { cached: true });
});
$("filter").addEventListener("input", renderEntries);

function playFile(item) {
  if (item.media === "music") return playList(item);
  if (!item.resume) return openFile(item, false);
  $("resume-title").textContent = item.label;
  $("resume-yes").textContent = `Pokračovať od ${clock(item.resume)}`;
  $("resume").returnValue = "";
  $("resume").onclose = () => {
    const choice = $("resume").returnValue;
    if (choice) openFile(item, choice === "resume");
  };
  $("resume").showModal();
}

function openFile(item, resume) {
  return act(async () => {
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

// Plays the files of the open folder in order, starting with the given one.
function playList(first) {
  const files = entries.flatMap((group) => group.items).filter((i) => !i.folder);
  const playlistid = place.media === "music" ? 0 : 1;
  const position = first ? files.indexOf(first) : 0;
  return act(async () => {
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
  ws.onclose = () => {
    dropSocket();
    showOffline(true);
    retryTimer = setTimeout(reconnect, 1000);
  };
  showOffline(false);
  refresh();
  loadDevice();
  setTimeout(loadDevice, 3000); // Kodi looks up its system only after the first question
}

/* Devices found or used before, to switch between them in the settings. */
const DEVICES_KEY = "kodifi.devices";
let devices = [];
try {
  devices = JSON.parse(localStorage.getItem(DEVICES_KEY)) ?? [];
} catch { /* Start with an empty list. */ }

const isIp = (text) => /^\d+(\.\d+){3}$/.test(text);
const sameDevice = (a, b) => a.address === b.address || a.ip === b.ip;

function saveDevices(list) {
  devices = list.sort((a, b) => a.name.localeCompare(b.name, "sk", { numeric: true }));
  localStorage.setItem(DEVICES_KEY, JSON.stringify(devices));
  const others = devices.filter((device) => device.address !== host);
  $("switch").hidden = !others.length;
  $("saved").replaceChildren(...others.map(renderDevice));
}
const remember = (device) => saveDevices([...devices.filter((known) => !sameDevice(known, device)), device]);

function renderDevice(device) {
  const button = el("button", null, "device");
  button.type = "button";
  const text = el("span");
  text.append(el("b", device.name), el("small", device.ip));
  button.append(icon("tv"), text);
  if (socket && device.address === host) {
    button.setAttribute("aria-current", "true");
    button.append(icon("check"));
  }
  button.addEventListener("click", () => {
    $("settings").close();
    if (socket && device.address === host) return showView("remote");
    $("cancel-connect").hidden = !socket;
    showView("connect");
    connectTo(device.address, device.name);
  });
  return button;
}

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
    remember({ address: host, name: name || address, ip: $("info-ip").textContent });
    $("info-os").textContent = system?.replace(/ \(kernel.*/, "") || "–";
    $("info-version").textContent = version?.split(" ")[0] || "–";
  } catch { /* The connection itself is watched elsewhere. */ }
}

function showOffline(offline) {
  $("offline").hidden = !offline;
  document.body.classList.toggle("connected", !offline);
  $("info-state").textContent = offline ? "Kodi neodpovedá" : "Pripojené";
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
      if (!entries.length || loadFailed) showPlace(place);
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
    visited.clear();
    history.replaceState(ROOT, "");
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
  const known = [...found.map(({ ip }) => ip), $("host").value.trim(), host, ...devices.map(({ ip }) => ip)];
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
    const used = devices.filter((device) => device.address === host && !found.some((other) => sameDevice(device, other)));
    saveDevices([...found, ...used]);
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
    $("settings").showModal();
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

function showView(view) {
  const from = document.body.dataset.view;
  if (view === from) return void scrollTo({ top: 0, behavior: "smooth" });
  scrolls[from] = scrollY;
  openMini(false);
  document.body.dataset.view = view;
  scrollTo(0, scrolls[view] ?? 0);
  for (const tab of document.querySelectorAll("[data-tab]")) {
    if (tab.dataset.tab === view) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  placePlayer();
}

// There is one player. It lives at the top of the remote; while only the files are on
// the screen, it waits inside the small bar at the bottom.
function placePlayer() {
  const beside = document.body.dataset.view === "files" && !bothColumns.matches;
  if (beside) $("mini-more").firstElementChild.append($("player"));
  else $("remote").prepend($("player"));
}
bothColumns.addEventListener("change", placePlayer);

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

if (!history.state) history.replaceState(ROOT, "");
place = history.state;
showIdle();
saveDevices(devices);
if (host) {
  $("device").firstElementChild.textContent = "Pripájam…";
  showView("remote");
  reconnect();
}
