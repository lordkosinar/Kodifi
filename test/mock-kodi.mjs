// A pretend Kodi: answers the JSON-RPC calls Kodifi uses over a WebSocket, and
// serves the page on the same port. Run it with `npm start`, open
// http://localhost:9090 and connect to the address "localhost".
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const ROOT = fileURLToPath(new URL("../docs/", import.meta.url));
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml" };
const GB = 1024 ** 3;

const video = (dir, name, extra = {}) => ({ file: dir + name, label: name, filetype: "file", size: 4 * GB, playcount: 0, resume: { position: 0, total: 0 }, ...extra });
const folder = (dir, name) => ({ file: `${dir}${name}/`, label: name, filetype: "directory", size: 0 });
const V = "smb://NAS/Video/";
const M = "nfs://192.168.1.10/hudba/";

const FOLDERS = {
  [V]: [
    video(V, "Obchod na korze (1965).mkv", { resume: { position: 2590, total: 7500 }, size: 6.2 * GB }),
    video(V, "Sintel.2010.Open.Movie.2160p.BluRay.x265.10bit.HDR.DTS-HD.MA.5.1-KODIFI.mkv"),
    video(V, "Big Buck Bunny.mp4", { playcount: 1, size: 0.7 * GB }),
    folder(V, "Seriály"),
    folder(V, "Domáce videá"),
  ],
  [`${V}Seriály/`]: Array.from({ length: 24 }, (_, i) => video(`${V}Seriály/`, `Časť ${i + 1}.mkv`, { size: GB })),
  [`${V}Domáce videá/`]: [],
  [M]: Array.from({ length: 900 }, (_, i) => ({ ...video(M, `Skladba s poriadne dlhým názvom súboru číslo ${i + 1}.flac`), size: 30e6 })),
  "upnp://": [folder("upnp://", "Jellyfin")],
};

export function createMock({ sources = true } = {}) {
  const state = { volume: 60, muted: false, playlist: [], playing: null, time: 0, speed: 1, audio: 0, sub: 0, subOn: true };
  const calls = [];
  const folders = structuredClone(FOLDERS);
  const hms = (s) => ({ hours: Math.floor(s / 3600), minutes: Math.floor(s / 60) % 60, seconds: Math.floor(s) % 60, milliseconds: 0 });
  const invalid = () => { throw { code: -32602, message: "Invalid params." }; };
  const total = 5400;

  const start = (file, time = 0) => Object.assign(state, { playing: file, time, speed: 1 });
  const methods = {
    "Player.GetActivePlayers": () => (state.playing ? [{ playerid: state.playing.startsWith(M) ? 0 : 1, playertype: "internal", type: state.playing.startsWith(M) ? "audio" : "video" }] : []),
    "Application.GetProperties": () => ({ volume: state.volume, muted: state.muted }),
    "Player.GetProperties": () => ({
      speed: state.speed, time: hms(state.time), totaltime: hms(total), canseek: true,
      audiostreams: [{ index: 0, language: "slk", name: "AC3 5.1" }, { index: 1, language: "eng", name: "DTS-HD MA 5.1" }],
      currentaudiostream: { index: state.audio },
      subtitles: [{ index: 0, language: "slk", name: "" }, { index: 1, language: "eng", name: "" }],
      currentsubtitle: { index: state.sub }, subtitleenabled: state.subOn,
    }),
    "Player.GetItem": () => ({ item: { file: state.playing, label: state.playing.split("/").pop(), title: "", artist: [], showtitle: "", season: -1, episode: -1, art: state.art ?? {} } }),
    "Player.PlayPause": () => ({ speed: (state.speed = state.speed ? 0 : 1) }),
    "Player.Stop": () => { state.playing = null; return "OK"; },
    "Player.Seek": ({ value }) => {
      state.time = value.percentage != null ? (value.percentage / 100) * total : Math.max(0, state.time + value.seconds);
      return {};
    },
    "Player.GoTo": ({ to }) => {
      const next = state.playlist.indexOf(state.playing) + (to === "next" ? 1 : -1);
      if (state.playlist[next]) start(state.playlist[next]);
      return "OK";
    },
    "Player.SetAudioStream": ({ stream }) => { state.audio = stream; return "OK"; },
    "Player.SetSubtitle": ({ subtitle }) => { state.subOn = subtitle !== "off"; if (state.subOn) state.sub = subtitle; return "OK"; },
    "Player.Open": ({ item, options }) => {
      if (item.file) start(item.file, options?.resume ? 2590 : 0);
      else start(state.playlist[item.position]);
      return "OK";
    },
    "Playlist.Clear": () => { state.playlist = []; return "OK"; },
    "Playlist.Add": ({ item }) => { state.playlist.push(...[item].flat().map((i) => i.file)); return "OK"; },
    "XBMC.GetInfoLabels": ({ labels }) => Object.fromEntries(labels.map((label) => [label, {
      "System.FriendlyName": state.name ?? "Obývačka", "System.OSVersionInfo": "LibreELEC (official): 12.0.2 (kernel: Linux 6.6.71)",
      "System.BuildVersion": "21.2 (21.2.0) Git:20250115-5bd6a0ee25", "Network.IPAddress": "192.168.1.20",
    }[label] ?? ""])),
    "Settings.GetSettingValue": () => ({ value: "Obývačka" }),
    "Application.SetVolume": ({ volume }) => (state.volume = volume),
    "Application.SetMute": () => (state.muted = !state.muted),
    "Files.GetSources": ({ media }) => ({
      sources: !sources ? undefined : { video: [{ file: V, label: "Filmy na NAS" }, { file: "smb://STARY-PC/", label: "Starý počítač" }], music: [{ file: M, label: "Hudba na NAS" }] }[media],
    }),
    "Files.GetDirectory": ({ directory }) => ({ files: folders[directory] ?? invalid() }),
  };
  for (const key of ["Up", "Down", "Left", "Right", "Select", "Back", "Home", "ContextMenu", "ShowOSD"]) methods[`Input.${key}`] = () => "OK";

  const answer = ({ id, method, params }) => {
    if (!/Get(Active|Prop|Item)/.test(method)) calls.push([method, params]);
    try {
      if (!methods[method]) throw { code: -32601, message: "Method not found." };
      return { jsonrpc: "2.0", id, result: methods[method](params ?? {}) };
    } catch (error) {
      if (!error.code) throw error;
      return { jsonrpc: "2.0", id, error };
    }
  };

  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://kodi").pathname);
    try {
      const file = join(ROOT, normalize(path === "/" ? "/index.html" : path));
      res.setHeader("Content-Type", TYPES[extname(file)] ?? "application/octet-stream");
      res.end(await readFile(file));
    } catch {
      res.writeHead(404).end();
    }
  });
  // Kodi drops a connection that sends it a message over 64 kB.
  const sockets = new WebSocketServer({ server, maxPayload: 65536 });
  sockets.on("connection", (ws) => ws.on("message", (data) => {
    if (state.silent) return;
    const request = JSON.parse(data);
    ws.send(JSON.stringify(Array.isArray(request) ? request.map(answer) : answer(request)));
  }));
  const stop = () => {
    for (const ws of sockets.clients) ws.terminate();
    server.closeAllConnections();
    server.close();
  };
  return { server, state, calls, folders, answer, stop };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 9090);
  createMock().server.listen(port, () => console.log(`http://localhost:${port}`));
}
