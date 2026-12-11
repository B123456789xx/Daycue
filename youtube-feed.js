import { config } from "./config.js";

const channelIdPattern = /^UC[\w-]{22}$/;
const videoIdPattern = /^[\w-]{11}$/;
const youtube = "https://www.youtube.com";

const publicProxies = [
  { name: "allorigins", build: (target) => `https://api.allorigins.win/raw?url=${encodeURIComponent(target)}` },
  { name: "corsproxy", build: (target) => `https://corsproxy.io/?url=${encodeURIComponent(target)}` },
  { name: "codetabs", build: (target) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(target)}` },
  { name: "corslol", build: (target) => `https://api.cors.lol/?url=${encodeURIComponent(target)}` },
  { name: "thingproxy", build: (target) => `https://thingproxy.freeboard.io/fetch/${target}` },
];

// Jeder Proxy hat einen Wert "score" (gemessene Antwortzeit in ms, gleitender Durchschnitt; Fehler zählen als FAIL_MS).
// Der schnellste kommt zuerst. Die Werte bleiben im Browser gespeichert (HEALTH_TTL_MS), damit nicht bei jedem
// Start wieder zuerst der Proxy dran ist, der gestern ausgefallen ist. Der eigene Proxy startet als Favorit.
const NEUTRAL_MS = 3000;
const OWN_START_MS = 600;
const FAIL_MS = 12000;
const HEALTH_KEY = "daycue-proxy-health-v1";
const HEALTH_TTL_MS = 6 * 60 * 60 * 1000;

const proxies = [
  ...(config.proxyUrl ? [{ name: "own", build: (target) => `${config.proxyUrl}${encodeURIComponent(target)}`, start: OWN_START_MS }] : []),
  ...publicProxies,
].map((proxy) => ({ ...proxy, score: proxy.start ?? NEUTRAL_MS, at: 0 }));

try {
  const saved = JSON.parse(localStorage.getItem(HEALTH_KEY) || "{}");
  for (const proxy of proxies) {
    const entry = saved[proxy.name];
    if (entry && Number.isFinite(entry.score) && Date.now() - entry.at < HEALTH_TTL_MS) {
      proxy.score = Math.min(FAIL_MS, Math.max(50, entry.score));
      proxy.at = entry.at;
    }
  }
} catch {}

let healthTimer = null;
function recordProxy(proxy, ms) {
  proxy.score = Math.round(proxy.score * 0.6 + Math.min(FAIL_MS, ms) * 0.4);
  proxy.at = Date.now();
  clearTimeout(healthTimer);
  healthTimer = setTimeout(() => {
    try {
      localStorage.setItem(HEALTH_KEY, JSON.stringify(Object.fromEntries(proxies.map((p) => [p.name, { score: p.score, at: p.at }]))));
    } catch {}
  }, 400);
}

export class ChannelError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function channelPath(input) {
  const direct = input.match(/^UC[\w-]{22}$/);
  if (direct) return `/channel/${direct[0]}`;
  if (/^@[\p{L}\p{M}\p{N}_.·-]{1,60}$/u.test(input)) return `/${encodeURIComponent(input)}`;

  let url;
  try {
    url = new URL(input.includes("://") ? input : `https://${input}`);
  } catch {
    throw new ChannelError("Gib einen YouTube-Kanallink oder @Namen ein.");
  }
  if (!["http:", "https:"].includes(url.protocol) || !["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname)) {
    throw new ChannelError("Gib einen YouTube-Kanallink oder @Namen ein.");
  }

  if (url.pathname === "/feeds/videos.xml") {
    const id = url.searchParams.get("channel_id");
    if (channelIdPattern.test(id ?? "")) return `/channel/${id}`;
  }
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[0]?.startsWith("@")) return `/${parts[0]}`;
  if (parts[0] === "channel" && channelIdPattern.test(parts[1] ?? "")) return `/channel/${parts[1]}`;
  if (["c", "user"].includes(parts[0]) && parts[1]) return `/${parts[0]}/${parts[1]}`;

  throw new ChannelError("Gib einen Kanallink ein, zum Beispiel youtube.com/@NASA.");
}

