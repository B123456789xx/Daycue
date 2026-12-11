// selection.js — Gespeicherte Kanäle, Videoauswahl & 3-Tage-Kontingent-Sperre

export const PRIORITY_OPTIONS = [
  { id: "often", label: "Oft", level: 5 },
  { id: "normal", label: "Normal", level: 3 },
  { id: "rarely", label: "Selten", level: 1 },
  { id: "off", label: "Aus", level: 0 },
];

export const WEEKDAY_LABELS = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
export const WEEKDAY_DISPLAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Mo -> So

export const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;
export const WINDOW_24H_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_SETTINGS = {
  count: 5,
  picks: [1, 1, 1, 1, 1, 1, 2], // So, Mo, Di, Mi, Do, Fr, Sa (samstags 2)
  maxMinutes: 60,
  cutoffHour: 21,
  block: true,
};

// Deine Stammkanäle. Diese Liste ist die zentrale Stelle:
//  - GitHub Actions holt genau diese Kanäle vorab in feeds.json (schnell, ohne Proxy).
//  - Ein hier neu eingetragener Kanal erscheint beim nächsten Öffnen auf jedem Gerät in der Kanalliste.
//    Kanäle, die du in der App entfernt hast, bleiben entfernt.
export const savedChannels = [
  { id: "UCOT2iLov0V7Re7ku_3UBtcQ", title: "Hank Green", level: 3 },
  { id: "UCnMZQRyYjizrGD0fueT3o-Q", title: "Rutger Bregman", level: 3 },
  { id: "UCciQ8wFcVoIIMi-lfu8-cjQ", title: "Anton Petrov", level: 3 },
  { id: "UCY3nSxSRpnpsjZ4p15iZxow", title: "Arda Saatçi", level: 3 },
  { id: "UCNNEMxGKV1LsKZRt4vaIbvw", title: "ZDF MAGAZIN ROYALE", level: 3 },
  { id: "UCyeWuyC3eSJgmOEyDCpZbPw", title: "colsto", level: 3 },
  { id: "UC-9b7aDP6ZN0coj9-xFnrtw", title: "Astrum", level: 3 },
  { id: "UCdl3ece6ZfQwsiLbMnh2bCw", title: "AstroKobi", level: 3 },
  { id: "UCvQECJukTDE2i6aCoMnS-Vg", title: "Big Think", level: 3 },
  { id: "UCE2hJ9CYR57BYhk3TjGVG6w", title: "Breaking Lab", level: 3 },
  { id: "UCwKvgFP7gsNdlBQWOXq_fIg", title: "Brendan Miller", level: 3 },
  { id: "UCqykZoZjaOPb6i_Y5gk0kLQ", title: "Christophe", level: 3 },
  { id: "UC4QZ_LsYcvcq7qOsOhpAX4A", title: "ColdFusion", level: 3 },
  { id: "UCGHZpIpAWJQ-Jy_CeCdXhMA", title: "Cool Worlds", level: 3 },
  { id: "UCKMnl27hDMKvch--noWe5CA", title: "Cogito", level: 3 },
  { id: "UCdTt6nTzvK96D6TDCGEBkSg", title: "DAVE", level: 3 },
  { id: "UCFPGKw4jb7CJur6cHmIgI3Q", title: "Deep Dive", level: 3 },
  { id: "UCfb7LAYCeJJiT3gyquv7V5Q", title: "DIE DA OBEN!", level: 3 },
  { id: "UCXPzNYnckscfk3Q8_4sMYkQ", title: "Freedom", level: 3 },
  { id: "UCSyAFJ6cmgYabA0RfPCNuzA", title: "Fritz Meinecke", level: 3 },
  { id: "UC5Ghe5TBQGYIOANuiNW4hDQ", title: "Garys Economics", level: 3 },
  { id: "UCqLv2nTsMB_FXtQRFNXjWhA", title: "Geld für die Welt — Maurice Höfgen", level: 3 },
  { id: "UCdG5p24FH9cmpjQZeFsLpBg", title: "Good News", level: 3 },
  { id: "UCb9mpGh9PQjFXOG_irzrFoA", title: "How Business Worked", level: 3 },
  { id: "UCGudGqToOw9hWGR88W9Jutg", title: "Howtown", level: 3 },
  { id: "UCmGSJVG3mCRXVOP4yZrU1Dw", title: "Johnny Harris", level: 3 },
  { id: "UCpnuadQ_w3r6f4Q_NRlqd-w", title: "Kraig Adams", level: 3 },
  { id: "UC_gSotrFVZ_PiAxo3fTQVuQ", title: "Magnus Midtbø", level: 3 },
  { id: "UCYOgko9rfqCZcE5sOXidIDQ", title: "mainstone.", level: 3 },
  { id: "UCqPTW4CeoAgq111DA__mP9g", title: "Max Fisher", level: 3 },
  { id: "UCUEmaeh13ai1ivT5wzz5Lhg", title: "Maxinomics", level: 3 },
  { id: "UCZHpIFMfoJJ_1QxNGLJTzyA", title: "MrWissen2go", level: 3 },
  { id: "UCNXvxXpDJXp-mZu3pFMzYHQ", title: "Our Changing Climate", level: 3 },
  { id: "UCzR-rom72PHN9Zg7RML9EbA", title: "PBS Eons", level: 3 },
  { id: "UC7_gcs09iThXybpVgjHZ_7g", title: "PBS Space Time", level: 3 },
  { id: "UCpxYSWgxVt3Pyn1ovXsGQ0g", title: "PBS Terra", level: 3 },
  { id: "UC-tLyAaPbRZiYrOJxAGB7dQ", title: "Pursuit of Wonder", level: 3 },
  { id: "UCRRr_xrOm66qaigIbwFLvbQ", title: "Simon Clark", level: 3 },
  { id: "UCKGMHVipEvuZudhHD05FOYA", title: "Simplicissimus", level: 3 },
  { id: "UCj1VqrHhDte54oLgPG4xpuQ", title: "Stuff Made Here", level: 3 },
  { id: "UCA3mpqm67CpJ13YfA8qAnow", title: "Terra X History", level: 3 },
  { id: "UC5E9-r42JlymhLPnDv2wHuA", title: "Terra X Lesch & Co", level: 3 },
  { id: "UCeMcDx6-rOq_RlKSPehk2tQ", title: "The Space Race", level: 3 },
  { id: "UC88lvyJe7aHZmcvzvubDFRg", title: "Timeline - World History Documentaries", level: 3 },
  { id: "UCHnyfMqiRRG1u-2MsSQLbXA", title: "Veritasium", level: 3 },
  { id: "UCDoJIpPvtEwFvfNXsZvCqKw", title: "Xander Budnick", level: 3 },
  { id: "UC9RM-iSvTu1uPJb8X5yp3EQ", title: "Wendover Productions", level: 3 },
  { id: "UC6n8I1UDTKP1IWjQMg6_TwA", title: "The B1M", level: 3 },
  { id: "UCohlY-DCUqM3qJ8FzyEbuQA", title: "Adrian Schnell", level: 3 },
  { id: "UC0FpLad8UcNo0mrskDldn0A", title: "Was kostet die Welt?", level: 3 },
  { id: "UChMicznKldDUO5vxIzu2L0w", title: "Justin Portela", level: 3 },
  { id: "UCwRH985XgMYXQ6NxXDo8npw", title: "Dinge Erklärt – Kurzgesagt", level: 3 },
];

