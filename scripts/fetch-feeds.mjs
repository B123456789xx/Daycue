// fetch-feeds.mjs — holt die Videofeeds aller Stammkanäle und schreibt sie als feeds.json.
//
// Läuft per GitHub Actions alle 2 Stunden (.github/workflows/pages.yml). Die App liest danach nur noch
// diese eine Datei von der eigenen Seite: kein CORS-Proxy, kein Cloudflare, auf jedem Gerät gleich schnell.
//
// Aufruf:  node scripts/fetch-feeds.mjs <ausgabe.json> [vorige-feeds-url]
// Die vorige Datei (die gerade veröffentlichte feeds.json) liefert bekannte Videolängen und springt ein,
// falls ein Kanal diesmal nicht erreichbar ist.

import { writeFile } from "node:fs/promises";
import { savedChannels } from "../selection.js";

const output = process.argv[2] ?? "feeds.json";
const previousUrl = process.argv[3] ?? "";
const youtube = "https://www.youtube.com";
const videoIdPattern = /^[\w-]{11}$/;
const headers = {
  "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
  "accept-language": "de-DE,de;q=0.9,en;q=0.8",
  cookie: "SOCS=CAI; CONSENT=YES+1",
};
const started = Date.now();
const TIME_BUDGET_MS = 9 * 60 * 1000; // Videolängen nur nachholen, solange der Lauf nicht zu lange dauert
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function get(url, { timeout = 15000, tries = 3 } = {}) {
  let last = null;
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(timeout) });
      if (response.status === 404) return { status: 404, text: "" };
      if (response.ok) return { status: 200, text: await response.text() };
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error.message;
    }
    await sleep(800 * attempt);
  }
  return { status: 0, text: "", error: last };
}

async function pool(items, size, task) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index], index);
    }
  }));
  return results;
}