const REQUEST_TIMEOUT_MS = 8000;
const HEDGE_DELAY_MS = 2000;
const NOT_FOUND = Symbol("not-found");
const GIVE_UP_AFTER = 8; // so viele Kanäle ohne einen einzigen Erfolg, dann gilt das Laden als gescheitert

// Ein einzelner Proxy-Versuch: Text bei Erfolg, NOT_FOUND bei 404, sonst null.
// penalize=false: Scheitert nur eine HTML-Seite (z. B. Cookie-Abfrage), taugt der Proxy für Feeds trotzdem.
// Die Antwortzeit wird gemerkt. Ein Proxy, der zu langsam war und deshalb abgebrochen wurde, weil ein anderer
// schon geantwortet hat, rutscht ebenfalls nach hinten (sonst würde ein träger Proxy nie bemerkt).
async function tryProxy(proxy, url, validate, cancel, penalize) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onCancel = () => controller.abort();
  cancel.addEventListener("abort", onCancel, { once: true });
  const started = Date.now();
  try {
    const response = await fetch(proxy.build(url), { signal: controller.signal });
    if (response.status === 404) {
      recordProxy(proxy, Date.now() - started);
      return NOT_FOUND;
    }
    const text = response.ok ? await response.text() : "";
    if (text && validate(text)) {
      recordProxy(proxy, Date.now() - started);
      return text;
    }
    if (penalize) recordProxy(proxy, FAIL_MS);
    return null;
  } catch {
    const waited = Date.now() - started;
    if (cancel.aborted) {
      if (penalize && waited > HEDGE_DELAY_MS) recordProxy(proxy, waited);
    } else if (penalize) {
      recordProxy(proxy, FAIL_MS);
    }
    return null;
  } finally {
    clearTimeout(timer);
    cancel.removeEventListener("abort", onCancel);
  }
}

// Startet den ersten Proxy sofort und jeden weiteren, sobald der vorige scheitert oder
// nach HEDGE_DELAY_MS noch nichts da ist. Die erste gültige Antwort gewinnt, der Rest wird abgebrochen.
// validate(text): Manche Proxys antworten bei Überlastung mit 200 und einer Fehlerseite.
// Solche Antworten zählen als Fehler.
function download(url, validate = () => true, { penalize = true } = {}) {
  const order = [...proxies].sort((a, b) => a.score - b.score);
  const stop = new AbortController();

  return new Promise((resolve, reject) => {
    let launched = 0;
    let finished = 0;
    let settled = false;
    let sawNotFound = false;
    let hedge = null;

    const end = (action) => {
      if (settled) return;
      settled = true;
      clearTimeout(hedge);
      stop.abort();
      action();
    };

    const launch = () => {
      clearTimeout(hedge);
      if (settled || launched >= order.length) return;
      const proxy = order[launched++];
      if (launched < order.length) hedge = setTimeout(launch, HEDGE_DELAY_MS);
      tryProxy(proxy, url, validate, stop.signal, penalize).then((result) => {
        finished += 1;
        if (typeof result === "string") {
          end(() => resolve({ ok: true, status: 200, text: result }));
          return;
        }
        if (result === NOT_FOUND) sawNotFound = true;
        if (finished === order.length) {
          end(() => {
            if (sawNotFound) resolve({ ok: false, status: 404, text: "" });
            else reject(new ChannelError("YouTube ist gerade schwer erreichbar. Versuch es noch einmal.", 502));
          });
        } else {
          launch(); // Vorgänger gescheitert: nächsten Proxy sofort starten
        }
      });
    };

    launch();
  });
}

const isFeed = (text) => text.includes("<feed");

