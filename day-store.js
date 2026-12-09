// day-store.js — Persistenz (IndexedDB + localStorage), Streak, Merkliste & Sperrlogik

import {
  DEFAULT_SETTINGS,
  INITIAL_SHOWN_IDS,
  INITIAL_WATCHED_IDS,
  mergeChannels,
  savedChannels,
} from "./selection.js";

const DB_NAME = "daycue-db";
const DB_VERSION = 2;
const STORE_NAME = "state";
const STATE_KEY = "daycue_v4_state";

export function getTodayString(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getYesterdayString() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return getTodayString(d);
}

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

function createInitialState() {
  return {
    version: 4,
    theme: "dark",
    settings: {
      ...DEFAULT_SETTINGS,
      channels: [...savedChannels],
    },
    quotaUnlockRequestAt: null,
    slate: null,
    picks: null,
    reshuffles: {
      day: getTodayString(),
      count: 0,
    },
    later: [],
    videoDetailsCache: {},
    shownIds: [...INITIAL_SHOWN_IDS],
    watchedIds: [...INITIAL_WATCHED_IDS],
    stats: {
      firstDay: "2026-11-25",
      streak: 14,
      lastActiveDay: getYesterdayString(),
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
  const merged = {
    ...base,
    ...raw,
    settings: {
      ...base.settings,
      ...(raw.settings || {}),
      picks: Array.isArray(raw.settings?.picks) && raw.settings.picks.length === 7
        ? raw.settings.picks
        : [...DEFAULT_SETTINGS.picks],
      channels: mergeChannels(raw.settings?.channels || []),
    },
    reshuffles:
      raw.reshuffles && raw.reshuffles.day === today
        ? raw.reshuffles
        : { day: today, count: 0 },
    later: Array.isArray(raw.later) ? raw.later : [],
    videoDetailsCache:
      raw.videoDetailsCache && typeof raw.videoDetailsCache === "object"
        ? raw.videoDetailsCache
        : {},
    shownIds: Array.from(new Set([...INITIAL_SHOWN_IDS, ...(Array.isArray(raw.shownIds) ? raw.shownIds : [])])),
    watchedIds: Array.from(new Set([...INITIAL_WATCHED_IDS, ...(Array.isArray(raw.watchedIds) ? raw.watchedIds : [])])),
    stats: {
      ...base.stats,
      ...(raw.stats || {}),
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

export function getDailyQuota(settings, date = new Date()) {
  const dayIdx = date.getDay(); // 0 = So, 1 = Mo, ..., 6 = Sa
  const picksArray = Array.isArray(settings?.picks) ? settings.picks : DEFAULT_SETTINGS.picks;
  return Math.max(1, Number(picksArray[dayIdx]) || 1);
}

export function getRemainingReshuffles(state) {
  const today = getTodayString();
  if (!state.reshuffles || state.reshuffles.day !== today) return 1;
  return Math.max(0, 1 - (Number(state.reshuffles.count) || 0));
}

export function recordFocusDay(state) {
  const today = getTodayString();
  const yesterday = getYesterdayString();
  if (!state.stats) {
    state.stats = { firstDay: today, streak: 1, lastActiveDay: today };
    return;
  }
  if (state.stats.lastActiveDay === today) return;
  if (state.stats.lastActiveDay === yesterday) {
    state.stats.streak = (Number(state.stats.streak) || 0) + 1;
  } else {
    state.stats.streak = 1;
  }
  state.stats.lastActiveDay = today;
}

export function isDayLocked(state) {
  const today = getTodayString();
  const nowHour = new Date().getHours();
  const cutoff = Number(state.settings?.cutoffHour ?? 21);

  if (state.settings?.block && nowHour >= cutoff) {
    return { locked: true, reason: `Sperrzeit ab ${cutoff}:00 Uhr erreicht.` };
  }

  const todayPicks =
    state.picks && state.picks.day === today && Array.isArray(state.picks.videos)
      ? state.picks.videos
      : [];
  const quota = getDailyQuota(state.settings);

  if (state.settings?.block && todayPicks.length >= quota) {
    return {
      locked: true,
      reason:
        quota === 1
          ? "Dein Tagesvideo für heute wurde bereits gewählt."
          : `Deine ${quota} Videos für heute wurden bereits gewählt.`,
    };
  }

  return { locked: false, reason: "" };
}
