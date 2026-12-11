// day-store.js — Persistenz (IndexedDB + localStorage), Streak, Merkliste & Sperrlogik

import {
  DEFAULT_SETTINGS,
  INITIAL_SHOWN_IDS,
  INITIAL_WATCHED_IDS,
  sanitizeChannels,
  savedChannels,
} from "./selection.js";

const DB_NAME = "daycue-db";
const DB_VERSION = 2;
const STORE_NAME = "state";
const STATE_KEY = "daycue_v4_state";

const TIME_ZONE = "Europe/Berlin";
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const VIDEO_ID_PATTERN = /^[\w-]{11}$/;
const MAX_LATER = 50;
const MAX_DURATIONS = 3000;

// ---------------------------------------------------------------------------------------------
// Zeit: Tageswechsel, Sperrzeit und Wochentag richten sich immer nach deutscher Zeit
// ---------------------------------------------------------------------------------------------

const berlinFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
  weekday: "short",
});
const WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function berlinParts(date = new Date()) {
  const parts = {};
  for (const { type, value } of berlinFormat.formatToParts(date)) parts[type] = value;
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour) % 24,
    weekday: WEEKDAY_INDEX[parts.weekday] ?? 0,
  };
}

export function getTodayString(date = new Date()) {
  return berlinParts(date).day;
}

function dayToUtc(day) {
  const [y, m, d] = day.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function shiftDay(day, delta) {
  return new Date(dayToUtc(day) + delta * 86400000).toISOString().slice(0, 10);
}

function daysBetween(from, to) {
  return Math.round((dayToUtc(to) - dayToUtc(from)) / 86400000);
}

// ---------------------------------------------------------------------------------------------
// Speicher
// ---------------------------------------------------------------------------------------------

function openDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB nicht verfügbar"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readIDB(key) {
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function writeIDB(key, value) {
  try {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // localStorage-Fallback bleibt aktiv
  }
}

// ---------------------------------------------------------------------------------------------
// Zustand
// ---------------------------------------------------------------------------------------------

const clampInt = (value, min, max, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
};

const cleanIds = (list) => (Array.isArray(list) ? list.filter((id) => typeof id === "string" && VIDEO_ID_PATTERN.test(id)) : []);

const cleanDays = (list) =>
  Array.isArray(list) ? Array.from(new Set(list.filter((d) => typeof d === "string" && DAY_PATTERN.test(d)))).sort() : [];

function cleanPicks(picks) {
  if (!Array.isArray(picks) || picks.length !== 7) return [...DEFAULT_SETTINGS.picks];
  return picks.map((value, index) => clampInt(value, 0, 10, DEFAULT_SETTINGS.picks[index]));
}

function cleanDurations(map) {
  if (!map || typeof map !== "object") return {};
  const entries = Object.entries(map).filter(([id, seconds]) => VIDEO_ID_PATTERN.test(id) && typeof seconds === "number" && seconds > 0);
  return Object.fromEntries(entries.slice(-MAX_DURATIONS));
}

// Bereinigt die Merkliste (z. B. nach einem Backup-Import): gültige IDs, keine Doppelten, höchstens 50.
export function normalizeLater(list) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item.id !== "string" || !VIDEO_ID_PATTERN.test(item.id) || seen.has(item.id)) continue;
    seen.add(item.id);
    const title = typeof item.title === "string" && item.title.trim() ? item.title : "Video";
    const entry = {
      id: item.id,
      title,
      originalTitle: typeof item.originalTitle === "string" && item.originalTitle ? item.originalTitle : title,
      channelId: typeof item.channelId === "string" ? item.channelId : "",
      channel: typeof item.channel === "string" ? item.channel : "",
      published: Number.isFinite(item.published) ? item.published : null,
      viewCount: Number.isFinite(item.viewCount) ? item.viewCount : null,
      addedDay: typeof item.addedDay === "string" && DAY_PATTERN.test(item.addedDay) ? item.addedDay : "",
    };
    if (typeof item.duration === "number" && item.duration > 0) entry.duration = item.duration;
    if (typeof item.lastShown === "string" && DAY_PATTERN.test(item.lastShown)) entry.lastShown = item.lastShown;
    out.push(entry);
    if (out.length >= MAX_LATER) break;
  }
  return out;
}