// Bisher gesehene / gezeigte IDs aus deiner daily.json (damit nichts doppelt kommt)
export const INITIAL_WATCHED_IDS = ["7N-x9evLgp0", "fFc8oeWExzE", "8NO2-N53nNw"];
export const INITIAL_SHOWN_IDS = [
  "7N-x9evLgp0", "v2NVu_Na6Nc", "RTbQKDy-umg", "fFc8oeWExzE", "vvTOp3ZORg4",
  "VfVloRRrwzU", "A-h8wBwsZiA", "Dwidf59KOvo", "_5DATFc7a94", "VFHy0-lMiZ8",
  "8ZyyyshzKw8", "SLqnwx_XQwQ", "ZWp5904RkJY", "SXW9P1Dan_o", "0HIiKwuVH34",
  "734srh0Mmrk", "fqKYSxqJoN8", "6OVcTNY_x3Q", "HDfFSvCD8j0", "20CgG5pUv9Q",
  "qXY6hdOljEw", "FvaxRuMGv38", "1YBf36c77aA", "9w37FM7acbY", "1agiqlf3YIk",
  "Kn2KFC8cX-g", "oe7ot4_DI1I", "QFqU1s6tiCY", "sQUILVdbo4Y", "sYBHVwhX_J8",
  "BuRyQYf03xA", "xnQ3BB4hbDA", "8NO2-N53nNw", "YL3HjUMlcyc", "wmbqhrAc7ek",
  "jD4RYmk4flg"
];

