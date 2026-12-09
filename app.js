// app.js — Hauptsteuerung für DayCue

import { fetchFeed, fetchVideoDetails, fetchVideoDuration, loadChannel } from "./youtube-feed.js";
import {
  buildSlateKey,
  getQuotaWindowStatus,
  levelToPriorityId,
  pickDailyVideos,
  PRIORITY_OPTIONS,
  priorityIdToLevel,
  WEEKDAY_DISPLAY_ORDER,
  WEEKDAY_LABELS,
} from "./selection.js";
import {
  getDailyQuota,
  getRemainingReshuffles,
  getTodayString,
  isDayLocked,
  loadState,
  recordFocusDay,
  saveState,
} from "./day-store.js";

let appState = null;
let deferredInstallPrompt = null;
let channelSearchQuery = "";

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
  return d.toLocaleDateString("de-DE", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function formatCompactCount(num) {
  if (typeof num !== "number" || !Number.isFinite(num)) return "–";
  return new Intl.NumberFormat("de-DE", { notation: "compact", maximumFractionDigits: 1 }).format(num);
}

function formatDateHeading() {
  return new Date().toLocaleDateString("de-DE", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

function formatDateTime(ts) {
  return new Date(ts).toLocaleString("de-DE", {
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

function applyTheme(theme) {
  const resolved = theme || "dark";
  document.documentElement.setAttribute("data-theme", resolved);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute("content", resolved === "dark" ? "#1a1a1c" : "#ffffff");
}

function showBanner(msg) {
  const el = document.getElementById("status-banner");
  if (!msg) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.textContent = msg;
  el.classList.remove("hidden");
}

function updateStatsFooter() {
  const today = getTodayString();
  const todayPicks =
    appState.picks && appState.picks.day === today && Array.isArray(appState.picks.videos)
      ? appState.picks.videos.length
      : 0;
  const quota = getDailyQuota(appState.settings);
  const streak = Number(appState.stats?.streak) || 1;
  const watchedTotal = appState.watchedIds.length;
  const laterTotal = appState.later.length;

  document.getElementById("stat-streak").textContent = `${streak} ${streak === 1 ? "Tag" : "Tage"} im Fokus`;
  document.getElementById("stat-today").textContent = `${todayPicks} / ${quota}`;
  document.getElementById("stat-watched").textContent = String(watchedTotal);
  document.getElementById("stat-later").textContent = String(laterTotal);
  document.getElementById("channel-count").textContent = String(appState.settings.channels.length);
}

function updateReshuffleButton() {
  const btn = document.getElementById("btn-refresh-slate");
  const remaining = getRemainingReshuffles(appState);
  btn.disabled = remaining <= 0;
  btn.textContent = remaining > 0 ? `Neu mischen (${remaining}× übrig)` : "Neu mischen (0× übrig)";
}

async function ensureTodaySlate(forceRefresh = false) {
  const today = getTodayString();
  const channels = appState.settings.channels;
  const currentKey = buildSlateKey(appState.settings, channels);

  if (
    !forceRefresh &&
    appState.slate &&
    appState.slate.day === today &&
    appState.slate.key === currentKey &&
    Array.isArray(appState.slate.videos) &&
    appState.slate.videos.length > 0
  ) {
    return appState.slate.videos;
  }

  const loadingEl = document.getElementById("loading-state");
  loadingEl.classList.remove("hidden");
  document.getElementById("video-grid").innerHTML = "";

  try {
    const excludeIds = forceRefresh && Array.isArray(appState.slate?.videos)
      ? appState.slate.videos.map((v) => v.id)
      : [];

    const candidates = await fetchFeed(channels);
    const { videos, consumedLaterIds } = pickDailyVideos({
      candidates,
      channels,
      settings: appState.settings,
      watchedIds: appState.watchedIds,
      shownIds: appState.shownIds,
      laterVideos: appState.later,
      excludeIds,
    });

    if (consumedLaterIds.length > 0) {
      const consumedSet = new Set(consumedLaterIds);
      appState.later = appState.later.filter((v) => !consumedSet.has(v.id));
    }

    const newShown = new Set(appState.shownIds);
    for (const v of videos) newShown.add(v.id);

    appState.slate = {
      day: today,
      key: currentKey,
      videos,
    };
    appState.shownIds = Array.from(newShown);
    await saveState(appState);
    updateStatsFooter();
    return videos;
  } finally {
    loadingEl.classList.add("hidden");
  }
}

async function renderPlayer(video, autoplay = true) {
  const playerSection = document.getElementById("player-section");
  const iframe = document.getElementById("yt-player");

  const initialDateText = formatUploadDate(video.published);
  document.getElementById("player-original-title").textContent = video.originalTitle || video.title;
  document.getElementById("player-channel").textContent = video.channel || "YouTube";
  document.getElementById("player-published").textContent = initialDateText;
  document.getElementById("player-published").classList.toggle("hidden", !initialDateText);
  document.getElementById("player-published-dot").classList.toggle("hidden", !initialDateText);
  document.getElementById("player-views").textContent = formatViews(video.viewCount);
  document.getElementById("player-ratio-value").textContent = "–";
  document.getElementById("player-ratio-counts").textContent = "Wird ermittelt …";
  document.getElementById("player-ratio-fill").style.width = "100%";

  const shieldOverlay = document.getElementById("player-shield-overlay");
  const touchShield = document.getElementById("player-touch-shield");
  const customControls = document.getElementById("player-custom-controls");
  shieldOverlay.classList.add("hidden");
  touchShield.classList.add("hidden");
  customControls.classList.add("hidden");

  resetPlayerControlState(video.duration || 0);

  const originParam = window.location.origin && window.location.origin !== "null"
    ? `&origin=${encodeURIComponent(window.location.origin)}`
    : "";
  const targetSrc = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(video.id)}?autoplay=${autoplay ? 1 : 0}&controls=0&disablekb=1&fs=0&rel=0&modestbranding=1&iv_load_policy=3&playsinline=1&enablejsapi=1${originParam}`;
  if (iframe.src !== targetSrc) {
    iframe.src = targetSrc;
  }
  startYoutubeHandshake();
  playerSection.classList.remove("hidden");

  // Views, Like-to-Dislike-Ratio & Originaltitel nachladen / aus Cache holen
  let details = appState.videoDetailsCache?.[video.id];
  const hasCompleteDetails =
    details && typeof details.viewCount === "number" && typeof details.likeRatioPercent === "number";
  if (!hasCompleteDetails) {
    details = await fetchVideoDetails(video);
    if (typeof details.viewCount === "number" || typeof details.likeRatioPercent === "number") {
      appState.videoDetailsCache[video.id] = details;
      await saveState(appState);
    }
  }

  const finalDateText = formatUploadDate(details.published ?? video.published);
  document.getElementById("player-original-title").textContent =
    details.originalTitle || video.originalTitle || video.title;
  document.getElementById("player-channel").textContent =
    details.channel || video.channel || "YouTube";
  document.getElementById("player-published").textContent = finalDateText;
  document.getElementById("player-published").classList.toggle("hidden", !finalDateText);
  document.getElementById("player-published-dot").classList.toggle("hidden", !finalDateText);
  document.getElementById("player-views").textContent = formatViews(details.viewCount);

  if (typeof details.likeRatioPercent === "number") {
    document.getElementById("player-ratio-value").textContent =
      `${details.likeRatioPercent.toLocaleString("de-DE")} % Likes (${details.ratioText})`;
    document.getElementById("player-ratio-fill").style.width = `${Math.max(4, Math.min(100, details.likeRatioPercent))}%`;
    document.getElementById("player-ratio-counts").textContent =
      `${formatCompactCount(details.likes)} Likes · ${formatCompactCount(details.dislikes)} Dislikes`;
  } else {
    document.getElementById("player-ratio-value").textContent = "Keine Daten";
    document.getElementById("player-ratio-counts").textContent = "Bewertungen nicht öffentlich";
  }
}

function isSavedForTomorrow(videoId) {
  return appState.later.some((v) => v.id === videoId);
}

async function toggleLaterVideo(video) {
  const exists = isSavedForTomorrow(video.id);
  if (exists) {
    appState.later = appState.later.filter((v) => v.id !== video.id);
  } else {
    appState.later.push({
      id: video.id,
      title: video.title,
      originalTitle: video.originalTitle || video.title,
      channelId: video.channelId,
      channel: video.channel,
      published: video.published ?? null,
      viewCount: video.viewCount ?? null,
    });
  }
  await saveState(appState);
  updateStatsFooter();
  if (Array.isArray(appState.slate?.videos)) {
    renderVideos(appState.slate.videos);
  }
}

function renderVideos(videos) {
  const grid = document.getElementById("video-grid");
  grid.innerHTML = "";

  if (!videos || videos.length === 0) {
    showBanner("Aktuell wurden keine passenden neuen Videos für deine Filter gefunden.");
    return;
  }

  for (const video of videos) {
    const card = document.createElement("article");
    card.className = "video-card";

    const thumbUrl = `https://i.ytimg.com/vi/${encodeURIComponent(video.id)}/hqdefault.jpg`;
    const durationText = formatDuration(video.duration);
    const uploadDateText = formatUploadDate(video.published);
    const saved = isSavedForTomorrow(video.id);

    card.innerHTML = `
      <div class="thumb-wrap">
        <img src="${thumbUrl}" alt="" loading="lazy" />
        ${saved ? `<span class="later-badge">Für morgen gemerkt</span>` : ""}
        <span class="duration-pill ${durationText ? "" : "hidden"}">${durationText}</span>
      </div>
      <div class="card-body">
        <div class="card-meta-top">
          <span class="card-channel">${video.channel || "YouTube"}</span>
          ${uploadDateText ? `<span class="card-date">${uploadDateText}</span>` : ""}
        </div>
        <h2 class="card-title">${video.title}</h2>
        <div class="card-actions">
          <button class="btn btn-primary pick-btn" type="button">Ansehen</button>
          <button class="btn btn-secondary later-btn ${saved ? "is-saved" : ""}" type="button" title="Für morgen merken">
            ${saved ? "Gemerkt ✓" : "Für morgen"}
          </button>
        </div>
      </div>
    `;

    card.querySelector(".pick-btn").addEventListener("click", () => handlePickVideo(video));
    card.querySelector(".later-btn").addEventListener("click", () => toggleLaterVideo(video));
    grid.appendChild(card);

    if (!durationText && video.id) {
      fetchVideoDuration(video.id).then(async (secs) => {
        if (!secs) return;
        video.duration = secs;
        const pill = card.querySelector(".duration-pill");
        if (pill) {
          pill.textContent = formatDuration(secs);
          pill.classList.remove("hidden");
        }
        await saveState(appState);
      }).catch(() => {});
    }
  }
}

async function handlePickVideo(video) {
  const today = getTodayString();
  const prevPicks =
    appState.picks && appState.picks.day === today && Array.isArray(appState.picks.videos)
      ? appState.picks.videos
      : [];

  appState.picks = {
    day: today,
    videos: [...prevPicks, video],
  };

  if (!appState.watchedIds.includes(video.id)) {
    appState.watchedIds.push(video.id);
  }

  // Falls das Video auf der Merkliste stand, entfernen
  appState.later = appState.later.filter((v) => v.id !== video.id);
  recordFocusDay(appState);

  await saveState(appState);
  updateStatsFooter();
  await renderPlayer(video, true);
  updateLockAndSlateVisibility();
}

function updateLockAndSlateVisibility() {
  const today = getTodayString();
  const lockStatus = isDayLocked(appState);
  const slateSection = document.getElementById("slate-section");
  const lockSection = document.getElementById("lock-section");

  const todayPicks =
    appState.picks && appState.picks.day === today && Array.isArray(appState.picks.videos)
      ? appState.picks.videos
      : [];

  if (todayPicks.length > 0) {
    void renderPlayer(todayPicks[todayPicks.length - 1], false);
  }

  if (lockStatus.locked) {
    slateSection.classList.add("hidden");
    if (todayPicks.length === 0) {
      document.getElementById("lock-reason").textContent = lockStatus.reason;
      lockSection.classList.remove("hidden");
    } else {
      lockSection.classList.add("hidden");
      const quota = getDailyQuota(appState.settings);
      showBanner(`Tageskontingent (${todayPicks.length}/${quota}) erreicht. Morgen gibt es neue Vorschläge.`);
    }
  } else {
    lockSection.classList.add("hidden");
    slateSection.classList.remove("hidden");
  }
}

// Rendert die 3-Tage-Sperre + 24h-Änderungsfenster im Einstellungs-Modal
function renderQuotaSettingsSection() {
  const windowInfo = getQuotaWindowStatus(appState.quotaUnlockRequestAt);
  const statusBox = document.getElementById("quota-lock-banner");
  const requestBtn = document.getElementById("btn-request-quota-unlock");
  const saveQuotaBtn = document.getElementById("btn-save-quota");
  const countInput = document.getElementById("setting-count");
  const weekdayGrid = document.getElementById("weekday-grid");

  countInput.value = appState.settings.count ?? 5;
  document.getElementById("setting-max-minutes").value = appState.settings.maxMinutes ?? 60;
  document.getElementById("setting-cutoff-hour").value = appState.settings.cutoffHour ?? 21;
  document.getElementById("setting-block").checked = Boolean(appState.settings.block);

  const isUnlocked = windowInfo.status === "open";
  countInput.disabled = !isUnlocked;
  document.getElementById("setting-max-minutes").disabled = !isUnlocked;
  document.getElementById("setting-cutoff-hour").disabled = !isUnlocked;
  document.getElementById("setting-block").disabled = !isUnlocked;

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

  weekdayGrid.innerHTML = "";
  const picks = appState.settings.picks || [1, 1, 1, 1, 1, 2, 1];
  for (const dayIdx of WEEKDAY_DISPLAY_ORDER) {
    const cell = document.createElement("label");
    cell.className = "weekday-cell";
    cell.innerHTML = `
      <span>${WEEKDAY_LABELS[dayIdx]}</span>
      <input type="number" min="1" max="10" data-day-idx="${dayIdx}" value="${picks[dayIdx] ?? 1}" ${isUnlocked ? "" : "disabled"} />
    `;
    weekdayGrid.appendChild(cell);
  }
}

function renderChannelList() {
  const listEl = document.getElementById("channel-list");
  const channels = appState.settings.channels;
  document.getElementById("modal-channel-count").textContent = String(channels.length);

  const q = channelSearchQuery.trim().toLowerCase();
  const filtered = q
    ? channels.filter((c) => c.title.toLowerCase().includes(q) || c.id.toLowerCase().includes(q))
    : channels;

  listEl.innerHTML = "";
  for (const ch of filtered) {
    const li = document.createElement("li");
    li.className = "channel-item";
    const currentPriority = levelToPriorityId(ch.level);

    const optionsHtml = PRIORITY_OPTIONS.map(
      (opt) => `<option value="${opt.id}" ${opt.id === currentPriority ? "selected" : ""}>${opt.label}</option>`
    ).join("");

    li.innerHTML = `
      <div class="channel-meta">
        <strong>${ch.title}</strong>
        <span class="channel-id">${ch.id}</span>
      </div>
      <div class="channel-controls">
        <select class="priority-select" aria-label="Priorität für ${ch.title}">
          ${optionsHtml}
        </select>
        <button class="btn btn-ghost btn-sm remove-ch-btn" type="button" title="Kanal entfernen">✕</button>
      </div>
    `;

    li.querySelector(".priority-select").addEventListener("change", async (e) => {
      ch.level = priorityIdToLevel(e.target.value);
      await saveState(appState);
    });

    li.querySelector(".remove-ch-btn").addEventListener("click", async () => {
      appState.settings.channels = appState.settings.channels.filter((c) => c.id !== ch.id);
      await saveState(appState);
      updateStatsFooter();
      renderChannelList();
    });

    listEl.appendChild(li);
  }
}

function setupPWAInstall() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  const installBtn = document.getElementById("btn-install");
  const isStandalone =
    window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;

  if (isStandalone) return;

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    installBtn.classList.remove("hidden");
  });

  installBtn.addEventListener("click", async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      installBtn.classList.add("hidden");
    }
  });
}