function createInitialState() {
  return {
    version: 5,
    theme: "dark",
    settings: {
      ...DEFAULT_SETTINGS,
      picks: [...DEFAULT_SETTINGS.picks],
      channels: savedChannels.map((c) => ({ ...c })),
    },
    knownDefaultIds: savedChannels.map((c) => c.id),
    quotaUnlockRequestAt: null,
    slate: null,
    picks: null,
    reshuffles: {
      day: getTodayString(),
      count: 0,
    },
    later: [],
    durations: {},
    feedCache: null,
    videoDetailsCache: {},
    shownIds: [...INITIAL_SHOWN_IDS],
    watchedIds: [...INITIAL_WATCHED_IDS],
    stats: {
      firstDay: "2026-11-25",
      relapses: [],
    },
  };
}

export async function loadState() {
  let raw = await readIDB(STATE_KEY);
  if (!raw) {
    try {
      const ls = localStorage.getItem(STATE_KEY);
      if (ls) raw = JSON.parse(ls);
    } catch {
      raw = null;
    }
  }

  const base = createInitialState();
  if (!raw || typeof raw !== "object") {
    await saveState(base);
    return base;
  }

  const today = getTodayString();
  const rawSettings = raw.settings && typeof raw.settings === "object" ? raw.settings : {};
  const oldVersion = Number(raw.version) || 0;

  // Bis Version 4 lag das doppelte Kontingent versehentlich auf Freitag statt Samstag (Index 5 = Fr, 6 = Sa).
  // Nur die unveränderte Standardeinstellung wird korrigiert, eigene Werte bleiben.
  if (oldVersion < 5 && Array.isArray(rawSettings.picks) && rawSettings.picks.join(",") === "1,1,1,1,1,2,1") {
    rawSettings.picks = [...DEFAULT_SETTINGS.picks];
  }

  // Neue Stammkanäle aus selection.js übernehmen, aber nur einmal: Wer einen Kanal entfernt, behält ihn entfernt.
  const savedList = Array.isArray(rawSettings.channels) ? sanitizeChannels(rawSettings.channels) : base.settings.channels;
  const known = new Set(Array.isArray(raw.knownDefaultIds) ? raw.knownDefaultIds : savedChannels.map((c) => c.id));
  for (const channel of savedChannels) {
    if (known.has(channel.id)) continue;
    known.add(channel.id);
    if (!savedList.some((c) => c.id === channel.id)) savedList.push({ ...channel });
  }

  const merged = {
    ...base,
    version: 5,
    theme: raw.theme === "light" ? "light" : "dark",
    settings: {
      count: clampInt(rawSettings.count, 1, 10, DEFAULT_SETTINGS.count),
      maxMinutes: clampInt(rawSettings.maxMinutes, 5, 240, DEFAULT_SETTINGS.maxMinutes),
      cutoffHour: clampInt(rawSettings.cutoffHour, 0, 23, DEFAULT_SETTINGS.cutoffHour),
      block: typeof rawSettings.block === "boolean" ? rawSettings.block : DEFAULT_SETTINGS.block,
      picks: cleanPicks(rawSettings.picks),
      // Gespeicherte Liste gilt: Entfernte Kanäle bleiben entfernt. Nur ohne Liste gibt es die Stammkanäle.
      channels: savedList,
    },
    knownDefaultIds: [...known],
    quotaUnlockRequestAt: typeof raw.quotaUnlockRequestAt === "number" ? raw.quotaUnlockRequestAt : null,
    slate: raw.slate && Array.isArray(raw.slate.videos) ? raw.slate : null,
    picks: raw.picks && typeof raw.picks.day === "string" && Array.isArray(raw.picks.videos) ? raw.picks : null,
    reshuffles: raw.reshuffles && raw.reshuffles.day === today ? raw.reshuffles : { day: today, count: 0 },
    later: normalizeLater(raw.later),
    durations: cleanDurations(raw.durations),
    feedCache:
      raw.feedCache && raw.feedCache.day === today && raw.feedCache.channels && typeof raw.feedCache.channels === "object"
        ? raw.feedCache
        : null,
    videoDetailsCache:
      raw.videoDetailsCache && typeof raw.videoDetailsCache === "object" ? raw.videoDetailsCache : {},
    shownIds: Array.from(new Set([...INITIAL_SHOWN_IDS, ...cleanIds(raw.shownIds)])),
    watchedIds: Array.from(new Set([...INITIAL_WATCHED_IDS, ...cleanIds(raw.watchedIds)])),
    stats: {
      firstDay: DAY_PATTERN.test(raw.stats?.firstDay ?? "") ? raw.stats.firstDay : base.stats.firstDay,
      relapses: cleanDays(raw.stats?.relapses),
    },
  };

  await saveState(merged);
  return merged;
}