export function levelToPriorityId(level) {
  const n = Number(level);
  if (n === 0) return "off";
  if (n <= 1) return "rarely";
  if (n >= 5) return "often";
  return "normal";
}

export function priorityIdToLevel(id) {
  const found = PRIORITY_OPTIONS.find((p) => p.id === id);
  return found ? found.level : 3;
}

const VIDEO_ID_PATTERN = /^[\w-]{11}$/;
const CHANNEL_ID_PATTERN = /^UC[\w-]{22}$/;
const VALID_LEVELS = new Set(PRIORITY_OPTIONS.map((p) => p.level));

// Bereinigt eine Kanalliste aus dem Speicher oder aus einem Backup: nur gültige IDs, keine Doppelten, gültige Priorität.
export function sanitizeChannels(list) {
  const seen = new Set();
  const out = [];
  for (const ch of Array.isArray(list) ? list : []) {
    const id = typeof ch?.id === "string" ? ch.id.trim() : "";
    if (!CHANNEL_ID_PATTERN.test(id) || seen.has(id)) continue;
    seen.add(id);
    const level = Number(ch.level);
    out.push({
      id,
      title: typeof ch.title === "string" && ch.title.trim() ? ch.title.trim() : id,
      level: VALID_LEVELS.has(level) ? level : 3,
    });
  }
  return out;
}

// Schlüssel der Tagesauswahl: Ändert sich Anzahl oder maximale Länge, wird neu ausgewählt.
export function buildSlateKey(settings) {
  return JSON.stringify([Number(settings?.count) || 5, Number(settings?.maxMinutes) || 60]);
}

// Prüft den Status der 3-Tage-Wartezeit + 24h-Änderungsfenster für Tages-/Wochentags-Kontingente
export function getQuotaWindowStatus(requestTimestamp, now = Date.now()) {
  if (!requestTimestamp || typeof requestTimestamp !== "number") {
    return { status: "locked", opensAt: null, closesAt: null };
  }
  const opensAt = requestTimestamp + THREE_DAYS_MS;
  const closesAt = opensAt + WINDOW_24H_MS;

  if (now < opensAt) {
    return { status: "waiting", opensAt, closesAt, remainingMs: opensAt - now };
  }
  if (now <= closesAt) {
    return { status: "open", opensAt, closesAt, remainingMs: closesAt - now };
  }
  return { status: "expired", opensAt, closesAt };
}