function decodeXml(value) {
  const replacements = { amp: "&", lt: "<", gt: ">", apos: "'", quot: '"' };
  return value.trim().replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|apos|quot);/gi, (whole, entity) => {
    if (!entity.startsWith("#")) return replacements[entity] ?? whole;
    const code = entity[1] === "x" ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function field(xml, tag) {
  const match = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"));
  return decodeXml(match?.[1] ?? "");
}

function readFeed(xml, id, includeVideos = true) {
  const firstEntry = xml.indexOf("<entry>");
  const header = firstEntry < 0 ? xml : xml.slice(0, firstEntry);
  const feedChannelId = field(header, "yt:channelId");
  const author = header.match(/<author>([\s\S]*?)<\/author>/i)?.[1] ?? "";
  const title = field(author, "name") || field(header, "title");
  if (![id, id.slice(2)].includes(feedChannelId) || !title) {
    throw new ChannelError("Der Videofeed dieses Kanals war gerade nicht lesbar.", 502);
  }

  const videos = [];
  for (const match of includeVideos ? xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g) : []) {
    const entry = match[1];
    const videoId = field(entry, "yt:videoId");
    const entryTitle = field(entry, "title");
    const published = Date.parse(field(entry, "published"));
    const viewsMatch = entry.match(/<media:statistics[^>]*views="(\d+)"/i);
    const viewCount = viewsMatch ? Number(viewsMatch[1]) : null;
    const watchLink = `href="https://www.youtube.com/watch?v=${videoId}"`;
    if (!videoIdPattern.test(videoId) || !entry.includes(watchLink) || !entryTitle || !Number.isFinite(published) || published > Date.now()) continue;
    videos.push({
      id: videoId,
      title: entryTitle,
      originalTitle: entryTitle,
      channelId: id,
      channel: title,
      published,
      viewCount,
    });
  }
  return { id, title, videos };
}

export async function loadChannel(rawInput) {
  const input = rawInput?.trim() ?? "";
  if (!input || input.length > 350) {
    throw new ChannelError("Gib einen YouTube-Kanal ein.", 400);
  }

  const path = channelPath(input);
  let id = path.startsWith("/channel/") ? path.split("/")[2] : null;
  if (!id) {
    let response;
    try {
      // ucbcb=1 bittet YouTube, die Cookie-Abfrage zu überspringen, die EU-Besuchern sonst statt der Kanalseite gezeigt wird.
      response = await download(
        `${youtube}${path}?ucbcb=1`,
        (text) => /feeds\/videos\.xml\?channel_id=UC|"(?:channelId|externalId)"/i.test(text),
        { penalize: false }
      );
    } catch (error) {
      if (error instanceof ChannelError && error.status === 502) {
        throw new ChannelError("Den Kanalnamen konnte ich gerade nicht auflösen. Füge stattdessen die Kanal-ID (UC…) oder einen Link mit /channel/UC… ein.", 502);
      }
      throw error;
    }
    if (response.status === 404) throw new ChannelError("Diesen YouTube-Kanal habe ich nicht gefunden.", 404);
    if (!response.ok) throw new ChannelError("Der Kanal ließ sich gerade nicht öffnen. Versuch es mit einem Link, der /channel/ enthält.", 502);
    const html = response.text;
    id =
      html.match(/<link\b[^>]*\bhref="[^"]*?\/feeds\/videos\.xml\?channel_id=(UC[\w-]{22})"/i)?.[1] ??
      html.match(/"(?:channelId|externalId)"\s*:\s*"(UC[\w-]{22})"/i)?.[1];
    if (!id) throw new ChannelError("Der Kanal ließ sich nicht zuordnen. Versuch es mit einem Link, der /channel/ enthält.", 404);
  }

  const regularVideos = `UULF${id.slice(2)}`;
  const response = await download(`${youtube}/feeds/videos.xml?playlist_id=${regularVideos}`, isFeed);
  if (response.ok) {
    return readFeed(response.text, id);
  }
  if (response.status === 404) {
    const about = await download(`${youtube}/feeds/videos.xml?channel_id=${id}`, isFeed);
    if (about.ok) {
      return readFeed(about.text, id, false);
    }
  }
  throw new ChannelError("Der Feed für reguläre Videos ist gerade nicht verfügbar. Versuch es später erneut.", 502);
}

// Feed der regulären Videos eines Kanals (eine einzige Anfrage, ohne Zweitversuch über den Kanal-Feed).
export async function loadChannelFeed(id) {
  if (!channelIdPattern.test(id ?? "")) throw new ChannelError("Ungültige Kanal-ID.", 400);
  const response = await download(`${youtube}/feeds/videos.xml?playlist_id=UULF${id.slice(2)}`, isFeed);
  if (!response.ok) throw new ChannelError("Für diesen Kanal gibt es keinen Feed mit regulären Videos.", response.status);
  return readFeed(response.text, id);
}