function bindEvents() {
  const dialog = document.getElementById("settings-dialog");

  document.getElementById("btn-theme").addEventListener("click", async () => {
    appState.theme = appState.theme === "dark" ? "light" : "dark";
    applyTheme(appState.theme);
    await saveState(appState);
  });

  document.getElementById("btn-settings").addEventListener("click", () => {
    renderQuotaSettingsSection();
    renderChannelList();
    dialog.showModal();
  });

  document.getElementById("btn-close-settings").addEventListener("click", () => {
    dialog.close();
  });

  const ytIframe = document.getElementById("yt-player");
  const frameWrap = document.getElementById("player-frame-wrap");
  const touchShield = document.getElementById("player-touch-shield");
  const shieldOverlay = document.getElementById("player-shield-overlay");
  const shieldTitle = document.getElementById("player-shield-title");
  const shieldSub = document.getElementById("player-shield-sub");
  const customControls = document.getElementById("player-custom-controls");
  const btnPlayPause = document.getElementById("ctrl-play-pause");
  const scrubber = document.getElementById("ctrl-scrubber");
  const timeCurEl = document.getElementById("ctrl-time-current");
  const timeTotEl = document.getElementById("ctrl-time-total");
  const btnMute = document.getElementById("ctrl-mute");
  const btnFullscreen = document.getElementById("ctrl-fullscreen");

  let ytDuration = 0;
  let ytCurrentTime = 0;
  let ytPlaying = false;
  let ytMuted = false;
  let isScrubbing = false;

  function sendYtCommand(func, args = []) {
    try {
      ytIframe.contentWindow?.postMessage(
        JSON.stringify({ event: "command", func, args }),
        "*"
      );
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
    btnMute.textContent = ytMuted ? "🔇" : "🔊";
  }

  window.resetPlayerControlState = (initialDuration = 0) => {
    ytDuration = initialDuration || 0;
    ytCurrentTime = 0;
    ytPlaying = false;
    isScrubbing = false;
    scrubber.value = "0";
    updateScrubberUI();
  };

  let handshakeTimer = null;
  window.startYoutubeHandshake = () => {
    if (handshakeTimer) clearInterval(handshakeTimer);
    let attempts = 0;
    handshakeTimer = setInterval(() => {
      attempts++;
      try {
        ytIframe.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: 1, channel: "widget" }), "*");
      } catch {}
      if (attempts > 40) clearInterval(handshakeTimer);
    }, 250);
  };

  ytIframe.addEventListener("load", () => {
    window.startYoutubeHandshake();
  });

  window.addEventListener("message", (event) => {
    if (!event.origin || !event.origin.includes("youtube")) return;
    let data = event.data;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch {
        return;
      }
    }
    if (!data || typeof data !== "object") return;
    if (handshakeTimer && (data.event === "initialDelivery" || data.event === "infoDelivery")) {
      clearInterval(handshakeTimer);
      handshakeTimer = null;
    }

    const info = data.info;
    if (!info || typeof info !== "object") return;

    if (typeof info.duration === "number" && info.duration > 0) {
      ytDuration = info.duration;
    }
    if (typeof info.currentTime === "number" && info.currentTime >= 0) {
      ytCurrentTime = info.currentTime;
    }
    if (typeof info.muted === "boolean") {
      ytMuted = info.muted;
    }

    if (typeof info.playerState === "number") {
      if (info.playerState === 1) {
        ytPlaying = true;
        // Sobald das Video läuft, übernehmen DayCue-Schutzschirm & eigene Leiste komplett
        touchShield.classList.remove("hidden");
        customControls.classList.remove("hidden");
        shieldOverlay.classList.add("hidden");
      } else if (info.playerState === 2) {
        ytPlaying = false;
        touchShield.classList.remove("hidden");
        customControls.classList.remove("hidden");
        shieldTitle.textContent = "Video pausiert";
        shieldSub.textContent = "Klicken zum Weiterspielen";
        shieldOverlay.classList.remove("hidden");
      } else if (info.playerState === 0) {
        ytPlaying = false;
        touchShield.classList.remove("hidden");
        customControls.classList.remove("hidden");
        shieldTitle.textContent = "Tagesvideo beendet";
        shieldSub.textContent = "Noch einmal ansehen";
        shieldOverlay.classList.remove("hidden");
      }
    }
    updateScrubberUI();
  });

  function togglePlayPause() {
    if (ytPlaying) {
      sendYtCommand("pauseVideo");
    } else {
      shieldOverlay.classList.add("hidden");
      sendYtCommand("playVideo");
    }
  }

  touchShield.addEventListener("click", togglePlayPause);
  btnPlayPause.addEventListener("click", togglePlayPause);

  shieldOverlay.addEventListener("click", () => {
    shieldOverlay.classList.add("hidden");
    sendYtCommand("playVideo");
  });

  scrubber.addEventListener("input", () => {
    isScrubbing = true;
    if (ytDuration > 0) {
      const previewSec = (Number(scrubber.value) / 1000) * ytDuration;
      timeCurEl.textContent = formatDuration(Math.floor(previewSec)) || "0:00";
    }
  });

  scrubber.addEventListener("change", () => {
    if (ytDuration > 0) {
      const targetSec = (Number(scrubber.value) / 1000) * ytDuration;
      ytCurrentTime = targetSec;
      sendYtCommand("seekTo", [targetSec, true]);
    }
    isScrubbing = false;
  });

  btnMute.addEventListener("click", () => {
    if (ytMuted) {
      sendYtCommand("unMute");
      ytMuted = false;
    } else {
      sendYtCommand("mute");
      ytMuted = true;
    }
    updateScrubberUI();
  });

  btnFullscreen.addEventListener("click", () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      frameWrap.requestFullscreen?.().catch(() => {});
    }
  });

  // 3-Tage-Anfrage starten
  document.getElementById("btn-request-quota-unlock").addEventListener("click", async () => {
    const info = getQuotaWindowStatus(appState.quotaUnlockRequestAt);
    if (info.status === "locked" || info.status === "expired") {
      appState.quotaUnlockRequestAt = Date.now();
      await saveState(appState);
      renderQuotaSettingsSection();
    }
  });

  // Kontingent innerhalb des offenen 24h-Fensters speichern
  document.getElementById("btn-save-quota").addEventListener("click", async () => {
    const info = getQuotaWindowStatus(appState.quotaUnlockRequestAt);
    if (info.status !== "open") {
      renderQuotaSettingsSection();
      return;
    }

    const newCount = Math.min(10, Math.max(1, Number(document.getElementById("setting-count").value) || 5));
    const newMaxMinutes = Math.min(240, Math.max(5, Number(document.getElementById("setting-max-minutes").value) || 60));
    const newCutoffHour = Math.min(23, Math.max(0, Number(document.getElementById("setting-cutoff-hour").value) || 21));
    const newBlock = document.getElementById("setting-block").checked;
    const newPicks = [...(appState.settings.picks || [1, 1, 1, 1, 1, 2, 1])];
    document.querySelectorAll("#weekday-grid input[data-day-idx]").forEach((inp) => {
      const idx = Number(inp.dataset.dayIdx);
      newPicks[idx] = Math.min(10, Math.max(1, Number(inp.value) || 1));
    });

    appState.settings.count = newCount;
    appState.settings.maxMinutes = newMaxMinutes;
    appState.settings.cutoffHour = newCutoffHour;
    appState.settings.block = newBlock;
    appState.settings.picks = newPicks;
    appState.quotaUnlockRequestAt = null; // Fenster nach Speichern wieder schließen
    await saveState(appState);

    renderQuotaSettingsSection();
    updateStatsFooter();
    updateLockAndSlateVisibility();
  });

  // Kanal hinzufügen über @Name, Link oder UC-ID
  document.getElementById("add-channel-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = document.getElementById("new-channel-input");
    const feedback = document.getElementById("channel-feedback");
    const btn = document.getElementById("btn-add-channel");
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
        appState.settings.channels.unshift({
          id: channelData.id,
          title: channelData.title,
          level: 3,
        });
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

  document.getElementById("channel-search").addEventListener("input", (e) => {
    channelSearchQuery = e.target.value;
    renderChannelList();
  });

  // Begrenzung für „Neu mischen“ auf 1× pro Tag
  document.getElementById("btn-refresh-slate").addEventListener("click", async () => {
    if (getRemainingReshuffles(appState) <= 0) return;
    const today = getTodayString();
    appState.reshuffles = {
      day: today,
      count: (appState.reshuffles?.day === today ? Number(appState.reshuffles.count) || 0 : 0) + 1,
    };
    await saveState(appState);
    updateReshuffleButton();

    const videos = await ensureTodaySlate(true);
    renderVideos(videos);
  });

  // Backup Export / Import
  document.getElementById("btn-export-json").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(appState, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `daycue-backup-${getTodayString()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById("input-import-json").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (Array.isArray(parsed.watchedIds)) {
        appState.watchedIds = Array.from(new Set([...appState.watchedIds, ...parsed.watchedIds]));
      }
      if (Array.isArray(parsed.shownIds)) {
        appState.shownIds = Array.from(new Set([...appState.shownIds, ...parsed.shownIds]));
      }
      if (Array.isArray(parsed.later)) {
        appState.later = parsed.later;
      }
      if (Array.isArray(parsed.settings?.channels)) {
        appState.settings.channels = parsed.settings.channels;
      }
      await saveState(appState);
      updateStatsFooter();
      renderChannelList();
      showBanner("Backup erfolgreich importiert.");
    } catch {
      showBanner("Die Backup-Datei konnte nicht gelesen werden.");
    }
  });
}

async function init() {
  document.getElementById("today-label").textContent = formatDateHeading();
  appState = await loadState();
  applyTheme(appState.theme);
  updateStatsFooter();
  updateReshuffleButton();
  setupPWAInstall();
  bindEvents();
  updateLockAndSlateVisibility();

  const lockStatus = isDayLocked(appState);
  if (!lockStatus.locked) {
    try {
      const videos = await ensureTodaySlate(false);
      renderVideos(videos);
    } catch (err) {
      showBanner(`Fehler beim Laden der Kanäle: ${err.message}`);
    }
  }
}

init();
