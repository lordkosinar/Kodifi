// A pretend Kodi: serves the add-on and answers the JSON-RPC calls it uses.
// Run it with `node test/mock-kodi.mjs` and open http://localhost:8080.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../webinterface.kodifi/", import.meta.url));
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".woff2": "font/woff2" };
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
    "Player.GetItem": () => ({ item: { file: state.playing, label: state.playing.split("/").pop(), title: "", artist: [], showtitle: "", season: -1, episode: -1, thumbnail: "" } }),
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
    "Application.SetVolume": ({ volume }) => (state.volume = volume),
    "Application.SetMute": () => (state.muted = !state.muted),
    "Files.GetSources": ({ media }) => ({
      sources: !sources ? undefined : { video: [{ file: V, label: "Filmy na NAS" }, { file: "smb://STARY-PC/", label: "Starý počítač" }], music: [{ file: M, label: "Hudba na NAS" }] }[media],
    }),
    "Files.GetDirectory": ({ directory }) => ({ files: FOLDERS[directory] ?? invalid() }),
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
    if (path === "/jsonrpc") {
      const parts = [];
      for await (const part of req) parts.push(part);
      const body = Buffer.concat(parts);
      if (body.length > 65536) return void req.socket.destroy(); // Kodi's own limit
      const request = JSON.parse(body);
      res.setHeader("Content-Type", "application/json");
      return void res.end(JSON.stringify(Array.isArray(request) ? request.map(answer) : answer(request)));
    }
    try {
      const file = join(ROOT, normalize(path === "/" ? "/index.html" : path));
      res.setHeader("Content-Type", TYPES[extname(file)] ?? "application/octet-stream");
      res.end(await readFile(file));
    } catch {
      res.writeHead(404).end();
    }
  });
  return { server, state, calls };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 8080);
  createMock().server.listen(port, () => console.log(`http://localhost:${port}`));
}