// Vorab geholte Feeds (feeds.json, erzeugt von GitHub Actions alle 2 Stunden, siehe scripts/fetch-feeds.mjs).
// Rückgabe: { channels: { [id]: { title, videos } }, durations: { [videoId]: Sekunden }, generatedAt } oder null.
// Älter als 3 Tage gilt die Datei als veraltet; dann laufen die Kanäle wieder über die Proxys.
const PREBUILT_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

export async function loadPrebuiltFeeds() {
  try {
    const response = await fetch("./feeds.json", { cache: "no-cache", signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    const data = await response.json();
    if (!data || typeof data.channels !== "object" || !(Date.now() - Number(data.generatedAt) < PREBUILT_MAX_AGE_MS)) return null;
    const channels = {};
    const durations = {};
    for (const [id, channel] of Object.entries(data.channels)) {
      if (!channelIdPattern.test(id) || !Array.isArray(channel?.videos)) continue;
      const title = typeof channel.title === "string" ? channel.title : "";
      const videos = [];
      for (const video of channel.videos) {
        if (!videoIdPattern.test(video?.id ?? "") || typeof video.title !== "string" || !Number.isFinite(video.published)) continue;
        videos.push({
          id: video.id,
          title: video.title,
          originalTitle: video.title,
          channelId: id,
          channel: title,
          published: video.published,
          viewCount: Number.isFinite(video.viewCount) ? video.viewCount : null,
        });
        if (Number.isFinite(video.duration) && video.duration > 0) durations[video.id] = video.duration;
      }
      channels[id] = { title, videos };
    }
    return { channels, durations, generatedAt: Number(data.generatedAt) };
  } catch {
    return null;
  }
}

// Zufällige Reihenfolge der Kanäle, gewichtet nach Priorität (hohe Priorität tendenziell früher).
function weightedOrder(channels, random) {
  const pool = channels.map((channel) => ({ channel, weight: Math.max(1, Number(channel.level) || 3) }));
  const order = [];
  while (pool.length) {
    let draw = random() * pool.reduce((sum, entry) => sum + entry.weight, 0);
    let index = pool.length - 1;
    for (let i = 0; i < pool.length; i += 1) {
      draw -= pool[i].weight;
      if (draw < 0) {
        index = i;
        break;
      }
    }
    order.push(pool.splice(index, 1)[0].channel);
  }
  return order;
}

// Lädt nur so viele Kanäle, wie für die Auswahl nötig sind (statt immer alle 52).
// - Mehrere Kanäle laufen gleichzeitig (concurrency). Sobald genug da ist, geht es sofort weiter: Es wird nicht
//   auf den langsamsten Kanal einer Gruppe gewartet. Nachzügler laufen im Hintergrund weiter und landen im Cache.
// - Nach softDeadlineMs reicht ein kleinerer Vorrat (halb so viele Kanäle/Videos), damit ein einzelner zäher
//   Kanal die Auswahl nicht aufhält.
// cache: { [channelId]: { videos } } gilt für den ganzen Tag, damit "Neu mischen" nichts neu laden muss.
export function loadFeeds(channels = [], {
  cache = {},
  wantVideos = 20,
  wantChannels = 6,
  maxChannels = 18,
  concurrency = 4,
  softDeadlineMs = 8000,
  onProgress = () => {},
  random = Math.random,
} = {}) {
  const active = channels.filter((c) => c && c.id && Number(c.level ?? 3) > 0);
  const order = weightedOrder(active, random);
  const targetChannels = Math.min(wantChannels, active.length);
  const minChannels = Math.min(Math.max(2, Math.ceil(targetChannels / 2)), active.length);
  const minVideos = Math.ceil(wantVideos / 2);
  const videos = [];
  let reached = 0; // Kanäle, die geantwortet haben
  let withVideos = 0; // davon mit mindestens einem Video
  let tried = 0;
  let next = 0;
  let inFlight = 0;
  let finished = false;

  return new Promise((resolve, reject) => {
    let softTimer = null;
    let softPassed = false;

    const take = (channel, feed) => {
      reached += 1;
      if (!feed.videos.length) return;
      withVideos += 1;
      for (const video of feed.videos) {
        videos.push({ ...video, channelId: channel.id, channel: channel.title || feed.title || video.channel });
      }
    };
    const enough = () => videos.length >= wantVideos && withVideos >= targetChannels;
    const goodEnough = () => withVideos >= minChannels && videos.length >= minVideos;

    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(softTimer);
      if (active.length && reached === 0) {
        const hint = config.proxyUrl ? "" : " Tipp: Mit einem eigenen Proxy (siehe README) klappt das Laden zuverlässig und schnell.";
        reject(new ChannelError(`Die Kanäle sind gerade nicht erreichbar. Versuch es später noch einmal.${hint}`, 502));
      } else {
        resolve({ videos, loadedChannels: reached });
      }
    };

    const pump = () => {
      if (finished) return;
      // Hat bisher kein einziger Kanal geantwortet, sind die Proxys wohl down: nach GIVE_UP_AFTER Versuchen aufgeben.
      while (inFlight < concurrency && next < order.length && tried < (reached === 0 ? Math.min(GIVE_UP_AFTER, maxChannels) : maxChannels)) {
        const channel = order[next++];
        if (cache[channel.id]) {
          take(channel, cache[channel.id]);
          if (enough()) return finish();
          continue;
        }
        tried += 1;
        inFlight += 1;
        loadChannelFeed(channel.id)
          .then((feed) => {
            cache[channel.id] = { title: feed.title, videos: feed.videos };
            if (!finished) take(channel, cache[channel.id]); // Nachzügler nur noch im Cache, nicht in der laufenden Auswahl
          })
          .catch(() => {})
          .finally(() => {
            inFlight -= 1;
            if (!finished) onProgress({ ready: withVideos, wanted: targetChannels });
            if (enough() || (softPassed && goodEnough())) finish();
            else pump();
          });
      }
      if (enough() || inFlight === 0) finish();
    };

    softTimer = setTimeout(() => {
      softPassed = true;
      if (goodEnough()) finish();
    }, softDeadlineMs);
    pump();
  });
}

function parseIsoDuration(iso) {
  const match = iso?.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!match) return null;
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const seconds = Number(match[3] || 0);
  const total = hours * 3600 + minutes * 60 + seconds;
  return total > 0 ? total : null;
}

