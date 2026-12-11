// app.js — Hauptsteuerung für DayCue

import { fetchVideoDetails, fetchVideoDuration, fetchVideoStats, loadChannel, loadFeeds, loadPrebuiltFeeds } from "./youtube-feed.js";
import {
  buildSlateKey,
  getQuotaWindowStatus,
  levelToPriorityId,
  pickDailyVideos,
  PRIORITY_OPTIONS,
  priorityIdToLevel,
  sanitizeChannels,
  WEEKDAY_DISPLAY_ORDER,
  WEEKDAY_LABELS,
} from "./selection.js";
import {
  getDailyQuota,
  getRemainingReshuffles,
  getStreak,
  getTodayPicks,
  getTodayString,
  hasRelapsedToday,
  isDayLocked,
  loadState,
  normalizeLater,
  reportRelapse,
  saveState,
} from "./day-store.js";

let appState = null;
let deferredInstallPrompt = null;
let channelSearchQuery = "";
let slateJob = null;
let bannerKind = null;
let prebuiltIds = null; // Kanäle, die feeds.json enthält (null = Datei nicht verfügbar)
const startDay = getTodayString();

const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// ---------------------------------------------------------------------------------------------
// Formatierung
// ---------------------------------------------------------------------------------------------

function formatDuration(seconds) {
  if (!seconds || typeof seconds !== "number") return "";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function formatViews(views) {
  if (typeof views !== "number" || !Number.isFinite(views) || views <= 0) {
    return "Aufrufe nicht verfügbar";
  }
  return `${new Intl.NumberFormat("de-DE").format(views)} Aufrufe`;
}

function formatUploadDate(ts) {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("de-DE", { day: "numeric", month: "short", year: "numeric" });
}

function formatCompactCount(num) {
  if (typeof num !== "number" || !Number.isFinite(num)) return "–";
  return new Intl.NumberFormat("de-DE", { notation: "compact", maximumFractionDigits: 1 }).format(num);
}

// Kurze Zahlen für die Vorschaukarten: 950, 4,5 Tsd., 120 Tsd., 1,2 Mio.
function formatShortCount(num) {
  if (typeof num !== "number" || !Number.isFinite(num) || num < 0) return null;
  const nf = (value, digits) => new Intl.NumberFormat("de-DE", { maximumFractionDigits: digits }).format(value);
  if (num < 1000) return nf(num, 0);
  if (num < 999500) return `${nf(num / 1000, num < 10000 ? 1 : 0)} Tsd.`;
  if (num < 999500000) return `${nf(num / 1e6, num < 1e7 ? 1 : 0)} Mio.`;
  return `${nf(num / 1e9, 1)} Mrd.`;
}

function formatDateHeading() {
  return new Date().toLocaleDateString("de-DE", {
    timeZone: "Europe/Berlin",
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

function formatDateTime(ts) {
  return new Date(ts).toLocaleString("de-DE", {
    timeZone: "Europe/Berlin",
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatRemainingDuration(ms) {
  const totalMinutes = Math.max(1, Math.floor(ms / 60000));
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days} T ${hours} Std.`;
  if (hours > 0) return `${hours} Std. ${minutes} Min.`;
  return `${minutes} Min.`;
}

// ---------------------------------------------------------------------------------------------
// Oberfläche: Theme, Banner, Statistik
// ---------------------------------------------------------------------------------------------

function applyTheme(theme) {
  const resolved = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", resolved);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute("content", resolved === "dark" ? "#111112" : "#f5f5f7");
  try {
    localStorage.setItem("daycue-theme", resolved); // wird vor dem ersten Rendern gelesen (kein Aufblitzen)
  } catch {}
}

function showBanner(msg, kind = "info") {
  const box = $("status-banner");
  if (!msg) return clearBanner();
  bannerKind = kind;
  box.textContent = msg;
  box.classList.remove("hidden");
}

function clearBanner(kind) {
  if (kind && bannerKind !== kind) return;
  bannerKind = null;
  const box = $("status-banner");
  box.textContent = "";
  box.classList.add("hidden");
}

function updateStatsFooter() {
  const picks = getTodayPicks(appState).length;
  const quota = getDailyQuota(appState.settings);
  const streak = getStreak(appState);

  $("stat-streak").textContent = `${streak} ${streak === 1 ? "Tag" : "Tage"} im Fokus`;
  $("stat-today").textContent = `${picks} / ${quota}`;
  $("stat-watched").textContent = String(appState.watchedIds.length);
  $("stat-later").textContent = String(appState.later.length);
  $("channel-count").textContent = String(appState.settings.channels.length);

  const relapse = $("btn-relapse");
  const done = hasRelapsedToday(appState);
  relapse.disabled = done;
  relapse.textContent = done ? "Rückfall notiert" : "Doch YouTube geschaut";
}

function updateReshuffleButton() {
  const btn = $("btn-refresh-slate");
  const remaining = getRemainingReshuffles(appState);
  btn.disabled = remaining <= 0 || Boolean(slateJob);
  btn.textContent = `Neu mischen (${remaining}× übrig)`;
}

// ---------------------------------------------------------------------------------------------
// Tagesauswahl
// ---------------------------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const durationJobs = new Map();
const statsTried = new Set();
const DURATION_BUDGET_MS = 4000; // so lange wartet die Auswahl höchstens auf unbekannte Videolängen
let durationActive = 0;
const durationWaiters = [];
let saveTimer = null;

// Spätere Änderungen (Längen, Likes) gesammelt speichern
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void saveState(appState), 1200);
}

async function withDurationSlot(task) {
  if (durationActive >= 3) await new Promise((resolve) => durationWaiters.push(resolve));
  durationActive += 1;
  try {
    return await task();
  } finally {
    durationActive -= 1;
    durationWaiters.shift()?.();
  }
}

const durationOf = (video) => (typeof video?.duration === "number" ? video.duration : appState.durations[video?.id]);

// Trägt neue Daten in die gespeicherte Auswahl ein und aktualisiert die Karte, falls sie schon sichtbar ist.
function updateSlateVideo(id, patch) {
  for (const video of appState.slate?.videos ?? []) {
    if (video.id === id) Object.assign(video, patch);
  }
  refreshCard(id);
  scheduleSave();
}

// Jedes Video wird pro Sitzung nur einmal nach seiner Länge gefragt.
function ensureDuration(id) {
  const known = appState.durations[id];
  if (typeof known === "number") return Promise.resolve(known);
  if (!durationJobs.has(id)) {
    durationJobs.set(
      id,
      withDurationSlot(() => fetchVideoDuration(id)).then((seconds) => {
        if (!seconds) return null;
        appState.durations[id] = seconds;
        updateSlateVideo(id, { duration: seconds });
        return seconds;
      })
    );
  }
  return durationJobs.get(id);
}

// Wartet höchstens bis zur Frist auf die Längen. Was dann noch fehlt, wird im Hintergrund weitergeladen
// und erscheint auf der Karte, sobald es da ist.
async function resolveDurations(videos, deadline) {
  const jobs = Promise.all(videos.map((video) => ensureDuration(video.id)));
  await Promise.race([jobs, sleep(Math.max(0, deadline - Date.now()))]);
}

async function buildSlate(force, today, key) {
  const loadingEl = $("loading-state");
  const loadingText = loadingEl.querySelector(".moon-loader-text");
  loadingText.textContent = "Lade Videos";
  loadingEl.classList.remove("hidden");
  if (!force) $("video-grid").replaceChildren();
  updateReshuffleButton();

  try {
    const settings = appState.settings;
    const channels = settings.channels;
    const hasActive = channels.some((c) => Number(c.level) > 0);
    const hasLater = appState.later.some((v) => (v.addedDay ?? "") < today);
    if (!hasActive && !hasLater) return [];

    const feedCache = appState.feedCache?.day === today ? appState.feedCache : { day: today, channels: {} };
    appState.feedCache = feedCache;

    // 1. Vorab geholte Feeds von der eigenen Seite (feeds.json): alle Kanäle auf einmal, ohne Proxy.
    const prebuilt = await loadPrebuiltFeeds();
    prebuiltIds = prebuilt ? new Set(Object.keys(prebuilt.channels)) : null;
    const active = channels.filter((c) => Number(c.level) > 0);
    let candidates = [];
    if (prebuilt) {
      Object.assign(appState.durations, prebuilt.durations);
      for (const channel of active) {
        const feed = prebuilt.channels[channel.id];
        if (!feed) continue;
        feedCache.channels[channel.id] = feed;
        for (const video of feed.videos) candidates.push({ ...video, channel: channel.title || feed.title || video.channel });
      }
    }

    // 2. Kanäle, die nicht in feeds.json stehen (z. B. in der App neu hinzugefügt), wie bisher über die Proxys.
    const missing = active.filter((c) => !prebuilt?.channels[c.id]);
    if (missing.length) {
      try {
        const { videos } = await loadFeeds(missing, {
          cache: feedCache.channels,
          wantVideos: prebuilt ? Math.min(missing.length * 6, 30) : settings.count * 4,
          wantChannels: prebuilt ? Math.min(missing.length, 6) : settings.count + 3,
          softDeadlineMs: prebuilt ? 4000 : 8000,
          onProgress: ({ ready, wanted }) => {
            loadingText.textContent = `Lade Videos … ${ready} von ${wanted} Kanälen`;
          },
        });
        candidates.push(...videos);
      } catch (err) {
        if (!candidates.length) throw err; // ohne feeds.json und ohne Proxy gibt es gar nichts
      }
    }

    // Beim Neu-Mischen bleiben die bisherigen Vorschläge draußen.
    const excluded = new Set(force && Array.isArray(appState.slate?.videos) ? appState.slate.videos.filter((v) => !v.later).map((v) => v.id) : []);
    const limit = settings.maxMinutes > 0 ? settings.maxMinutes * 60 : 0;
    const deadline = Date.now() + DURATION_BUDGET_MS;

    let result = { videos: [], laterShownIds: [] };
    for (let round = 0; round < 4; round += 1) {
      result = pickDailyVideos({
        candidates,
        channels,
        settings,
        watchedIds: appState.watchedIds,
        shownIds: appState.shownIds,
        laterVideos: appState.later,
        excludeIds: [...excluded],
        durations: appState.durations,
        today,
      });
      await resolveDurations(result.videos.filter((v) => !v.later), deadline);
      const tooLong = result.videos.filter((v) => limit && durationOf(v) > limit && !v.later);
      if (!tooLong.length) break;
      tooLong.forEach((v) => excluded.add(v.id));
    }

    const videos = result.videos
      .filter((v) => v.later || !(limit && durationOf(v) > limit))
      .map((v) => ({ ...v, duration: durationOf(v) }));

    if (force) {
      appState.reshuffles = {
        day: today,
        count: (appState.reshuffles?.day === today ? Number(appState.reshuffles.count) || 0 : 0) + 1,
      };
    }
    appState.slate = { day: today, key, videos };
    appState.shownIds = Array.from(new Set([...appState.shownIds, ...videos.filter((v) => !v.later).map((v) => v.id)])).slice(-5000);
    appState.later = appState.later.map((item) => (result.laterShownIds.includes(item.id) ? { ...item, lastShown: today } : item));
    await saveState(appState);
    updateStatsFooter();
    return videos;
  } finally {
    loadingEl.classList.add("hidden");
  }
}

async function ensureTodaySlate(force = false) {
  const today = getTodayString();
  const key = buildSlateKey(appState.settings);
  const cached = appState.slate;
  if (!force && cached && cached.day === today && cached.key === key && Array.isArray(cached.videos) && cached.videos.length > 0) {
    return cached.videos;
  }
  if (!slateJob) {
    slateJob = buildSlate(force, today, key).finally(() => {
      slateJob = null;
      updateReshuffleButton();
    });
  }
  return slateJob;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const ICON_THUMB_UP = "M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3";
const ICON_THUMB_DOWN = "M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17";

function createStat(text, title, iconPath) {
  const item = el("span", "card-stat");
  item.title = title;
  if (iconPath) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", iconPath);
    svg.append(path);
    item.append(svg);
  }
  item.append(document.createTextNode(text));
  return item;
}

// Aufrufe, Likes und Dislikes unter dem Titel. Was noch nicht geladen ist, fehlt einfach und erscheint später.
function buildCardStats(video) {
  const nodes = [];
  const views = formatShortCount(video.viewCount);
  const likes = formatShortCount(video.likes);
  const dislikes = formatShortCount(video.dislikes);
  if (views !== null) nodes.push(createStat(`${views} Aufrufe`, "Aufrufe"));
  if (likes !== null) nodes.push(createStat(likes, "Likes", ICON_THUMB_UP));
  if (dislikes !== null) nodes.push(createStat(dislikes, "Dislikes", ICON_THUMB_DOWN));
  return nodes;
}

// Füllt Längen-Pille und Statistikzeile einer Karte (beim Erstellen und wenn später Daten eintreffen).
function renderCardDetails(card, video) {
  const thumb = card.querySelector(".thumb-wrap");
  const seconds = durationOf(video);
  const text = formatDuration(seconds);
  let pill = thumb.querySelector(".duration-pill");
  if (text) {
    if (!pill) {
      pill = el("span", "duration-pill");
      thumb.append(pill);
    }
    pill.textContent = text;
  }
  card.querySelector(".card-stats").replaceChildren(...buildCardStats(video));
}

function refreshCard(id) {
  const video = appState.slate?.videos?.find((v) => v.id === id);
  if (!video) return;
  for (const card of document.querySelectorAll("#video-grid .video-card")) {
    if (card.dataset.videoId === id) renderCardDetails(card, video);
  }
}

function createVideoCard(video) {
  const saved = appState.later.some((v) => v.id === video.id);
  const card = el("article", "video-card");
  card.dataset.videoId = video.id;

  const thumb = el("div", "thumb-wrap");
  const img = document.createElement("img");
  img.src = `https://i.ytimg.com/vi/${encodeURIComponent(video.id)}/hqdefault.jpg`;
  img.alt = "";
  img.loading = "lazy";
  img.addEventListener("error", () => img.classList.add("hidden"));
  thumb.append(img);
  if (video.later) thumb.append(el("span", "later-badge", "Von deiner Merkliste"));
  else if (saved) thumb.append(el("span", "later-badge", "Für morgen gemerkt"));

  const body = el("div", "card-body");
  const meta = el("div", "card-meta-top");
  meta.append(el("span", "card-channel", video.channel || "YouTube"));
  const dateText = formatUploadDate(video.published);
  if (dateText) meta.append(el("span", "card-date", dateText));

  const actions = el("div", "card-actions");
  const pick = el("button", "btn btn-primary pick-btn", "Ansehen");
  pick.type = "button";
  pick.addEventListener("click", () => handlePickVideo(video));
  actions.append(pick);
  if (!video.later) {
    const later = el("button", `btn btn-secondary later-btn${saved ? " is-saved" : ""}`, saved ? "Gemerkt ✓" : "Für morgen");
    later.type = "button";
    later.title = "Für morgen merken";
    later.addEventListener("click", () => toggleLaterVideo(video));
    actions.append(later);
  }

  body.append(meta, el("h2", "card-title", video.title), el("div", "card-stats"), actions);
  card.append(thumb, body);
  renderCardDetails(card, video);
  return card;
}

// Holt fehlende Likes/Dislikes und Videolängen im Hintergrund nach. Jede Karte füllt sich, sobald ihre Daten da sind.
function enrichCards(videos) {
  for (const video of videos) {
    if (!video?.id) continue;
    if (typeof video.likes !== "number" && !statsTried.has(video.id)) {
      statsTried.add(video.id);
      void fetchVideoStats(video.id).then((stats) => {
        if (!stats) return;
        const patch = { likes: stats.likes, dislikes: stats.dislikes };
        if (typeof video.viewCount !== "number" && stats.viewCount) patch.viewCount = stats.viewCount;
        Object.assign(video, patch);
        updateSlateVideo(video.id, patch);
      });
    }
    void ensureDuration(video.id);
  }
}

function renderVideos(videos = appState.slate?.videos ?? []) {
  const grid = $("video-grid");
  const pickedIds = new Set(getTodayPicks(appState).map((v) => v.id));
  const open = videos.filter((v) => !pickedIds.has(v.id));
  grid.replaceChildren(...open.map(createVideoCard));
  enrichCards(open);
  if (open.length) {
    clearBanner("slate");
  } else if (!pickedIds.size) {
    const hasActive = appState.settings.channels.some((c) => Number(c.level) > 0);
    showBanner(
      hasActive
        ? "Aktuell wurden keine passenden neuen Videos für deine Filter gefunden."
        : "Es ist kein Kanal aktiv. Füge in den Einstellungen Kanäle hinzu oder stelle ihre Priorität höher.",
      "slate"
    );
  }
}

async function toggleLaterVideo(video) {
  if (appState.later.some((v) => v.id === video.id)) {
    appState.later = appState.later.filter((v) => v.id !== video.id);
  } else {
    if (appState.later.length >= 50) {
      showBanner("Deine Merkliste ist voll (50). Entferne zuerst ein Video.", "slate");
      return;
    }
    appState.later.push({
      id: video.id,
      title: video.title,
      originalTitle: video.originalTitle || video.title,
      channelId: video.channelId,
      channel: video.channel,
      published: video.published ?? null,
      viewCount: video.viewCount ?? null,
      duration: video.duration,
      addedDay: getTodayString(), // erscheint frühestens morgen in der Auswahl
    });
  }
  await saveState(appState);
  updateStatsFooter();
  renderVideos();
}

// ---------------------------------------------------------------------------------------------
// Videowahl, Tageskontingent & Sperre
// ---------------------------------------------------------------------------------------------

function handlePickVideo(video) {
  const lock = isDayLocked(appState);
  const picks = getTodayPicks(appState);
  if (lock.locked) {
    updateLockAndSlateVisibility();
    return;
  }
  if (picks.some((v) => v.id === video.id)) return;

  const quota = getDailyQuota(appState.settings);
  const left = quota - picks.length - 1;
  let question = "Dieses Video ansehen?";
  if (appState.settings.block) {
    if (left <= 0) question += quota === 1 ? " Es ist dann dein einziges Video heute." : " Es ist dann dein letztes Video heute.";
    else question += ` Du kannst heute noch ${left} ${left === 1 ? "weiteres" : "weitere"} wählen.`;
  }
  if (!window.confirm(question)) return;

  const today = getTodayString();
  appState.picks = { day: today, videos: [...picks, video] };
  if (!appState.watchedIds.includes(video.id)) appState.watchedIds.push(video.id);
  appState.later = appState.later.filter((v) => v.id !== video.id);

  // Alles Sichtbare sofort, noch im Klick-Ereignis (so darf der Player automatisch starten).
  showVideoInPlayer(video, true);
  $("player-section").scrollIntoView({ behavior: "smooth", block: "start" });
  renderVideos();
  updateLockAndSlateVisibility();
  updateStatsFooter();
  void saveState(appState);
  void loadVideoDetails(video);
}

function updateLockAndSlateVisibility() {
  const lock = isDayLocked(appState);
  const picks = getTodayPicks(appState);
  const slateSection = $("slate-section");
  const lockSection = $("lock-section");

  slateSection.classList.toggle("hidden", lock.locked);
  if (!lock.locked) {
    lockSection.classList.add("hidden");
    clearBanner("quota");
    return;
  }
  if (picks.length === 0) {
    $("lock-reason").textContent = lock.reason;
    lockSection.classList.remove("hidden");
    clearBanner("quota");
  } else {
    lockSection.classList.add("hidden");
    showBanner(`${lock.reason} Morgen gibt es neue Vorschläge.`, "quota");
  }
}

// ---------------------------------------------------------------------------------------------
// Player
// ---------------------------------------------------------------------------------------------

const ytIframe = $("yt-player");
const frameWrap = $("player-frame-wrap");
const touchShield = $("player-touch-shield");
const shieldOverlay = $("player-shield-overlay");
const customControls = $("player-custom-controls");
const btnPlayPause = $("ctrl-play-pause");
const scrubber = $("ctrl-scrubber");
const timeCurEl = $("ctrl-time-current");
const timeTotEl = $("ctrl-time-total");
const btnMute = $("ctrl-mute");
const volumeSlider = $("ctrl-volume");
const btnCaptions = $("ctrl-captions");
const btnSettings = $("ctrl-settings");
const btnSkip = $("ctrl-skip");
const playerMenu = $("player-menu");
const playerToast = $("player-toast");
const segmentsEl = $("ctrl-segments");
const ytOrigins = new Set(["https://www.youtube-nocookie.com", "https://www.youtube.com"]);

// YouTube wählt die Qualität nach der Größe des Rahmens (der Befehl setPlaybackQuality wird ignoriert).
// Deshalb wird der Rahmen in der gewünschten Auflösung gezeichnet und auf die sichtbare Größe verkleinert.
const QUALITY_SIZES = { auto: null, 1080: [1920, 1080], 720: [1280, 720], 480: [854, 480], 360: [640, 360] };
const QUALITY_LABELS = [["auto", "Auto"], ["1080", "1080p"], ["720", "720p"], ["480", "480p"], ["360", "360p"]];
const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
const SPONSOR_CATEGORIES = { sponsor: "Sponsor", selfpromo: "Eigenwerbung", interaction: "Abo-Aufruf" };
const PLAYER_PREFS_KEY = "daycue-player";

let ytDuration = 0;
let ytCurrentTime = 0;
let ytPlaying = false;
let ytEverPlayed = false;
let ytMuted = false;
let ytVolume = 100;
let ytRate = 1;
let ytReady = false;
let isScrubbing = false;
let handshakeTimer = null;
let autoplayCheckTimer = null;
let toastTimer = null;
let activeVideoId = null;
let loadedEmbedId = null;
let captionTracks = [];
let sponsorSegments = [];
let sponsorAllowed = null; // Abschnitt, in den du selbst gesprungen bist: wird dann nicht übersprungen
let lastSkipAt = 0;
let lastPlayerState = null;
const playerPrefs = loadPlayerPrefs();

function loadPlayerPrefs() {
  const defaults = { volume: 100, muted: false, captions: false, captionLang: null, rate: 1, quality: "auto", sponsorSkip: true };
  try {
    const raw = JSON.parse(localStorage.getItem(PLAYER_PREFS_KEY) || "{}");
    const prefs = { ...defaults, ...raw };
    if (!(prefs.quality in QUALITY_SIZES)) prefs.quality = "auto";
    if (!RATES.includes(prefs.rate)) prefs.rate = 1;
    prefs.volume = Math.max(0, Math.min(100, Number(prefs.volume) || 0));
    return prefs;
  } catch {
    return defaults;
  }
}

function savePlayerPrefs() {
  try {
    localStorage.setItem(PLAYER_PREFS_KEY, JSON.stringify(playerPrefs));
  } catch {}
}

let chromeMaskTimer = null;
// Deckt YouTubes kurz eingeblendete Titel- und Empfehlungsleisten ab (siehe .yt-chrome-awake in app.css).
function maskYoutubeChrome(ms = 4500) {
  frameWrap.classList.add("yt-chrome-awake");
  clearTimeout(chromeMaskTimer);
  chromeMaskTimer = setTimeout(() => frameWrap.classList.remove("yt-chrome-awake"), ms);
}

function sendYtCommand(func, args = []) {
  maskYoutubeChrome();
  try {
    ytIframe.contentWindow?.postMessage(JSON.stringify({ event: "command", func, args }), "*");
  } catch {}
}

function updateScrubberUI() {
  timeCurEl.textContent = formatDuration(Math.floor(ytCurrentTime)) || "0:00";
  if (ytDuration > 0) {
    timeTotEl.textContent = formatDuration(Math.floor(ytDuration)) || "0:00";
    if (!isScrubbing) {
      scrubber.value = String(Math.min(1000, Math.max(0, Math.round((ytCurrentTime / ytDuration) * 1000))));
    }
  }
  btnPlayPause.textContent = ytPlaying ? "❚❚" : "▶";
  const silent = ytMuted || ytVolume === 0;
  btnMute.textContent = silent ? "🔇" : ytVolume < 50 ? "🔉" : "🔊";
  if (document.activeElement !== volumeSlider) volumeSlider.value = String(silent ? 0 : ytVolume);
  btnCaptions.setAttribute("aria-pressed", String(playerPrefs.captions));
}

function showPlayerToast(text, ms = 2200) {
  playerToast.textContent = text;
  playerToast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => playerToast.classList.add("hidden"), ms);
}

function showShield(kind = "play") {
  const replay = kind === "replay";
  $("shield-icon-play").classList.toggle("hidden", replay);
  $("shield-icon-replay").classList.toggle("hidden", !replay);
  shieldOverlay.setAttribute("aria-label", replay ? "Noch einmal ansehen" : "Abspielen");
  shieldOverlay.classList.remove("hidden");
}

// --- YouTube-Werbung vor dem Video ----------------------------------------------------------------
// Läuft ein Werbespot, meldet YouTube für das eigentliche Video keinen Fortschritt. Bleibt das nach dem Start
// einige Sekunden so, bietet DayCue an, die Klicksperre kurz zu lösen. Sobald dein Video läuft, ist sie wieder zu.

let adWatchTimer = null;

function watchForAd() {
  clearTimeout(adWatchTimer);
  const videoId = activeVideoId;
  adWatchTimer = setTimeout(() => {
    if (activeVideoId === videoId && !ytEverPlayed && shieldOverlay.classList.contains("hidden")) $("player-ad-unlock").classList.remove("hidden");
  }, 4000);
}

function setAdUnlocked(on) {
  frameWrap.classList.toggle("ad-unlocked", on);
  $("player-ad-unlock").textContent = on ? "Fertig, Sperre wieder an" : "Werbung? Überspringen-Knopf freigeben";
  if (on) showPlayerToast("Klicks frei: Tippe bei YouTube auf „Überspringen“", 4000);
}

function endAdUnlock() {
  clearTimeout(adWatchTimer);
  $("player-ad-unlock").classList.add("hidden");
  setAdUnlocked(false);
}

// Rahmengröße für die gewählte Qualität setzen und auf die sichtbare Fläche einpassen.
function applyFrameSize() {
  const size = QUALITY_SIZES[playerPrefs.quality];
  if (!size) {
    Object.assign(ytIframe.style, { width: "", height: "", transform: "", left: "", top: "" });
    return;
  }
  const [w, h] = size;
  const boxW = frameWrap.clientWidth || w;
  const boxH = frameWrap.clientHeight || h;
  const scale = Math.min(boxW / w, boxH / h);
  Object.assign(ytIframe.style, {
    width: `${w}px`,
    height: `${h}px`,
    transform: `scale(${scale})`,
    left: `${(boxW - w * scale) / 2}px`,
    top: `${(boxH - h * scale) / 2}px`,
  });
}

// --- Untertitel ---------------------------------------------------------------------------------

function pickCaptionTrack() {
  if (!captionTracks.length) return null;
  const wanted = [playerPrefs.captionLang, "de", "en"].filter(Boolean);
  for (const code of wanted) {
    const hit = captionTracks.find((t) => t.languageCode === code) || captionTracks.find((t) => t.languageCode?.split("-")[0] === code.split("-")[0]);
    if (hit) return hit;
  }
  return captionTracks[0];
}

function applyCaptions() {
  if (playerPrefs.captions) {
    sendYtCommand("loadModule", ["captions"]);
    const track = pickCaptionTrack();
    if (track) sendYtCommand("setOption", ["captions", "track", { languageCode: track.languageCode }]);
  } else {
    sendYtCommand("unloadModule", ["captions"]);
    sendYtCommand("unloadModule", ["cc"]);
  }
}

function setCaptions(on, lang) {
  playerPrefs.captions = on;
  if (lang) playerPrefs.captionLang = lang;
  savePlayerPrefs();
  applyCaptions();
  if (on && ytReady && !captionTracks.length) showPlayerToast("Für dieses Video gibt es keine Untertitel");
  updateScrubberUI();
  renderPlayerMenu();
}

// --- Werbung im Video (SponsorBlock) ------------------------------------------------------------
// Bezahlte Abschnitte im Video selbst kennt YouTube nicht; die Community-Datenbank SponsorBlock schon.
// Abgefragt wird nur ein 4-stelliger Hash-Anfang der Video-ID, SponsorBlock erfährt also nicht, welches Video läuft.

async function loadSponsorSegments(videoId) {
  sponsorSegments = [];
  sponsorAllowed = null;
  renderSegmentMarks();
  try {
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(videoId));
    const prefix = [...new Uint8Array(hash)].slice(0, 2).map((b) => b.toString(16).padStart(2, "0")).join("");
    const categories = encodeURIComponent(JSON.stringify(Object.keys(SPONSOR_CATEGORIES)));
    const response = await fetch(`https://sponsor.ajay.app/api/skipSegments/${prefix}?categories=${categories}`, {
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) return;
    const list = await response.json();
    const entry = Array.isArray(list) ? list.find((v) => v.videoID === videoId) : null;
    if (activeVideoId !== videoId || !entry) return;
    sponsorSegments = (entry.segments || [])
      .filter((seg) => seg.actionType === "skip" && Array.isArray(seg.segment) && seg.segment[1] - seg.segment[0] >= 1)
      .map((seg) => ({ id: seg.UUID, start: seg.segment[0], end: seg.segment[1], category: seg.category }))
      .sort((x, y) => x.start - y.start);
    renderSegmentMarks();
    renderPlayerMenu();
  } catch {}
}

function renderSegmentMarks() {
  const total = ytDuration || 0;
  segmentsEl.replaceChildren(
    ...(total > 0 ? sponsorSegments : []).map((seg) => {
      const mark = el("span");
      mark.style.left = `${(seg.start / total) * 100}%`;
      mark.style.width = `${Math.max(0.4, ((seg.end - seg.start) / total) * 100)}%`;
      return mark;
    })
  );
}

function currentSponsorSegment() {
  return sponsorSegments.find((seg) => ytCurrentTime >= seg.start && ytCurrentTime < seg.end - 0.4) || null;
}

function skipSegment(seg, automatic) {
  lastSkipAt = Date.now();
  ytCurrentTime = seg.end;
  sendYtCommand("seekTo", [seg.end, true]);
  btnSkip.classList.add("hidden");
  const label = SPONSOR_CATEGORIES[seg.category] || "Werbung";
  showPlayerToast(`${label} ${automatic ? "automatisch " : ""}übersprungen (${formatDuration(Math.round(seg.end - seg.start))})`);
}

function checkSponsorSegments() {
  const seg = currentSponsorSegment();
  if (sponsorAllowed && seg?.id !== sponsorAllowed) sponsorAllowed = null;
  if (!seg || !ytPlaying || seg.id === sponsorAllowed) {
    btnSkip.classList.add("hidden");
    return;
  }
  if (playerPrefs.sponsorSkip) {
    if (Date.now() - lastSkipAt > 1200) skipSegment(seg, true);
  } else {
    btnSkip.textContent = `${SPONSOR_CATEGORIES[seg.category] || "Werbung"} überspringen ›`;
    btnSkip.classList.remove("hidden");
  }
}

// --- Einstellungsmenü ---------------------------------------------------------------------------

function menuButtons(container, items) {
  container.replaceChildren(
    ...items.map(([label, pressed, onClick]) => {
      const button = el("button", "", label);
      button.type = "button";
      button.setAttribute("aria-pressed", String(pressed));
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        onClick();
      });
      return button;
    })
  );
}

function renderPlayerMenu() {
  const captionItems = [["Aus", !playerPrefs.captions, () => setCaptions(false)]];
  const active = playerPrefs.captions ? pickCaptionTrack() : null;
  for (const track of captionTracks) {
    const label = (track.displayName || track.languageName || track.languageCode).replace(/ \(automatisch erzeugt\)/i, " (auto)");
    captionItems.push([label, active?.languageCode === track.languageCode, () => setCaptions(true, track.languageCode)]);
  }
  if (!captionTracks.length) captionItems.push(["An", playerPrefs.captions, () => setCaptions(true)]);
  menuButtons($("menu-captions"), captionItems);

  menuButtons(
    $("menu-quality"),
    QUALITY_LABELS.map(([key, label]) => [label, playerPrefs.quality === key, () => setQuality(key)])
  );
  menuButtons(
    $("menu-rate"),
    RATES.map((rate) => [`${rate.toLocaleString("de-DE")}×`, ytRate === rate, () => setRate(rate)])
  );

  const found = sponsorSegments.length;
  menuButtons($("menu-sponsor"), [
    ["Automatisch überspringen", playerPrefs.sponsorSkip, () => setSponsorSkip(true)],
    ["Nur Knopf zeigen", !playerPrefs.sponsorSkip, () => setSponsorSkip(false)],
  ]);
  const note = el(
    "span",
    "player-menu-note",
    found ? `${found} Abschnitt${found === 1 ? "" : "e"} in diesem Video (gelb auf der Zeitleiste)` : "In diesem Video sind keine Sponsor-Abschnitte bekannt."
  );
  $("menu-sponsor").append(note);
}

function setRate(rate) {
  playerPrefs.rate = rate;
  ytRate = rate;
  savePlayerPrefs();
  sendYtCommand("setPlaybackRate", [rate]);
  renderPlayerMenu();
}

function setSponsorSkip(on) {
  playerPrefs.sponsorSkip = on;
  savePlayerPrefs();
  renderPlayerMenu();
  checkSponsorSegments();
}

function setQuality(key) {
  if (playerPrefs.quality === key) return;
  playerPrefs.quality = key;
  savePlayerPrefs();
  renderPlayerMenu();
  applyFrameSize();
  // YouTube übernimmt eine neue Rahmengröße nicht zuverlässig im laufenden Video: an gleicher Stelle neu laden.
  const video = getTodayPicks(appState).find((v) => v.id === activeVideoId);
  if (video) reloadEmbed(video, ytPlaying, Math.floor(ytCurrentTime));
  showPlayerToast(key === "auto" ? "Qualität: automatisch" : `Qualität: ${key}p (falls das Video sie hat)`);
}

function setMenuOpen(open) {
  playerMenu.classList.toggle("hidden", !open);
  btnSettings.setAttribute("aria-expanded", String(open));
  if (open) renderPlayerMenu();
}

// Alles, was YouTube beim Laden zurücksetzt, nach jedem (Neu-)Start wieder anwenden.
function applyPlayerPrefs() {
  sendYtCommand("setVolume", [playerPrefs.volume]);
  sendYtCommand(playerPrefs.muted ? "mute" : "unMute");
  ytVolume = playerPrefs.volume;
  ytMuted = playerPrefs.muted;
  if (playerPrefs.rate !== 1) sendYtCommand("setPlaybackRate", [playerPrefs.rate]);
  applyCaptions();
  updateScrubberUI();
}

function resetPlayerControlState(initialDuration = 0, startAt = 0) {
  ytDuration = initialDuration || 0;
  ytCurrentTime = startAt;
  ytPlaying = false;
  ytEverPlayed = false;
  ytReady = false;
  isScrubbing = false;
  btnSkip.classList.add("hidden");
  scrubber.value = "0";
  updateScrubberUI();
}

function startYoutubeHandshake() {
  if (handshakeTimer) clearInterval(handshakeTimer);
  let attempts = 0;
  handshakeTimer = setInterval(() => {
    attempts += 1;
    try {
      ytIframe.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: 1, channel: "widget" }), "*");
    } catch {}
    if (attempts > 40) {
      clearInterval(handshakeTimer);
      handshakeTimer = null;
    }
  }, 250);
}

