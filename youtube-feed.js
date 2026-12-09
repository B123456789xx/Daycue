const channelIdPattern = /^UC[\w-]{22}$/;
const videoIdPattern = /^[\w-]{11}$/;
const youtube = "https://www.youtube.com";

const corsProxies = [
  (target) => `https://api.allorigins.win/raw?url=${encodeURIComponent(target)}`,
  (target) => `https://corsproxy.io/?url=${encodeURIComponent(target)}`,
  (target) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(target)}`,
];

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

async function download(url) {
  let sawNotFound = false;
  for (const buildProxyUrl of corsProxies) {
    try {
      const response = await fetch(buildProxyUrl(url), {
        signal: AbortSignal.timeout(8500),
      });
      if (response.status === 404) {
        sawNotFound = true;
        continue;
      }
      if (!response.ok) continue;
      const text = await response.text();
      if (!text) continue;
      return { ok: true, status: 200, text };
    } catch {
      // Nächsten Proxy versuchen
    }
  }
  if (sawNotFound) return { ok: false, status: 404, text: "" };
  throw new ChannelError("YouTube ist gerade schwer erreichbar. Versuch es noch einmal.", 502);
}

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
    const response = await download(youtube + path);
    if (response.status === 404) throw new ChannelError("Diesen YouTube-Kanal habe ich nicht gefunden.", 404);
    if (!response.ok) throw new ChannelError("Der Kanal ließ sich gerade nicht öffnen. Versuch es mit einem Link, der /channel/ enthält.", 502);
    const html = response.text;
    id =
      html.match(/<link\b[^>]*\bhref="[^"]*?\/feeds\/videos\.xml\?channel_id=(UC[\w-]{22})"/i)?.[1] ??
      html.match(/"(?:channelId|externalId)"\s*:\s*"(UC[\w-]{22})"/i)?.[1];
    if (!id) throw new ChannelError("Der Kanal ließ sich nicht zuordnen. Versuch es mit einem Link, der /channel/ enthält.", 404);
  }

  const regularVideos = `UULF${id.slice(2)}`;
  const response = await download(`${youtube}/feeds/videos.xml?playlist_id=${regularVideos}`);
  if (response.ok && response.text.includes("<feed")) {
    return readFeed(response.text, id);
  }
  if (response.status === 404 || response.ok) {
    const about = await download(`${youtube}/feeds/videos.xml?channel_id=${id}`);
    if (about.ok && about.text.includes("<feed")) {
      return readFeed(about.text, id, false);
    }
  }
  throw new ChannelError("Der Feed für reguläre Videos ist gerade nicht verfügbar. Versuch es später erneut.", 502);
}

// Lädt alle aktiven Kanäle parallel (mit begrenzter Gleichzeitigkeit)
export async function fetchFeed(channels = []) {
  const active = channels.filter((c) => c && c.id && c.frequency !== "off" && Number(c.level ?? 3) > 0);
  const results = [];
  const batchSize = 6;
  for (let i = 0; i < active.length; i += batchSize) {
    const batch = active.slice(i, i + batchSize);
    const settled = await Promise.allSettled(batch.map((ch) => loadChannel(ch.id)));
    for (let j = 0; j < settled.length; j++) {
      const res = settled[j];
      const ch = batch[j];
      if (res.status === "fulfilled" && Array.isArray(res.value?.videos)) {
        for (const v of res.value.videos) {
          results.push({
            ...v,
            channelId: ch.id,
            channel: ch.title || res.value.title || v.channel,
          });
        }
      }
    }
  }
  return results;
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

// Ermittelt die Videolänge in Sekunden für die Vorschaukarte
export async function fetchVideoDuration(videoId) {
  if (!videoIdPattern.test(videoId ?? "")) return null;
  try {
    const response = await download(`${youtube}/watch?v=${encodeURIComponent(videoId)}`);
    if (!response.ok || !response.text) return null;

    const lengthMatch = response.text.match(/"lengthSeconds"\s*:\s*"(\d+)"/);
    if (lengthMatch) {
      const secs = Number(lengthMatch[1]);
      if (Number.isFinite(secs) && secs > 0) return secs;
    }

    const isoMatch = response.text.match(/itemprop="duration"\s+content="(PT[^"]+)"/i);
    if (isoMatch) {
      return parseIsoDuration(isoMatch[1]);
    }
  } catch {
    // Dauer ist optional – Fehler nicht nach oben werfen
  }
  return null;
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