// Videolänge über einen unsichtbaren Embed-Player, der nichts abspielt. Braucht keinen Proxy:
// Der Player meldet seine Dauer per postMessage, genau wie der sichtbare Player in app.js.
function durationViaEmbed(videoId, timeoutMs = 7000) {
  return new Promise((resolve) => {
    if (typeof document === "undefined" || !document.body) {
      resolve(null);
      return;
    }
    const frame = document.createElement("iframe");
    let finished = false;
    let poll = null;
    let timer = null;

    const ping = () => {
      try {
        frame.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: 1, channel: "widget" }), "*");
      } catch {}
    };
    const done = (value) => {
      if (finished) return;
      finished = true;
      clearInterval(poll);
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      frame.remove();
      resolve(value);
    };
    const onMessage = (event) => {
      if (event.source !== frame.contentWindow) return;
      let data = event.data;
      if (typeof data === "string") {
        try {
          data = JSON.parse(data);
        } catch {
          return;
        }
      }
      const seconds = data?.info?.duration;
      if (typeof seconds === "number" && seconds > 0) done(Math.round(seconds));
      else if (data?.event === "onError") done(null);
    };

    window.addEventListener("message", onMessage);
    frame.setAttribute("aria-hidden", "true");
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
    frame.tabIndex = -1;
    // Außerhalb des Bildschirms, aber mit echter Größe (der Player verlangt mindestens 200 × 200 px).
    frame.style.cssText = "position:fixed;left:-9999px;top:0;width:256px;height:256px;border:0;opacity:0;pointer-events:none;";
    const origin = window.location.origin && window.location.origin !== "null" ? `&origin=${encodeURIComponent(window.location.origin)}` : "";
    frame.addEventListener("load", ping);
    frame.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?autoplay=0&controls=0&disablekb=1&fs=0&rel=0&playsinline=1&enablejsapi=1${origin}`;
    document.body.append(frame);
    poll = setInterval(ping, 400);
    timer = setTimeout(() => done(null), timeoutMs);
  });
}

// Zweiter Weg: Videoseite über die Proxys lesen (klappt nur, wenn ein Proxy sie ohne Cookie-Abfrage bekommt).
async function durationViaPage(videoId) {
  try {
    const response = await download(
      `${youtube}/watch?v=${encodeURIComponent(videoId)}&ucbcb=1`,
      (text) => text.includes("lengthSeconds") || text.includes("itemprop=\"duration\""),
      { penalize: false }
    );
    if (!response.ok || !response.text) return null;

    const lengthMatch = response.text.match(/"lengthSeconds"\s*:\s*"(\d+)"/);
    if (lengthMatch) {
      const secs = Number(lengthMatch[1]);
      if (Number.isFinite(secs) && secs > 0) return secs;
    }

    const isoMatch = response.text.match(/itemprop="duration"\s+content="(PT[^"]+)"/i);
    if (isoMatch) return parseIsoDuration(isoMatch[1]);
  } catch {
    // Dauer ist optional – Fehler nicht nach oben werfen
  }
  return null;
}

// Ermittelt die Videolänge in Sekunden für die Vorschaukarte
export async function fetchVideoDuration(videoId) {
  if (!videoIdPattern.test(videoId ?? "")) return null;
  return (await durationViaEmbed(videoId)) ?? (await durationViaPage(videoId));
}

// Aufrufe, Likes und Dislikes für die Vorschaukarte (nur eine leichte Abfrage, ohne Proxy)
export async function fetchVideoStats(videoId) {
  if (!videoIdPattern.test(videoId ?? "")) return null;
  try {
    const response = await fetch(`https://returnyoutubedislikeapi.com/votes?videoId=${encodeURIComponent(videoId)}`, {
      signal: AbortSignal.timeout(6500),
    });
    if (!response.ok) return null;
    const data = await response.json();
    const count = (value) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);
    const views = count(data.viewCount);
    return { likes: count(data.likes), dislikes: count(data.dislikes), viewCount: views && views > 0 ? views : null };
  } catch {
    return null;
  }
}