function handleYtMessage(event) {
  if (event.source !== ytIframe.contentWindow || !ytOrigins.has(event.origin)) return;
  let data = event.data;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch {
      return;
    }
  }
  if (!data || typeof data !== "object") return;
  if (handshakeTimer && (data.event === "initialDelivery" || data.event === "infoDelivery" || data.event === "onReady")) {
    clearInterval(handshakeTimer);
    handshakeTimer = null;
  }
  if (data.event === "onReady" && !ytReady) {
    ytReady = true;
    applyPlayerPrefs();
  }

  const info = data.info;
  if (!info || typeof info !== "object") return;
  if (typeof info.duration === "number" && info.duration > 0 && info.duration !== ytDuration) {
    ytDuration = info.duration;
    renderSegmentMarks();
  }
  if (typeof info.currentTime === "number" && info.currentTime >= 0 && Date.now() - lastSkipAt > 800) ytCurrentTime = info.currentTime;
  if (typeof info.muted === "boolean") ytMuted = info.muted;
  if (typeof info.volume === "number") ytVolume = info.volume;
  if (typeof info.playbackRate === "number") ytRate = info.playbackRate;
  if (info.captions && Array.isArray(info.captions.tracklist)) {
    captionTracks = info.captions.tracklist.filter((t) => t && t.languageCode);
    if (!playerMenu.classList.contains("hidden")) renderPlayerMenu();
  }

  if (typeof info.playerState === "number") {
    const state = info.playerState;
    if (state !== lastPlayerState) maskYoutubeChrome();
    lastPlayerState = state;
    if (state === 1 || state === 2 || state === 0) {
      ytPlaying = state === 1;
      customControls.classList.remove("hidden");
      if (state === 1) {
        ytEverPlayed = true;
        endAdUnlock();
        clearTimeout(autoplayCheckTimer);
        shieldOverlay.classList.add("hidden");
      } else if (state === 2) {
        showShield("play");
      } else {
        // Ende: Der Schirm verdeckt YouTubes Endbildschirm mit weiteren Videos vollständig.
        showShield("replay");
      }
    }
  }
  checkSponsorSegments();
  updateScrubberUI();
}