export async function saveState(state) {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    // Ignorieren
  }
  await writeIDB(STATE_KEY, state);
  return state;
}

// ---------------------------------------------------------------------------------------------
// Tageskontingent, Auswahl, Sperre
// ---------------------------------------------------------------------------------------------

// Erlaubte Videos heute. 0 = YouTube-freier Tag.
export function getDailyQuota(settings, date = new Date()) {
  const picks = Array.isArray(settings?.picks) ? settings.picks : DEFAULT_SETTINGS.picks;
  const value = Number(picks[berlinParts(date).weekday]);
  return Number.isFinite(value) ? Math.min(10, Math.max(0, Math.round(value))) : 1;
}

export function getRemainingReshuffles(state) {
  const today = getTodayString();
  if (!state.reshuffles || state.reshuffles.day !== today) return 1;
  return Math.max(0, 1 - (Number(state.reshuffles.count) || 0));
}

export function getTodayPicks(state) {
  const picks = state?.picks;
  return picks && picks.day === getTodayString() && Array.isArray(picks.videos) ? picks.videos : [];
}

export function isDayLocked(state) {
  const cutoff = Number(state.settings?.cutoffHour ?? 21);

  if (state.settings?.block && berlinParts().hour >= cutoff) {
    return { locked: true, reason: `Sperrzeit ab ${cutoff}:00 Uhr erreicht.` };
  }

  const quota = getDailyQuota(state.settings);
  if (state.settings?.block && getTodayPicks(state).length >= quota) {
    if (quota === 0) return { locked: true, reason: "Heute ist ein YouTube-freier Tag." };
    return {
      locked: true,
      reason: quota === 1 ? "Dein Tagesvideo für heute wurde bereits gewählt." : `Deine ${quota} Videos für heute wurden bereits gewählt.`,
    };
  }

  return { locked: false, reason: "" };
}

// ---------------------------------------------------------------------------------------------
// Streak & Rückfälle
// ---------------------------------------------------------------------------------------------

// Tage seit dem Start bzw. seit dem letzten Rückfall (der Tag nach dem Rückfall ist Tag 1).
export function getStreak(state, today = getTodayString()) {
  const relapses = cleanDays(state.stats?.relapses).filter((day) => day <= today);
  const last = relapses[relapses.length - 1];
  const start = last ? shiftDay(last, 1) : state.stats?.firstDay || today;
  return Math.max(0, daysBetween(start, today) + 1);
}

export function hasRelapsedToday(state) {
  return Array.isArray(state.stats?.relapses) && state.stats.relapses.includes(getTodayString());
}

export function reportRelapse(state) {
  if (!state.stats) state.stats = { firstDay: getTodayString(), relapses: [] };
  state.stats.relapses = cleanDays([...(state.stats.relapses ?? []), getTodayString()]);
}