function decodeXml(value) {
  const named = { amp: "&", lt: "<", gt: ">", apos: "'", quot: '"' };
  return value.trim().replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|apos|quot);/gi, (whole, entity) => {
    if (!entity.startsWith("#")) return named[entity] ?? whole;
    const code = entity[1] === "x" ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

const field = (xml, tag) => decodeXml(xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"))?.[1] ?? "");

function readFeed(xml, id) {
  const firstEntry = xml.indexOf("<entry>");
  const header = firstEntry < 0 ? xml : xml.slice(0, firstEntry);
  const feedChannelId = field(header, "yt:channelId");
  if (![id, id.slice(2)].includes(feedChannelId)) return null;
  const author = header.match(/<author>([\s\S]*?)<\/author>/i)?.[1] ?? "";
  const title = field(author, "name") || field(header, "title");
  const videos = [];
  for (const [, entry] of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const videoId = field(entry, "yt:videoId");
    const videoTitle = field(entry, "title");
    const published = Date.parse(field(entry, "published"));
    const views = entry.match(/<media:statistics[^>]*views="(\d+)"/i);
    if (!videoIdPattern.test(videoId) || !videoTitle || !Number.isFinite(published) || published > Date.now()) continue;
    // Shorts tauchen im Kanal-Feed (Ausweichweg) mit /shorts/-Link auf: die bleiben draußen.
    if (!entry.includes(`href="https://www.youtube.com/watch?v=${videoId}"`)) continue;
    videos.push({ id: videoId, title: videoTitle, published, viewCount: views ? Number(views[1]) : null });
  }
  return { title, videos };
}

async function loadChannel(channel) {
  // UULF… = nur reguläre Videos (keine Shorts, keine Livestreams)
  const regular = await get(`${youtube}/feeds/videos.xml?playlist_id=UULF${channel.id.slice(2)}`);
  if (regular.status === 200) {
    const feed = readFeed(regular.text, channel.id);
    if (feed) return { ...feed, source: "regular" };
  }
  if (regular.status === 404) {
    const all = await get(`${youtube}/feeds/videos.xml?channel_id=${channel.id}`);
    const feed = all.status === 200 ? readFeed(all.text, channel.id) : null;
    if (feed) return { ...feed, source: "channel" };
  }
  return { error: regular.error ?? `HTTP ${regular.status}` };
}

// Längen aller Videos eines Kanals mit einer Anfrage: die Playlist „reguläre Videos“ über YouTubes eigene
// Web-Schnittstelle. Liefert bis zu 100 Videos mit Länge. Klappt das nicht, bleibt der Weg über die Videoseite.
function toSeconds(text) {
  if (/^\d+$/.test(String(text ?? ""))) return Number(text);
  const parts = String(text ?? "").split(":").map(Number);
  if (parts.length < 2 || parts.some((n) => !Number.isFinite(n))) return null;
  return parts.reduce((total, n) => total * 60 + n, 0) || null;
}

async function loadPlaylistDurations(channelId) {
  const found = new Map();
  try {
    const response = await fetch("https://www.youtube.com/youtubei/v1/browse?prettyPrint=false", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        context: { client: { clientName: "WEB", clientVersion: "2.20241201.00.00", hl: "en", gl: "DE" } },
        browseId: `VLUULF${channelId.slice(2)}`,
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) return found;
    (function walk(node) {
      if (!node || typeof node !== "object") return;
      const classic = node.playlistVideoRenderer;
      if (classic?.videoId) {
        const seconds = toSeconds(classic.lengthSeconds ?? classic.lengthText?.simpleText);
        if (seconds) found.set(classic.videoId, seconds);
      }
      if (node.lockupViewModel) {
        const text = JSON.stringify(node.lockupViewModel);
        const id = text.match(/"contentId":"([\w-]{11})"/)?.[1];
        const seconds = toSeconds(text.match(/"text":"(\d+:\d{2}(?::\d{2})?)"/)?.[1]);
        if (id && seconds) found.set(id, seconds);
        return;
      }
      for (const value of Object.values(node)) walk(value);
    })(await response.json());
  } catch {}
  return found;
}

async function loadDuration(id) {
  const page = await get(`${youtube}/watch?v=${id}&hl=en&ucbcb=1`, { timeout: 12000, tries: 2 });
  const seconds = Number(page.text.match(/"lengthSeconds"\s*:\s*"(\d+)"/)?.[1]);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

let previous = null;
if (previousUrl) {
  try {
    const response = await fetch(previousUrl, { signal: AbortSignal.timeout(15000) });
    if (response.ok) previous = await response.json();
  } catch {}
}
const knownDurations = new Map();
for (const channel of Object.values(previous?.channels ?? {})) {
  for (const video of channel.videos ?? []) if (video.duration > 0) knownDurations.set(video.id, video.duration);
}

const results = await pool(savedChannels, 6, async (channel) => [channel, await loadChannel(channel)]);
const channels = {};
const failed = [];
for (const [channel, result] of results) {
  if (result.videos) {
    channels[channel.id] = { title: result.title || channel.title, fetchedAt: Date.now(), videos: result.videos };
  } else {
    failed.push(`${channel.title}: ${result.error}`);
    const old = previous?.channels?.[channel.id];
    if (old) channels[channel.id] = { ...old, stale: true };
  }
}

// Videolängen: bekannte übernehmen, sonst pro Kanal eine Playlist-Abfrage, Rest einzeln (neueste zuerst)
const allVideos = Object.values(channels).flatMap((channel) => channel.videos);
const needsLookup = Object.entries(channels).filter(([, channel]) =>
  !channel.stale && channel.videos.some((video) => !knownDurations.has(video.id))
);
await pool(needsLookup, 6, async ([id]) => {
  for (const [videoId, seconds] of await loadPlaylistDurations(id)) knownDurations.set(videoId, seconds);
});
const missing = [];
for (const video of allVideos) {
  if (knownDurations.has(video.id)) video.duration = knownDurations.get(video.id);
  else missing.push(video);
}
missing.sort((a, b) => b.published - a.published);
let durationErrors = 0;
await pool(missing.slice(0, 120), 3, async (video) => {
  if (Date.now() - started > TIME_BUDGET_MS) return;
  const seconds = await loadDuration(video.id);
  if (seconds) video.duration = seconds;
  else durationErrors += 1;
});

const fresh = Object.values(channels).filter((channel) => !channel.stale).length;
const data = {
  version: 1,
  generatedAt: Date.now(),
  channelCount: savedChannels.length,
  freshChannels: fresh,
  channels,
};
await writeFile(output, JSON.stringify(data));

const withDuration = allVideos.filter((video) => video.duration).length;
console.log(`Kanäle: ${fresh}/${savedChannels.length} frisch geladen, ${Object.keys(channels).length} in der Datei.`);
console.log(`Videos: ${allVideos.length}, davon ${withDuration} mit Länge (${missing.length} neu abgefragt, ${durationErrors} ohne Ergebnis).`);
console.log(`Dauer: ${Math.round((Date.now() - started) / 1000)} s.`);
if (failed.length) console.log(`Nicht erreichbar:\n  ${failed.join("\n  ")}`);
if (!Object.keys(channels).length) {
  console.error("Kein einziger Kanal geladen und keine vorige Datei: Abbruch.");
  process.exit(1);
}