function embedUrl(videoId, autoplay, startAt = 0) {
  const params = new URLSearchParams({
    autoplay: autoplay ? "1" : "0",
    controls: "0",
    disablekb: "1",
    fs: "0",
    rel: "0",
    modestbranding: "1",
    iv_load_policy: "3",
    playsinline: "1",
    enablejsapi: "1",
    hl: "de",
    cc_lang_pref: playerPrefs.captionLang || "de",
  });
  if (playerPrefs.captions) params.set("cc_load_policy", "1");
  if (startAt > 0) params.set("start", String(startAt));
  if (window.location.origin && window.location.origin !== "null") params.set("origin", window.location.origin);
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?${params}`;
}

function setPlayerMeta(video, details) {
  const date = formatUploadDate(details?.published ?? video.published);
  $("player-original-title").textContent = details?.originalTitle || video.originalTitle || video.title;
  $("player-channel").textContent = details?.channel || video.channel || "YouTube";
  $("player-published").textContent = date;
  $("player-published").classList.toggle("hidden", !date);
  $("player-published-dot").classList.toggle("hidden", !date);
  $("player-views").textContent = formatViews(details?.viewCount ?? video.viewCount);

  if (!details) {
    $("player-ratio-value").textContent = "–";
    $("player-ratio-counts").textContent = "Wird ermittelt …";
    $("player-ratio-fill").style.width = "100%";
  } else if (typeof details.likeRatioPercent === "number") {
    $("player-ratio-value").textContent = `${details.likeRatioPercent.toLocaleString("de-DE")} % Likes (${details.ratioText})`;
    $("player-ratio-fill").style.width = `${Math.max(4, Math.min(100, details.likeRatioPercent))}%`;
    $("player-ratio-counts").textContent = `${formatCompactCount(details.likes)} Likes · ${formatCompactCount(details.dislikes)} Dislikes`;
  } else {
    $("player-ratio-value").textContent = "Keine Daten";
    $("player-ratio-counts").textContent = "Bewertungen nicht verfügbar";
    $("player-ratio-fill").style.width = "100%";
  }
}

function reloadEmbed(video, autoplay, startAt = 0) {
  loadedEmbedId = video.id;
  captionTracks = [];
  resetPlayerControlState(video.duration || 0, startAt);
  // Der Schutzschirm liegt ab sofort über dem Rahmen, auch während YouTube noch lädt.
  touchShield.classList.remove("hidden");
  customControls.classList.remove("hidden");
  shieldOverlay.classList.add("hidden");
  applyFrameSize();
  maskYoutubeChrome(6000);
  ytIframe.src = embedUrl(video.id, autoplay, startAt);
  startYoutubeHandshake();
  clearTimeout(autoplayCheckTimer);
  endAdUnlock();
  if (autoplay) {
    watchForAd();
    // Blockiert der Browser den automatischen Start, erscheint ein eigener Startknopf statt YouTubes Vorschaubild.
    autoplayCheckTimer = setTimeout(() => {
      if (!ytPlaying && !ytEverPlayed && activeVideoId === video.id && !frameWrap.classList.contains("ad-unlocked")) showShield("play");
    }, 3500);
  } else {
    showShield("play");
  }
}

// Zeigt das Video an. Lädt den Player nur neu, wenn ein anderes Video dran ist.
function showVideoInPlayer(video, autoplay) {
  const changed = activeVideoId !== video.id;
  activeVideoId = video.id;
  const cached = appState.videoDetailsCache?.[video.id];
  setPlayerMeta(video, cached ?? null);

  if (loadedEmbedId === video.id) {
    if (autoplay) sendYtCommand("playVideo");
  } else {
    reloadEmbed(video, autoplay);
  }
  if (changed) void loadSponsorSegments(video.id);
  $("player-section").classList.remove("hidden");
  renderPickTabs();
}

async function loadVideoDetails(video) {
  let details = appState.videoDetailsCache?.[video.id];
  const complete = details && typeof details.viewCount === "number" && typeof details.likeRatioPercent === "number";
  if (!complete) {
    details = await fetchVideoDetails(video);
    if (typeof details.viewCount === "number" || typeof details.likeRatioPercent === "number") {
      appState.videoDetailsCache[video.id] = details;
      await saveState(appState);
    }
  }
  if (activeVideoId === video.id) setPlayerMeta(video, details);
}

function renderPickTabs() {
  const picks = getTodayPicks(appState);
  const box = $("pick-tabs");
  box.classList.toggle("hidden", picks.length < 2);
  box.replaceChildren(
    ...picks.map((video, index) => {
      const tab = el("button", "btn btn-secondary btn-sm pick-tab", `${index + 1}. ${video.title}`);
      tab.type = "button";
      tab.title = video.title;
      tab.setAttribute("aria-pressed", String(video.id === activeVideoId));
      tab.addEventListener("click", () => {
        if (video.id === activeVideoId) return;
        showVideoInPlayer(video, false);
        void loadVideoDetails(video);
      });
      return tab;
    })
  );
}

function bindPlayerEvents() {
  ytIframe.addEventListener("load", () => {
    if (ytIframe.getAttribute("src")) startYoutubeHandshake();
  });
  window.addEventListener("message", handleYtMessage);

  const play = () => {
    shieldOverlay.classList.add("hidden");
    if (!ytEverPlayed) watchForAd();
    if (ytDuration > 0 && ytCurrentTime >= ytDuration - 1) sendYtCommand("seekTo", [0, true]);
    sendYtCommand("playVideo");
  };
  const togglePlayPause = () => {
    if (ytPlaying) sendYtCommand("pauseVideo");
    else play();
  };
  touchShield.addEventListener("click", () => {
    if (!playerMenu.classList.contains("hidden")) setMenuOpen(false);
    else togglePlayPause();
  });
  touchShield.addEventListener("dblclick", () => btnFullscreen.click());
  btnPlayPause.addEventListener("click", togglePlayPause);
  $("ctrl-back").addEventListener("click", () => seekTo(Math.max(0, ytCurrentTime - 5)));
  $("ctrl-forward").addEventListener("click", () => seekTo(Math.min(ytDuration || Infinity, ytCurrentTime + 5)));
  $("player-ad-unlock").addEventListener("click", () => setAdUnlocked(!frameWrap.classList.contains("ad-unlocked")));
  shieldOverlay.addEventListener("click", () => {
    setMenuOpen(false);
    play();
  });

  scrubber.addEventListener("input", () => {
    isScrubbing = true;
    if (ytDuration > 0) {
      timeCurEl.textContent = formatDuration(Math.floor((Number(scrubber.value) / 1000) * ytDuration)) || "0:00";
    }
  });
  scrubber.addEventListener("change", () => {
    if (ytDuration > 0) seekTo((Number(scrubber.value) / 1000) * ytDuration);
    isScrubbing = false;
  });

  btnMute.addEventListener("click", toggleMute);
  volumeSlider.addEventListener("input", () => {
    const volume = Number(volumeSlider.value);
    ytVolume = volume;
    ytMuted = volume === 0;
    playerPrefs.volume = volume;
    playerPrefs.muted = volume === 0;
    savePlayerPrefs();
    sendYtCommand("setVolume", [volume]);
    sendYtCommand(volume === 0 ? "mute" : "unMute");
    updateScrubberUI();
  });

  btnCaptions.addEventListener("click", () => setCaptions(!playerPrefs.captions));
  btnSettings.addEventListener("click", () => setMenuOpen(playerMenu.classList.contains("hidden")));
  btnSkip.addEventListener("click", () => {
    const seg = currentSponsorSegment();
    if (seg) skipSegment(seg, false);
  });
  playerMenu.addEventListener("click", (event) => event.stopPropagation());
  document.addEventListener("click", (event) => {
    if (!playerMenu.classList.contains("hidden") && !playerMenu.contains(event.target) && event.target !== btnSettings) {
      setMenuOpen(false);
    }
  });

  // iPhones erlauben Vollbild nur für Video-Elemente, dort wäre der Knopf wirkungslos.
  const btnFullscreen = $("ctrl-fullscreen");
  if (!frameWrap.requestFullscreen) {
    btnFullscreen.classList.add("hidden");
  } else {
    btnFullscreen.addEventListener("click", () => {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else frameWrap.requestFullscreen().catch(() => {});
    });
  }
  new ResizeObserver(() => applyFrameSize()).observe(frameWrap);

  // Tastatur wie gewohnt: Leertaste/K Pause, ←/→ 5 s, ↑/↓ Lautstärke, M Ton, C Untertitel, F Vollbild.
  document.addEventListener("keydown", (event) => {
    if ($("player-section").classList.contains("hidden") || !ytIframe.getAttribute("src")) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    if (target?.closest?.("input:not([type=range]), textarea, select, dialog[open], [contenteditable]")) return;
    const key = event.key.toLowerCase();
    const actions = {
      " ": togglePlayPause,
      k: togglePlayPause,
      arrowleft: () => seekTo(Math.max(0, ytCurrentTime - 5)),
      arrowright: () => seekTo(Math.min(ytDuration || Infinity, ytCurrentTime + 5)),
      arrowup: () => changeVolume(10),
      arrowdown: () => changeVolume(-10),
      m: toggleMute,
      c: () => setCaptions(!playerPrefs.captions),
      f: () => btnFullscreen.click(),
      escape: () => setMenuOpen(false),
    };
    const action = actions[key];
    if (!action) return;
    if (target?.type === "range" && key.startsWith("arrow")) return;
    if (key === " " && target?.closest?.("button")) return;
    event.preventDefault();
    action();
  });
}

function seekTo(seconds) {
  ytCurrentTime = seconds;
  // Wer selbst in einen Sponsor-Abschnitt springt, will ihn wohl sehen: dieser wird dann nicht übersprungen.
  sponsorAllowed = currentSponsorSegment()?.id ?? null;
  lastSkipAt = Date.now();
  sendYtCommand("seekTo", [seconds, true]);
  updateScrubberUI();
}

function toggleMute() {
  const mute = !(ytMuted || ytVolume === 0);
  if (!mute && ytVolume === 0) {
    ytVolume = 50;
    sendYtCommand("setVolume", [50]);
  }
  sendYtCommand(mute ? "mute" : "unMute");
  ytMuted = mute;
  playerPrefs.muted = mute;
  playerPrefs.volume = ytVolume;
  savePlayerPrefs();
  updateScrubberUI();
}

function changeVolume(delta) {
  const volume = Math.max(0, Math.min(100, (ytMuted ? 0 : ytVolume) + delta));
  ytVolume = volume;
  ytMuted = volume === 0;
  playerPrefs.volume = volume;
  playerPrefs.muted = volume === 0;
  savePlayerPrefs();
  sendYtCommand("setVolume", [volume]);
  sendYtCommand(volume === 0 ? "mute" : "unMute");
  showPlayerToast(`Lautstärke ${volume} %`, 900);
  updateScrubberUI();
}

// ---------------------------------------------------------------------------------------------
// Einstellungen
// ---------------------------------------------------------------------------------------------

// Rendert die 3-Tage-Sperre + 24h-Änderungsfenster im Einstellungs-Modal
function renderQuotaSettingsSection() {
  const windowInfo = getQuotaWindowStatus(appState.quotaUnlockRequestAt);
  const statusBox = $("quota-lock-banner");
  const requestBtn = $("btn-request-quota-unlock");
  const saveQuotaBtn = $("btn-save-quota");
  const weekdayGrid = $("weekday-grid");

  $("setting-count").value = appState.settings.count ?? 5;
  $("setting-max-minutes").value = appState.settings.maxMinutes ?? 60;
  $("setting-cutoff-hour").value = appState.settings.cutoffHour ?? 21;
  $("setting-block").checked = Boolean(appState.settings.block);

  const isUnlocked = windowInfo.status === "open";
  for (const id of ["setting-count", "setting-max-minutes", "setting-cutoff-hour", "setting-block"]) {
    $(id).disabled = !isUnlocked;
  }

  statusBox.className = "quota-status-box";
  if (windowInfo.status === "locked") {
    statusBox.textContent = "Gesperrt: Kontingent-Änderungen sind geschützt. Klicke auf „Änderung anfragen“, um den 3-Tage-Timer zu starten.";
    requestBtn.disabled = false;
    requestBtn.textContent = "Änderung anfragen";
    saveQuotaBtn.classList.add("hidden");
  } else if (windowInfo.status === "waiting") {
    statusBox.classList.add("is-waiting");
    statusBox.textContent = `Wartezeit läuft: Das 24h-Änderungsfenster öffnet am ${formatDateTime(windowInfo.opensAt)} (in ${formatRemainingDuration(windowInfo.remainingMs)}).`;
    requestBtn.disabled = true;
    requestBtn.textContent = "Wartezeit aktiv";
    saveQuotaBtn.classList.add("hidden");
  } else if (windowInfo.status === "open") {
    statusBox.classList.add("is-open");
    statusBox.textContent = `24h-Änderungsfenster offen! Schließt am ${formatDateTime(windowInfo.closesAt)} (noch ${formatRemainingDuration(windowInfo.remainingMs)}).`;
    requestBtn.disabled = true;
    requestBtn.textContent = "Fenster offen";
    saveQuotaBtn.classList.remove("hidden");
  } else {
    statusBox.textContent = "Das 24h-Änderungsfenster ist abgelaufen. Du kannst bei Bedarf eine neue 3-Tage-Anfrage starten.";
    requestBtn.disabled = false;
    requestBtn.textContent = "Erneut anfragen";
    saveQuotaBtn.classList.add("hidden");
  }

  weekdayGrid.replaceChildren();
  const picks = appState.settings.picks;
  for (const dayIdx of WEEKDAY_DISPLAY_ORDER) {
    const cell = el("label", "weekday-cell");
    const input = document.createElement("input");
    input.type = "number";
    input.min = "0"; // 0 = YouTube-freier Tag
    input.max = "10";
    input.dataset.dayIdx = String(dayIdx);
    input.value = String(picks[dayIdx] ?? 1);
    input.disabled = !isUnlocked;
    cell.append(el("span", "", WEEKDAY_LABELS[dayIdx]), input);
    weekdayGrid.append(cell);
  }
}

function renderChannelList() {
  const listEl = $("channel-list");
  const channels = appState.settings.channels;
  $("modal-channel-count").textContent = String(channels.length);

  const q = channelSearchQuery.trim().toLowerCase();
  const filtered = q ? channels.filter((c) => c.title.toLowerCase().includes(q) || c.id.toLowerCase().includes(q)) : channels;

  listEl.replaceChildren(
    ...filtered.map((ch) => {
      const li = el("li", "channel-item");
      const meta = el("div", "channel-meta");
      meta.append(el("strong", "", ch.title), el("span", "channel-id", ch.id));
      if (prebuiltIds && !prebuiltIds.has(ch.id)) {
        // Steht nicht in selection.js, wird also nicht vorab geholt, sondern langsamer über die Proxys geladen.
        meta.append(el("span", "channel-id", "Nicht im Vorab-Abruf: in selection.js eintragen, damit er zuverlässig lädt"));
      }

      const controls = el("div", "channel-controls");
      const select = el("select", "priority-select");
      select.setAttribute("aria-label", `Priorität für ${ch.title}`);
      const current = levelToPriorityId(ch.level);
      for (const opt of PRIORITY_OPTIONS) {
        const option = el("option", "", opt.label);
        option.value = opt.id;
        option.selected = opt.id === current;
        select.append(option);
      }
      select.addEventListener("change", async () => {
        ch.level = priorityIdToLevel(select.value);
        await saveState(appState);
      });

      const remove = el("button", "btn btn-ghost btn-sm remove-ch-btn", "✕");
      remove.type = "button";
      remove.title = "Kanal entfernen";
      remove.addEventListener("click", async () => {
        appState.settings.channels = appState.settings.channels.filter((c) => c.id !== ch.id);
        await saveState(appState);
        updateStatsFooter();
        renderChannelList();
      });

      controls.append(select, remove);
      li.append(meta, controls);
      return li;
    })
  );
}

// ---------------------------------------------------------------------------------------------
// App-Installation
// ---------------------------------------------------------------------------------------------

function setupPWAInstall() {
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  const installBtn = $("btn-install");
  const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  if (isStandalone) return;

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    installBtn.classList.remove("hidden");
  });

  installBtn.addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    installBtn.classList.add("hidden");
  });
}

// ---------------------------------------------------------------------------------------------
// Ereignisse
// ---------------------------------------------------------------------------------------------

function bindEvents() {
  const dialog = $("settings-dialog");
  bindPlayerEvents();

  $("btn-theme").addEventListener("click", async () => {
    appState.theme = appState.theme === "dark" ? "light" : "dark";
    applyTheme(appState.theme);
    await saveState(appState);
  });

  $("btn-settings").addEventListener("click", () => {
    renderQuotaSettingsSection();
    renderChannelList();
    dialog.showModal();
  });
  $("btn-close-settings").addEventListener("click", () => dialog.close());

  $("btn-relapse").addEventListener("click", async () => {
    if (hasRelapsedToday(appState)) return;
    if (!window.confirm("Rückfall für heute notieren? Dein Streak beginnt morgen von vorn.")) return;
    reportRelapse(appState);
    await saveState(appState);
    updateStatsFooter();
  });

  // 3-Tage-Anfrage starten
  $("btn-request-quota-unlock").addEventListener("click", async () => {
    const info = getQuotaWindowStatus(appState.quotaUnlockRequestAt);
    if (info.status === "locked" || info.status === "expired") {
      appState.quotaUnlockRequestAt = Date.now();
      await saveState(appState);
      renderQuotaSettingsSection();
    }
  });

  // Kontingent innerhalb des offenen 24h-Fensters speichern
  $("btn-save-quota").addEventListener("click", async () => {
    if (getQuotaWindowStatus(appState.quotaUnlockRequestAt).status !== "open") {
      renderQuotaSettingsSection();
      return;
    }
    const clamp = (value, min, max, fallback) => {
      const number = Number(value);
      return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
    };
    const settings = appState.settings;
    settings.count = clamp($("setting-count").value, 1, 10, 5);
    settings.maxMinutes = clamp($("setting-max-minutes").value, 5, 240, 60);
    settings.cutoffHour = clamp($("setting-cutoff-hour").value, 0, 23, 21);
    settings.block = $("setting-block").checked;
    const newPicks = [...settings.picks];
    document.querySelectorAll("#weekday-grid input[data-day-idx]").forEach((input) => {
      newPicks[Number(input.dataset.dayIdx)] = clamp(input.value, 0, 10, 1);
    });
    settings.picks = newPicks;
    appState.quotaUnlockRequestAt = null; // Fenster nach Speichern wieder schließen
    await saveState(appState);

    renderQuotaSettingsSection();
    updateStatsFooter();
    updateLockAndSlateVisibility();
    // Wurde die Anzahl oder maximale Länge geändert, hat sich der Schlüssel geändert: neue Auswahl laden.
    refreshSlate();
  });

  // Kanal hinzufügen über @Name, Link oder UC-ID
  $("add-channel-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = $("new-channel-input");
    const feedback = $("channel-feedback");
    const btn = $("btn-add-channel");
    const raw = input.value.trim();
    if (!raw) return;

    btn.disabled = true;
    feedback.textContent = "Kanal wird gesucht …";
    feedback.classList.remove("hidden");

    try {
      const channelData = await loadChannel(raw);
      if (appState.settings.channels.some((c) => c.id === channelData.id)) {
        feedback.textContent = `„${channelData.title}“ ist bereits gespeichert.`;
      } else {
        appState.settings.channels.unshift({ id: channelData.id, title: channelData.title, level: 3 });
        await saveState(appState);
        updateStatsFooter();
        renderChannelList();
        feedback.textContent = `„${channelData.title}“ hinzugefügt.`;
        input.value = "";
      }
    } catch (err) {
      feedback.textContent = err.message || "Kanal konnte nicht geladen werden.";
    } finally {
      btn.disabled = false;
    }
  });

  $("channel-search").addEventListener("input", (e) => {
    channelSearchQuery = e.target.value;
    renderChannelList();
  });

  // „Neu mischen“: 1× pro Tag. Der Versuch zählt erst, wenn die neue Auswahl wirklich geladen wurde.
  $("btn-refresh-slate").addEventListener("click", async () => {
    if (getRemainingReshuffles(appState) <= 0 || slateJob) return;
    try {
      const videos = await ensureTodaySlate(true);
      renderVideos(videos);
    } catch (err) {
      showBanner(`Neu mischen hat nicht geklappt: ${err.message} Dein Versuch bleibt erhalten.`, "slate");
    } finally {
      updateReshuffleButton();
    }
  });

  // Backup Export / Import
  $("btn-export-json").addEventListener("click", () => {
    const { feedCache, ...backup } = appState;
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `daycue-backup-${getTodayString()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  $("input-import-json").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const ids = (list) => (Array.isArray(list) ? list.filter((id) => /^[\w-]{11}$/.test(id ?? "")) : []);
      appState.watchedIds = Array.from(new Set([...appState.watchedIds, ...ids(parsed.watchedIds)]));
      appState.shownIds = Array.from(new Set([...appState.shownIds, ...ids(parsed.shownIds)]));
      if (Array.isArray(parsed.later)) appState.later = normalizeLater([...appState.later, ...parsed.later]);
      if (Array.isArray(parsed.settings?.channels)) {
        const imported = sanitizeChannels(parsed.settings.channels);
        if (imported.length) appState.settings.channels = imported;
      }
      const days = (list) => (Array.isArray(list) ? list.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d ?? "")) : []);
      appState.stats.relapses = Array.from(new Set([...appState.stats.relapses, ...days(parsed.stats?.relapses)])).sort();
      if (/^\d{4}-\d{2}-\d{2}$/.test(parsed.stats?.firstDay ?? "") && parsed.stats.firstDay < appState.stats.firstDay) {
        appState.stats.firstDay = parsed.stats.firstDay;
      }
      await saveState(appState);
      updateStatsFooter();
      renderChannelList();
      showBanner("Backup erfolgreich importiert.");
    } catch {
      showBanner("Die Backup-Datei konnte nicht gelesen werden.");
    } finally {
      e.target.value = "";
    }
  });

  // Tageswechsel und Sperrzeit auch dann beachten, wenn die App lange offen bleibt
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (getTodayString() !== startDay) location.reload();
    else updateLockAndSlateVisibility();
  });
  setInterval(() => {
    if (getTodayString() !== startDay) location.reload();
    else updateLockAndSlateVisibility();
  }, 60_000);
}

async function refreshSlate() {
  if (isDayLocked(appState).locked) return;
  try {
    renderVideos(await ensureTodaySlate(false));
  } catch (err) {
    showBanner(`Fehler beim Laden der Kanäle: ${err.message}`, "slate");
  }
}

async function init() {
  $("today-label").textContent = formatDateHeading();
  appState = await loadState();
  applyTheme(appState.theme);
  bindEvents();
  setupPWAInstall();
  updateStatsFooter();
  updateReshuffleButton();

  const picks = getTodayPicks(appState);
  if (picks.length) {
    const last = picks[picks.length - 1];
    showVideoInPlayer(last, false);
    void loadVideoDetails(last);
  }
  updateLockAndSlateVisibility();
  await refreshSlate();
}

init();