// Lädt Views, Like-to-Dislike-Ratio & Originaltitel für das gewählte Video
export async function fetchVideoDetails(video) {
  const videoId = typeof video === "string" ? video : video?.id;
  const fallbackTitle = typeof video === "object" ? (video.originalTitle || video.title || "") : "";
  const fallbackChannel = typeof video === "object" ? (video.channel || "") : "";
  const fallbackViews = typeof video === "object" ? (video.viewCount ?? null) : null;

  const details = {
    id: videoId,
    originalTitle: fallbackTitle,
    channel: fallbackChannel,
    viewCount: fallbackViews,
    likes: null,
    dislikes: null,
    likeRatioPercent: null,
    ratioText: null,
  };

  if (!videoId) return details;

  const [rydResult, oembedResult] = await Promise.allSettled([
    fetch(`https://returnyoutubedislikeapi.com/votes?videoId=${encodeURIComponent(videoId)}`, {
      signal: AbortSignal.timeout(6500),
    }).then((r) => (r.ok ? r.json() : null)),
    fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`, {
      signal: AbortSignal.timeout(5500),
    }).then((r) => (r.ok ? r.json() : null)),
  ]);

  if (oembedResult.status === "fulfilled" && oembedResult.value) {
    if (oembedResult.value.title) details.originalTitle = oembedResult.value.title;
    if (oembedResult.value.author_name) details.channel = oembedResult.value.author_name;
  }

  if (rydResult.status === "fulfilled" && rydResult.value) {
    const data = rydResult.value;
    if (typeof data.viewCount === "number" && data.viewCount > 0) {
      details.viewCount = data.viewCount;
    }
    if (typeof data.likes === "number" && typeof data.dislikes === "number") {
      details.likes = data.likes;
      details.dislikes = data.dislikes;
      const total = data.likes + data.dislikes;
      if (total > 0) {
        const pct = (data.likes / total) * 100;
        details.likeRatioPercent = Number(pct.toFixed(1));
        if (data.dislikes > 0) {
          const ratio = Math.round(data.likes / data.dislikes);
          details.ratioText = ratio >= 1 ? `${ratio} : 1` : `1 : ${Math.round(data.dislikes / Math.max(1, data.likes))}`;
        } else {
          details.ratioText = `${data.likes} : 0`;
        }
      }
    }
  }

  return details;
}