// Wählt die Tagesauswahl.
//  1. Höchstens ein Video von der Merkliste („Für morgen“), frühestens am Tag nach dem Merken,
//     das am längsten nicht gezeigte zuerst. Es bekommt das Feld `later: true`.
//  2. Der Rest kommt aus den aktiven Kanälen: ungesehen, nicht zu lang, möglichst neu,
//     möglichst jeder Kanal nur einmal, gewichtet nach Priorität.
// Rückgabe: { videos, laterShownIds }
export function pickDailyVideos({
  candidates = [],
  channels = [],
  settings = DEFAULT_SETTINGS,
  watchedIds = [],
  shownIds = [],
  laterVideos = [],
  excludeIds = [],
  durations = {},
  today = "",
  random = Math.random,
} = {}) {
  const watched = new Set(watchedIds);
  const shown = new Set(shownIds);
  const excluded = new Set(excludeIds);
  const weights = new Map(
    channels.filter((c) => Number(c.level ?? 3) > 0).map((c) => [c.id, Math.max(1, Number(c.level) || 3)])
  );
  const maxSeconds = Number(settings.maxMinutes) > 0 ? Number(settings.maxMinutes) * 60 : 0;
  const target = Math.max(1, Math.min(10, Number(settings.count) || 5));

  const durationOf = (video) => (typeof video.duration === "number" ? video.duration : durations?.[video.id]);
  const tooLong = (video) => {
    const seconds = durationOf(video);
    return maxSeconds > 0 && typeof seconds === "number" && seconds > maxSeconds;
  };

  const picked = [];
  const usedIds = new Set();
  const usedChannels = new Set();
  const laterShownIds = [];

  // 1. Ein Video von der Merkliste (die Länge wird hier bewusst nicht geprüft: Du hast es selbst gemerkt)
  const due = laterVideos
    .filter(
      (v) =>
        v && VIDEO_ID_PATTERN.test(v.id ?? "") && (v.addedDay ?? "") < today && !watched.has(v.id) && !excluded.has(v.id)
    )
    .sort(
      (a, b) =>
        (a.lastShown ?? "").localeCompare(b.lastShown ?? "") || (a.addedDay ?? "").localeCompare(b.addedDay ?? "")
    );
  if (due.length) {
    const video = due[0];
    picked.push({ ...video, later: true });
    usedIds.add(video.id);
    usedChannels.add(video.channelId || video.channel);
    laterShownIds.push(video.id);
  }

  // 2. Rest aus den aktiven Kanälen
  const seen = new Set();
  let pool = candidates.filter((v) => {
    if (!v || !VIDEO_ID_PATTERN.test(v.id ?? "")) return false;
    if (watched.has(v.id) || usedIds.has(v.id) || excluded.has(v.id) || seen.has(v.id)) return false;
    if (v.channelId && !weights.has(v.channelId)) return false;
    if (tooLong(v)) return false;
    seen.add(v.id);
    return true;
  });

  // Ungezeigte Videos bevorzugen, wenn es davon genug gibt
  const fresh = pool.filter((v) => !shown.has(v.id));
  if (fresh.length >= target - picked.length) pool = fresh;

  // Pro Kanal nur die neuesten 6 Einträge
  const perChannel = new Map();
  const sorted = [...pool].sort((a, b) => (b.published || 0) - (a.published || 0));
  const recent = sorted.filter((v) => {
    const key = v.channelId || v.channel;
    const count = perChannel.get(key) || 0;
    perChannel.set(key, count + 1);
    return count < 6;
  });
  const remaining = recent.length ? recent : sorted;

  while (picked.length < target && remaining.length) {
    const eligible = remaining.filter((v) => !usedChannels.has(v.channelId || v.channel));
    const list = eligible.length ? eligible : remaining;
    const weightOf = (v) => weights.get(v.channelId) ?? 3;
    let draw = random() * list.reduce((sum, v) => sum + weightOf(v), 0);
    let index = list.length - 1;
    for (let i = 0; i < list.length; i += 1) {
      draw -= weightOf(list[i]);
      if (draw < 0) {
        index = i;
        break;
      }
    }
    const chosen = list[index];
    picked.push(chosen);
    usedChannels.add(chosen.channelId || chosen.channel);
    remaining.splice(remaining.indexOf(chosen), 1);
  }

  return { videos: picked, laterShownIds };
}
