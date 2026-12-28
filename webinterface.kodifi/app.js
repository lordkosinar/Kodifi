"use strict";

const $ = (id) => document.getElementById(id);

/* ---------- Kodi JSON-RPC ---------- */

class KodiError extends Error {}

let rpcId = 0;

// Sends one or more [method, params] calls in a single request and resolves to
// their responses in the same order.
async function send(calls, timeout) {
  const batch = calls.map(([method, params]) => ({ jsonrpc: "2.0", id: ++rpcId, method, params }));
  const response = await fetch("/jsonrpc", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(batch),
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const byId = new Map((await response.json()).map((r) => [r.id, r]));
  return batch.map((call) => byId.get(call.id));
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
const ITEM_PROPS = ["title", "artist", "showtitle", "season", "episode", "thumbnail", "file"];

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
  if (refreshing) {
    refreshAgain = true;
    return;
  }
  refreshing = true;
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
    $("offline").hidden = true;
  } catch {
    $("offline").textContent = "Kodi neodpovedá. Skontrolujte, či je zapnuté a v rovnakej sieti.";
    $("offline").hidden = false;
  }
  refreshing = false;
  const delay = refreshAgain ? 100 : 1000;
  refreshAgain = false;
  if (!document.hidden) refreshTimer = setTimeout(refresh, delay);
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refresh();
});

function showIdle() {
  player = null;
  $("title").textContent = "Nič sa neprehráva";
  $("subtitle").textContent = "Vyberte si niečo v súboroch.";
  $("art").hidden = true;
  $("playing").hidden = true;
  $("mini").hidden = true;
  markPlaying();
}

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
  player = { id: current.playerid, type: current.type, total, file: item.file, canSeek: props.canseek && total > 0 };

  const [title, subtitle] = describe(item);
  $("title").textContent = title;
  $("subtitle").textContent = subtitle;
  $("mini-title").textContent = title;
  $("mini").hidden = false;
  $("playing").hidden = false;
  showArt(item.thumbnail);

  const playing = props.speed !== 0;
  for (const button of document.querySelectorAll("[data-act=toggle]")) {
    setIcon(button, playing ? "pause" : "play");
    button.setAttribute("aria-label", playing ? "Pozastaviť" : "Prehrať");
  }

  $("progress").hidden = !total;
  $("seek").disabled = !player.canSeek;
  for (const button of document.querySelectorAll(".skip")) button.hidden = !player.canSeek;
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

function showArt(thumbnail) {
  const art = $("art");
  const src = thumbnail?.startsWith("image://") ? `/image/${encodeURIComponent(thumbnail)}` : "";
  if (art.dataset.src === src) return;
  art.dataset.src = src;
  art.hidden = true;
  if (src) art.src = src;
}
$("art").addEventListener("load", () => { $("art").hidden = !$("art").dataset.src; });

const languages = new Intl.DisplayNames(["sk"], { type: "language", fallback: "none" });
function trackName(track) {
  let language;
  try {
    language = track.language && languages.of(track.language);
  } catch { /* Kodi can report codes that are not valid language tags. */ }
  return [language || track.language, track.name].filter(Boolean).join(" – ") || `Stopa ${track.index + 1}`;
}

function fillTracks(select, tracks, selected) {
  if (document.activeElement === select) return; // leave an open list alone
  const names = tracks.map(trackName);
  const key = JSON.stringify([tracks.map((t) => t.index), names]);
  if (select.dataset.key !== key) {
    select.dataset.key = key;
    select.replaceChildren(...tracks.map((t, i) => new Option(names[i], t.index)));
  }
  select.value = String(selected ?? -1);
}

function showVolume({ volume, muted }) {
  $("mute").setAttribute("aria-pressed", muted);
  setIcon($("mute"), muted ? "muted" : "sound");
  if (Date.now() < volumeHeldUntil) return;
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

// Dragging sends one volume change at a time and always ends on the last value.
let volumeSending = false;
$("volume").addEventListener("input", async () => {
  volumeHeldUntil = Date.now() + 1500;
  setRange($("volume"), $("volume").value);
  $("volume-value").textContent = $("volume").value;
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
    if (old) old.scroll = $("files").scrollTop;
  }
  place = next;
  const token = ++loadToken;
  $("folder").textContent = place.label;
  $("up").hidden = place.depth === 0;
  $("play-all").hidden = true;
  $("filter").hidden = true;
  $("filter").value = "";

  const saved = cached && visited.get(placeKey(place));
  if (saved) {
    entries = saved.entries;
    renderEntries();
    $("files").scrollTop = saved.scroll;
    return;
  }
  $("list").replaceChildren(el("p", "Načítavam…", "note"));
  $("files").scrollTop = 0;
  try {
    const loaded = await (place.depth ? loadFolder(place) : loadSources());
    if (token !== loadToken) return;
    entries = loaded;
    visited.set(placeKey(place), { entries, scroll: 0 });
    renderEntries();
  } catch (error) {
    if (token !== loadToken) return;
    if (error instanceof KodiError) {
      showNote("Kodi tento priečinok neotvorilo.",
        "Skontrolujte, či je zdieľaný disk zapnutý. Ak vyžaduje heslo, otvorte ho najprv raz priamo v Kodi a heslo uložte.", true);
    } else {
      showNote("Kodi neodpovedá.", "Skontrolujte, či je zapnuté a v rovnakej sieti.", true);
    }
  }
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
  $("filter").hidden = all.length <= 12;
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
window.addEventListener("popstate", ({ state }) => showPlace(state ?? ROOT, { cached: true }));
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

/* ---------- Views ---------- */

function showView(view) {
  document.body.dataset.view = view;
  for (const tab of document.querySelectorAll("[data-tab]")) {
    if (tab.dataset.tab === view) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
}
for (const tab of document.querySelectorAll("[data-tab]")) {
  tab.addEventListener("click", () => showView(tab.dataset.tab));
}
$("mini-title").addEventListener("click", () => showView("remote"));

if (!history.state) history.replaceState(ROOT, "");
showIdle();
showPlace(history.state);
refresh();
