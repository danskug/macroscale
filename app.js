// Copyright (c) 2026 Daniel Granström. All rights reserved.
import {
  APP_VERSION,
  DEFAULT_SETTINGS,
  computeKcalFromMacros,
  getSettings,
  saveSettings,
  getMealsByDate,
  getMealsInRange,
  getAllMeals,
  saveMeal,
  deleteMeal,
  restoreMeal,
  getFavorites,
  saveFavorite,
  deleteFavorite,
  getRecipes,
  saveRecipe,
  deleteRecipe,
  restoreRecipe,
  ensureExampleRecipe,
  getDayMode,
  getAllDayModes,
  setDayMode,
  getDayHealth,
  saveDayHealth,
  clearAllData,
  exportPayload,
  importBackup,
  getSyncSnapshot,
  applySyncedState,
  logAppError,
  getErrorLog,
  clearErrorLog,
  getFeedbackItems,
  saveFeedbackItem,
  updateFeedbackItem,
  deleteFeedbackItem,
} from "./db.js";
import {
  compressImage,
  createThumbnail,
  captureVideoFrame,
  extractPhotoTimestamp,
  analyzeMealImages,
  analyzeRecipeIngredients,
  analyzeProductPackage,
  generateRecipeDetails,
  generateMealTitle,
  generateDailyCoach,
  readBarcodeDigitsFromImage,
  testApiKey,
} from "./gemini.js";
import { resolveGenericFoodVisual } from "./foodMedia.js";
import {
  lookupBarcode,
  cacheCustomBarcodeProduct,
  getRecentBarcodes,
  getRecentBarcodesForMealType,
  recordRecentBarcode,
  getBarcodeVideoEl,
  startLiveScanner,
  stopLiveScanner,
} from "./barcode.js";
import { syncWithGoogleDrive } from "./driveSync.js";
import {
  setActiveLang,
  getActiveLang,
  getLocale,
  t,
  getGreetingPool,
  displayMealType,
  applyStaticTranslations,
} from "./i18n.js";

// ---------- Date & formatting helpers ----------
function toDateKey(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDays(dateKey, delta) {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + delta);
  return toDateKey(dt);
}

function formatDateLabel(dateKey) {
  const todayKey = toDateKey(new Date());
  const yestKey = addDays(todayKey, -1);
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  const loc = getLocale();
  const short = dt.toLocaleDateString(loc, { day: "numeric", month: "short" });
  if (dateKey === todayKey) return `${t("todayLabel")}, ${short}`;
  if (dateKey === yestKey) return `${t("yesterdayLabel")}, ${short}`;
  return dt.toLocaleDateString(loc, { weekday: "short", day: "numeric", month: "short" });
}

function guessMealTypeByHour() {
  const h = new Date().getHours();
  if (h < 10) return "Frukost";
  if (h < 14) return "Lunch";
  if (h < 16) return "Mellanmål";
  if (h < 20) return "Middag";
  return "Kvällsmål";
}

function round1(n) {
  return Math.round((Number(n) || 0) * 10) / 10;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function uid() {
  if (crypto && crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

const RECIPE_DRAFT_KEY = "macroscale_recipe_draft_v1";
const MAX_BUCKET_PHOTOS = 10;

let picadeliCatalogCache = null;
async function loadPicadeliCatalog() {
  if (picadeliCatalogCache) return picadeliCatalogCache;
  try {
    const res = await fetch("./picadeli.json");
    if (!res.ok) return [];
    const data = await res.json();
    picadeliCatalogCache = Array.isArray(data?.items) ? data.items : [];
    for (const p of picadeliCatalogCache) {
      if (p?.id && p?.imageUrl) {
        state.picadeliImageMap.set(String(p.id), p.imageUrl);
      }
    }
    return picadeliCatalogCache;
  } catch {
    return [];
  }
}

function createBucket(index = 1) {
  return {
    id: uid(),
    label: `Omgång ${index}`,
    plateTared: true,
    picadeliMode: false,
    images: [], // { base64, mimeType, dataUrl, thumbUrl, capturedAt }
    scannedProducts: [], // { ean, name, defaultGrams, packageGrams, pieceGrams, amountMode, amountValue, per100g }
    weighedItems: [], // { id, name, amount, unit }
    draftName: "",
    draftAmount: "1",
    draftUnit: "pkt",
  };
}

const initialBucket = createBucket(1);

// ---------- App State ----------
const state = {
  activeTab: "today",
  selectedDate: toDateKey(new Date()),
  calYear: new Date().getFullYear(),
  calMonth: new Date().getMonth(),
  dayMode: "rest",
  mealType: guessMealTypeByHour(),
  buckets: [initialBucket],
  activeBucketId: initialBucket.id,
  recipeQueuedImages: [],
  productAiImages: [],
  productAiContext: null,
  cameraTarget: "bucket", // "bucket" | "recipe" | "product-ai"
  barcodeTarget: "bucket", // "bucket" | "review" | "recipe"
  editingMealId: null,
  editingMealCreatedAt: null,
  mealTimeOverride: null,
  mealThumbnails: [],
  recipePickerTarget: "log", // "log" | "review"
  reviewItems: null,
  reviewScaleSummary: "",
  reviewConfidence: "medel",
  mealTitleManuallyEdited: false,
  aiTitleGeneratedForCurrentItems: false,
  aiTitleSeq: 0,
  recipeView: "list", // "list" | "editor"
  recipeViewMode: "compact", // "compact" | "cards"
  recipeCategoryFilter: "all",
  recipeSort: "recent",
  recipeDraft: null,
  recipeLogContext: null,
  barcodeAmountContext: null,
  feedbackKind: "idea",
  editingFeedbackId: null,
  showAllOpenFeedback: false,
  showAllArchivedFeedback: false,
  greetingSeed: Math.floor(Math.random() * 10000),
  lastHiddenAt: 0,
  isAnalyzing: false,
  picadeliImageMap: new Map(),
  coachContext: null,
};

const ING_PLACEHOLDER_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/></svg>`;

function renderIngThumbHtml(src, prefix = "meal-ing", itemName = "") {
  const thumbCls = `${prefix}-thumb`;
  let imgSrc = src || "";
  if (!imgSrc && itemName) {
    const generic = resolveGenericFoodVisual(itemName, state.picadeliImageMap);
    if (generic?.type === "image") {
      imgSrc = generic.url;
    } else if (generic?.type === "tile") {
      return `<span class="${thumbCls} ${thumbCls}-food" style="background:${generic.bg}" aria-hidden="true">${generic.emoji}</span>`;
    }
  }
  const phHtml = `<span class="${thumbCls} ${thumbCls}-placeholder" aria-hidden="true">${ING_PLACEHOLDER_SVG}</span>`;
  if (!imgSrc) return phHtml;
  const fallbackPh = `<span class="${thumbCls} ${thumbCls}-placeholder" style="display:none" aria-hidden="true">${ING_PLACEHOLDER_SVG}</span>`;
  return `<span class="${thumbCls}-wrap"><img class="${thumbCls}" src="${escapeHtml(imgSrc)}" alt="" loading="lazy" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='inline-flex'">${fallbackPh}</span>`;
}

function formatHHMM(tsOrDate) {
  const d = tsOrDate instanceof Date ? tsOrDate : new Date(tsOrDate || Date.now());
  if (Number.isNaN(d.getTime())) return "12:00";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function normalizeTimeStrToHHMM(timeStr, fallbackTs) {
  const m = String(timeStr || "").trim().match(/(\d{1,2})[:.](\d{2})/);
  if (m) {
    const hh = Math.min(23, Math.max(0, Number(m[1])));
    const mm = Math.min(59, Math.max(0, Number(m[2])));
    return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
  }
  return formatHHMM(fallbackTs || Date.now());
}

function buildMealTimestamp(dateKey, hhmmStr, fallbackCreatedAt) {
  const tm = String(hhmmStr || "").trim().match(/^(\d{1,2}):(\d{2})$/);
  const dm = String(dateKey || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (tm && dm) {
    const dt = new Date(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), Number(tm[1]), Number(tm[2]), 0, 0);
    if (!Number.isNaN(dt.getTime())) {
      return {
        createdAt: dt.getTime(),
        timeStr: dt.toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" }),
      };
    }
  }
  const fb = fallbackCreatedAt || Date.now();
  const d = new Date(fb);
  return {
    createdAt: fb,
    timeStr: d.toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" }),
  };
}

let activeAiAbortController = null;
if (typeof window !== "undefined") {
  window.addEventListener("gemini-retry", (e) => {
    if (!state.isAnalyzing) return;
    const bar = document.getElementById("aiStatusBar");
    const txt = document.getElementById("aiStatusText");
    if (bar && txt && e?.detail) {
      bar.classList.remove("hidden");
      txt.textContent = t("aiRetryingStatus", {
        s: e.detail.delaySec,
        a: e.detail.attempt,
        m: e.detail.max,
      });
    }
  });
}

let toastTimer = null;
let pendingUndoFn = null;
function showToast(msg, { onUndo = null, duration = null } = {}) {
  const box = document.getElementById("toastBox");
  const msgEl = document.getElementById("toastMsg");
  const undoBtn = document.getElementById("toastUndoBtn");
  msgEl.textContent = msg;
  pendingUndoFn = typeof onUndo === "function" ? onUndo : null;
  undoBtn.classList.toggle("hidden", !pendingUndoFn);
  box.classList.remove("hidden");
  clearTimeout(toastTimer);
  const ms = duration || (pendingUndoFn ? 5500 : 2800);
  toastTimer = setTimeout(() => {
    box.classList.add("hidden");
    pendingUndoFn = null;
  }, ms);
}

function wrapSwipe(innerHtml, attrs, small = false) {
  return `<div class="swipe-wrap${small ? " swipe-wrap-sm" : ""}" ${attrs}><div class="swipe-bg" aria-hidden="true"><span class="swipe-hold-bar"></span><span class="swipe-bg-label">${escapeHtml(t("swipePullHold"))}</span></div><div class="swipe-fg">${innerHtml}</div></div>`;
}

function capitalizeWord(str) {
  const s = String(str || "");
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
}

function getLocalizedRecipeField(recipe, baseKey) {
  if (!recipe) return "";
  if (getActiveLang() === "fi") {
    return recipe[`${baseKey}Fi`] || recipe[baseKey] || "";
  }
  return recipe[baseKey] || "";
}

const MACRO_ICONS = {
  protein: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 6.5L17.5 17.5"/><path d="M21 21l-1-1"/><path d="M3 3l1 1"/><path d="M18 22l4-4"/><path d="M2 6l4-4"/><path d="M3 10l7-7"/><path d="M14 21l7-7"/></svg>`,
  carbs: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 22L16 8"/><path d="M3.47 12.53L5 11l1.53 1.53a3.5 3.5 0 0 1 0 4.94L5 19l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z"/><path d="M7.47 8.53L9 7l1.53 1.53a3.5 3.5 0 0 1 0 4.94L9 15l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z"/><path d="M11.47 4.53L13 3l1.53 1.53a3.5 3.5 0 0 1 0 4.94L13 11l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z"/></svg>`,
  fat: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>`,
  fiber: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/></svg>`,
};

const MACRO_LABEL_KEYS = {
  protein: "protein",
  carbs: "carbsShort",
  fat: "fat",
  fiber: "fiber",
};

function macroBadge(type, valueText) {
  const ico = MACRO_ICONS[type] || "";
  const lbl = t(MACRO_LABEL_KEYS[type] || type);
  return `<span class="macro-tag macro-tag-${type}" title="${escapeHtml(lbl)}">${ico}<span>${escapeHtml(valueText)}</span></span>`;
}

function macroChipsSummary({ protein, carbs, fat, fiber } = {}) {
  const parts = [];
  if (protein !== undefined) parts.push(macroBadge("protein", `${round1(protein)} g`));
  if (carbs !== undefined) parts.push(macroBadge("carbs", `${round1(carbs)} g`));
  if (fat !== undefined) parts.push(macroBadge("fat", `${round1(fat)} g`));
  if (fiber !== undefined) parts.push(macroBadge("fiber", `${round1(fiber)} g`));
  return parts.join("");
}

const ACCENT_PRESETS_DARK = ["#f4f4f5", "#4ade80", "#38bdf8", "#a1a1aa", "#f59e0b", "#fb7185", "#c084fc", "#2dd4bf"];
const ACCENT_PRESETS_LIGHT = ["#18181b", "#15803d", "#0369a1", "#52525b", "#b45309", "#be123c", "#7e22ce", "#0f766e"];

function hexToRgb(hex) {
  const clean = String(hex || "").replace("#", "");
  if (clean.length !== 6) return { r: 17, g: 17, b: 17 };
  return {
    r: parseInt(clean.slice(0, 2), 16) || 0,
    g: parseInt(clean.slice(2, 4), 16) || 0,
    b: parseInt(clean.slice(4, 6), 16) || 0,
  };
}

function contrastOnColor(hex) {
  const { r, g, b } = hexToRgb(hex);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.58 ? "#111113" : "#ffffff";
}

function applyTheme(theme = getSettings().theme, settings = getSettings()) {
  const mode = ["auto", "light", "dark"].includes(theme) ? theme : "auto";
  if (mode === "auto") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", mode);
  }
  const isDark =
    mode === "dark" ||
    (mode === "auto" && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
    m.setAttribute("content", isDark ? "#111113" : "#F4F4F6");
  });

  const accent = isDark
    ? (settings.accentDark || DEFAULT_SETTINGS.accentDark)
    : (settings.accentLight || DEFAULT_SETTINGS.accentLight);
  const { r, g, b } = hexToRgb(accent);
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty("--emerald", accent);
  rootStyle.setProperty("--emerald-dim", `rgba(${r}, ${g}, ${b}, ${isDark ? 0.14 : 0.12})`);
  rootStyle.setProperty("--emerald-glow", `rgba(${r}, ${g}, ${b}, ${isDark ? 0.14 : 0.16})`);
  rootStyle.setProperty("--on-emerald", contrastOnColor(accent));
}

let scanAudioCtx = null;
function unlockScanAudio() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!scanAudioCtx) scanAudioCtx = new AC();
    if (scanAudioCtx.state === "suspended") scanAudioCtx.resume().catch(() => {});
  } catch {
    // ignore Web Audio restriction
  }
}

function playScanBlip() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!scanAudioCtx) scanAudioCtx = new AC();
    if (scanAudioCtx.state === "suspended") scanAudioCtx.resume().catch(() => {});
    const now = scanAudioCtx.currentTime;
    const osc = scanAudioCtx.createOscillator();
    const gain = scanAudioCtx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(1320, now);
    osc.frequency.exponentialRampToValueAtTime(1760, now + 0.045);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.14, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
    osc.connect(gain);
    gain.connect(scanAudioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.09);
  } catch {
    // ignore audio errors
  }
}

function playCameraPlupp() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!scanAudioCtx) scanAudioCtx = new AC();
    if (scanAudioCtx.state === "suspended") scanAudioCtx.resume().catch(() => {});
    const now = scanAudioCtx.currentTime;
    const osc = scanAudioCtx.createOscillator();
    const gain = scanAudioCtx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(320, now);
    osc.frequency.exponentialRampToValueAtTime(640, now + 0.065);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.18, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
    osc.connect(gain);
    gain.connect(scanAudioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.09);
  } catch {
    // ignore audio errors
  }
}

function pickGreeting(poolKey) {
  const pool = getGreetingPool(poolKey);
  return pool[Math.abs(state.greetingSeed) % pool.length];
}

function updateTodaySyncButton(settings = getSettings()) {
  const btn = document.getElementById("todayQuickSyncBtn");
  if (!btn) return;
  const hasClient = Boolean(settings.googleClientId);
  const lastMs = settings.lastDriveSync ? Date.parse(settings.lastDriveSync) : NaN;
  const isStale = !settings.lastDriveSync || Number.isNaN(lastMs) || Date.now() - lastMs > 3 * 24 * 60 * 60 * 1000;
  btn.classList.toggle("hidden", !(hasClient && isStale));
  btn.title = t("todaySyncTitle");
}

function updatePortraitLock() {
  const isCoarse = window.matchMedia?.("(pointer: coarse)")?.matches;
  const minScreen = Math.min(window.screen?.width || 999, window.screen?.height || 999);
  const isPhone = Boolean(isCoarse && minScreen <= 600);
  const oriType = window.screen?.orientation?.type || "";
  const isLandscape = oriType
    ? oriType.startsWith("landscape")
    : Math.abs(window.orientation || 0) === 90;
  document.body.classList.toggle("is-landscape-locked", Boolean(isPhone && isLandscape));
}

function updateTodayHeader(dateKey) {
  const todayKey = toDateKey(new Date());
  const yestKey = addDays(todayKey, -1);
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  const loc = getLocale();
  const eyebrow = dt
    .toLocaleDateString(loc, { weekday: "long", day: "numeric", month: "short" })
    .replace(".", "")
    .toUpperCase();
  document.getElementById("todayEyebrow").textContent = eyebrow;

  let heading = capitalizeWord(dt.toLocaleDateString(loc, { weekday: "long" }));
  if (dateKey === todayKey) {
    const h = new Date().getHours();
    if (h >= 5 && h <= 9) heading = pickGreeting("greetingsMorning");
    else if (h >= 10 && h <= 16) heading = pickGreeting("greetingsDay");
    else if (h >= 17 && h <= 22) heading = pickGreeting("greetingsEvening");
    else heading = pickGreeting("greetingsNight");
    const name = (getSettings().userName || "").trim();
    heading = name ? `${heading} ${name}!` : `${heading}!`;
  } else if (dateKey === yestKey) {
    heading = t("yesterdayLabel");
  }
  document.getElementById("todayHeading").textContent = heading;
}

// ---------- Navigation ----------
async function switchTab(tabName) {
  await flushPendingInlineDeletes();
  state.activeTab = tabName;
  document.querySelectorAll(".tab-panel").forEach((el) => {
    el.classList.toggle("active", el.dataset.tab === tabName);
  });
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.nav === tabName);
  });
  window.scrollTo({ top: 0, behavior: "instant" });

  if (tabName === "today") renderToday();
  if (tabName === "log") renderLogTab();
  if (tabName === "recipes") renderRecipesTab();
  if (tabName === "week") renderWeekTab();
  if (tabName === "settings") renderSettingsTab();
}

// ---------- Energy Timeline & Daily AI Coach ----------
function parseMealHourFloat(meal) {
  const tm = String(meal?.timeStr || "").match(/(\d{1,2})[:.](\d{2})/);
  if (tm) return Number(tm[1]) + Number(tm[2]) / 60;
  if (meal?.createdAt) {
    const d = new Date(meal.createdAt);
    if (!Number.isNaN(d.getTime())) return d.getHours() + d.getMinutes() / 60;
  }
  return 12;
}

function computeEnergyCurveAt(hour, mealWaves) {
  let energy = 0;
  for (const mw of mealWaves) {
    const dt = hour - mw.h;
    if (dt <= 0 || dt > mw.dur * 1.4) continue;
    const norm =
      dt < 0.5
        ? Math.sin((dt / 0.5) * (Math.PI / 2))
        : Math.exp(-Math.pow((dt - 0.5) / (mw.dur * 0.62), 1.65));
    energy += mw.amp * Math.max(0, norm);
  }
  return Math.min(1.0, energy);
}

function buildEnergyCurvePoints(startH, endH, mealWaves, steps, toX, baseY, plotH, extraHours = []) {
  const spanH = endH - startH;
  const hrs = [];
  for (let i = 0; i <= steps; i++) {
    hrs.push(startH + (spanH * i) / steps);
  }
  for (const mw of mealWaves) {
    for (const off of [0, 0.15, 0.32, 0.5]) {
      const tH = mw.h + off;
      if (tH >= startH && tH <= endH) hrs.push(tH);
    }
  }
  for (const eh of extraHours) {
    if (Number.isFinite(eh) && eh >= startH && eh <= endH) hrs.push(eh);
  }
  hrs.sort((a, b) => a - b);
  const uniq = [];
  for (const h of hrs) {
    if (uniq.length === 0 || Math.abs(h - uniq[uniq.length - 1]) > 0.002) {
      uniq.push(h);
    }
  }
  return uniq.map((h) => ({
    x: toX(h),
    y: baseY - computeEnergyCurveAt(h, mealWaves) * plotH,
  }));
}

function renderEnergyTimeline(meals, dateKey) {
  const svg = document.getElementById("energyTimelineSvg");
  const statusEl = document.getElementById("timelineStatusPill");
  if (!svg || !statusEl) return;

  const startH = 6;
  const endH = 23;
  const spanH = endH - startH;
  const w = 360;
  const padL = 12;
  const padR = 12;
  const padT = 20;
  const baseY = 58;
  const plotH = baseY - padT;
  const plotW = w - padL - padR;
  const toX = (h) => padL + ((Math.min(endH, Math.max(startH, h)) - startH) / spanH) * plotW;

  const isToday = dateKey === toDateKey(new Date());
  const now = new Date();
  const nowH = now.getHours() + now.getMinutes() / 60;

  const mealWaves = (meals || [])
    .map((m) => {
      const kcal = Number(m.totals?.kcal) || 0;
      const prot = Number(m.totals?.protein) || 0;
      const fib = Number(m.totals?.fiber) || 0;
      const dur = Math.min(5.5, Math.max(1.8, 1.9 + kcal / 450 + (prot / 45) * 0.55 + (fib / 14) * 0.45));
      const amp = Math.min(0.95, Math.max(0.28, kcal / 650 + prot / 90));
      return { h: parseMealHourFloat(m), dur, amp, timeStr: m.timeStr || formatHHMM(m.createdAt) };
    })
    .sort((a, b) => a.h - b.h);

  if (mealWaves.length === 0) {
    statusEl.textContent = t("timelineEmpty");
    statusEl.className = "timeline-status is-empty";
  } else if (!isToday) {
    statusEl.textContent = t("timelineDoneDay");
    statusEl.className = "timeline-status is-empty";
  } else {
    const curE = computeEnergyCurveAt(nowH, mealWaves);
    let remHours = 0;
    for (let dt = 0.25; dt <= 6; dt += 0.25) {
      if (computeEnergyCurveAt(nowH + dt, mealWaves) >= 0.22) remHours = dt;
      else if (dt > 0.25) break;
    }
    if (curE < 0.22 && remHours === 0) {
      statusEl.textContent = t("timelineRefuel");
      statusEl.className = "timeline-status is-low";
    } else {
      const hDisp = Math.max(0.5, Math.round(remHours * 2) / 2);
      statusEl.textContent = t("timelineLeftHours", { h: hDisp });
      statusEl.className = "timeline-status";
    }
  }

  let out = `<defs>
    <linearGradient id="tlFillGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="var(--macro-protein)" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="var(--macro-protein)" stop-opacity="0.02"/>
    </linearGradient>
  </defs>`;
  out += `<line x1="${padL}" y1="${baseY}" x2="${w - padR}" y2="${baseY}" stroke="var(--border)" stroke-width="1"/>`;

  if (mealWaves.length > 0) {
    const pts = buildEnergyCurvePoints(startH, endH, mealWaves, 48, toX, baseY, plotH, isToday ? [nowH] : []);
    const lineD = pts.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    const areaD = `${lineD} L${pts[pts.length - 1].x.toFixed(1)},${baseY} L${pts[0].x.toFixed(1)},${baseY} Z`;
    out += `<path d="${areaD}" fill="url(#tlFillGrad)"/>`;
    out += `<path d="${lineD}" fill="none" stroke="var(--macro-protein)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;

    mealWaves.forEach((mw) => {
      const hClamped = Math.min(endH, Math.max(startH, mw.h));
      const cx = toX(hClamped);
      const cy = baseY - computeEnergyCurveAt(hClamped, mealWaves) * plotH;
      out += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.4" fill="var(--surface)" stroke="var(--macro-protein)" stroke-width="2"><title>${escapeHtml(mw.timeStr)}</title></circle>`;
    });
  }

  if (isToday && nowH >= startH && nowH <= endH) {
    const nx = toX(nowH);
    const nowY = baseY - computeEnergyCurveAt(nowH, mealWaves) * plotH;
    const nowText = t("timelineNowLbl");
    const bx = Math.min(w - padR - 15, Math.max(padL + 15, nx));
    const bw = Math.max(24, nowText.length * 6.2 + 10);
    out += `<line class="tl-now-line" x1="${nx.toFixed(1)}" y1="16" x2="${nx.toFixed(1)}" y2="${baseY}"/>`;
    out += `<rect class="tl-now-badge" x="${(bx - bw / 2).toFixed(1)}" y="2" width="${bw.toFixed(1)}" height="13" rx="5" ry="5"/>`;
    out += `<text class="tl-now-lbl" x="${bx.toFixed(1)}" y="11.2" text-anchor="middle">${escapeHtml(nowText)}</text>`;
    out += `<circle class="tl-now-pulse" cx="${nx.toFixed(1)}" cy="${nowY.toFixed(1)}" r="5.5"/>`;
    out += `<circle class="tl-now-dot" cx="${nx.toFixed(1)}" cy="${nowY.toFixed(1)}" r="3"/>`;
  }

  [6, 12, 18, 23].forEach((h) => {
    const hx = toX(h);
    out += `<text class="tl-axis-lbl" x="${hx.toFixed(1)}" y="${baseY + 13}" text-anchor="${h === 6 ? "start" : h === 23 ? "end" : "middle"}">${String(h).padStart(2, "0")}</text>`;
  });

  svg.innerHTML = out;
}

function formatCoachTextWithProteinBadge(text) {
  return escapeHtml(text || "").replace(
    /(\+?\d+(?:[.,]\d+)?)\s*g\s+(?:protein|proteiinia?|P)\b/gi,
    (_, num) => macroBadge("protein", `${num} g`)
  );
}

function renderCoachPayload(payload) {
  const titleEl = document.getElementById("coachTitle");
  const summaryEl = document.getElementById("coachSummary");
  const tipsEl = document.getElementById("coachTipsList");
  const btnLbl = document.getElementById("coachBtnLabel");
  if (!titleEl || !summaryEl || !tipsEl) return;

  titleEl.innerHTML = formatCoachTextWithProteinBadge(payload.headline || "");
  summaryEl.innerHTML = formatCoachTextWithProteinBadge(payload.summary || "");
  const tips = Array.isArray(payload.tips) ? payload.tips : [];
  if (tips.length === 0) {
    tipsEl.classList.add("hidden");
    tipsEl.innerHTML = "";
  } else {
    tipsEl.innerHTML = tips
      .map(
        (tip) => `
      <div class="coach-tip-row">
        <div class="coach-tip-copy">
          <strong>${formatCoachTextWithProteinBadge(tip.title)}</strong>
          <span>${formatCoachTextWithProteinBadge(tip.detail)}</span>
        </div>
        ${tip.kcal > 0 || tip.protein > 0
          ? `<div class="coach-tip-meta"><span>${tip.kcal > 0 ? `${tip.kcal} kcal` : ""}</span>${tip.protein > 0 ? macroBadge("protein", `+${tip.protein} g`) : ""}</div>`
          : ""}
      </div>`
      )
      .join("");
    tipsEl.classList.remove("hidden");
  }
  if (btnLbl) btnLbl.textContent = t("coachRefreshBtn");
}

async function renderCoachCard({ dateKey, meals, totals, targets, settings }) {
  const card = document.getElementById("coachCard");
  if (!card) return;
  const todayKey = toDateKey(new Date());
  if (!settings.apiKey || dateKey !== todayKey) {
    card.classList.add("hidden");
    state.coachContext = null;
    return;
  }

  let yestMeals = [];
  let yestTotals = null;
  let yestTargets = null;
  if (meals.length === 0) {
    const yestKey = addDays(dateKey, -1);
    yestMeals = await getMealsByDate(yestKey);
    if (yestMeals.length > 0) {
      yestTotals = yestMeals.reduce(
        (acc, m) => {
          acc.kcal += m.totals?.kcal || 0;
          acc.protein += m.totals?.protein || 0;
          acc.carbs += m.totals?.carbs || 0;
          acc.fat += m.totals?.fat || 0;
          acc.fiber += m.totals?.fiber || 0;
          return acc;
        },
        { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 }
      );
      const yMode = await getDayMode(yestKey);
      yestTargets = yMode === "training" ? settings.trainingTargets : settings.restTargets;
    }
  }

  if (meals.length === 0 && yestMeals.length === 0) {
    card.classList.add("hidden");
    state.coachContext = null;
    return;
  }

  const mode = meals.length === 0 ? "morning" : "today";
  const sig = `${mode}:${meals.length}:${Math.round(totals.kcal)}:${Math.round(totals.protein)}:${yestMeals.length}`;
  state.coachContext = { dateKey, mode, sig, totals, targets, meals, yestTotals, yestTargets, yestMeals };

  card.classList.remove("hidden");
  const badgeEl = document.getElementById("coachModeBadge");
  const titleEl = document.getElementById("coachTitle");
  const summaryEl = document.getElementById("coachSummary");
  const tipsEl = document.getElementById("coachTipsList");
  const btnLbl = document.getElementById("coachBtnLabel");
  if (badgeEl) badgeEl.textContent = mode === "morning" ? t("coachBadgeMorning") : t("coachBadgeToday");

  try {
    const cached = JSON.parse(localStorage.getItem(`macroscale_coach_v1_${dateKey}`) || "null");
    if (cached && cached.sig === sig && cached.data) {
      renderCoachPayload(cached.data);
      return;
    }
  } catch {
    // ignore corrupt cache
  }

  tipsEl?.classList.add("hidden");
  if (tipsEl) tipsEl.innerHTML = "";
  if (btnLbl) btnLbl.textContent = t("coachAskBtn");
  if (mode === "morning") {
    titleEl.innerHTML = formatCoachTextWithProteinBadge(t("coachMorningPrompt", {
      kcal: Math.round(yestTotals.kcal),
      prot: Math.round(yestTotals.protein),
    }));
    summaryEl.textContent = t("coachMorningHint");
  } else {
    const remKcal = Math.round(targets.kcal - totals.kcal);
    const remProt = Math.max(0, Math.round(targets.protein - totals.protein));
    titleEl.textContent = t("coachTodayPrompt");
    summaryEl.innerHTML = remKcal >= 0
      ? formatCoachTextWithProteinBadge(t("coachTodayHint", { kcal: remKcal, prot: remProt }))
      : formatCoachTextWithProteinBadge(t("coachTodayOverHint", { over: Math.abs(remKcal) }));
  }
}

async function runDailyCoach() {
  const ctx = state.coachContext;
  const btn = document.getElementById("coachRefreshBtn");
  const btnLbl = document.getElementById("coachBtnLabel");
  const btnIco = document.getElementById("coachBtnIco");
  const spinner = document.getElementById("coachSpinner");
  if (!ctx || !btn || btn.disabled) return;
  const settings = getSettings();
  if (!settings.apiKey) return;

  btn.disabled = true;
  btnIco?.classList.add("hidden");
  spinner?.classList.remove("hidden");
  if (btnLbl) btnLbl.textContent = t("coachLoadingBtn");
  try {
    const [favorites, recipes] = await Promise.all([getFavorites(), getRecipes()]);
    const result = await generateDailyCoach({
      apiKey: settings.apiKey,
      model: settings.model,
      mode: ctx.mode,
      todayTotals: ctx.totals,
      todayTargets: ctx.targets,
      todayMeals: ctx.meals,
      yesterdayTotals: ctx.yestTotals,
      yesterdayTargets: ctx.yestTargets,
      yesterdayMeals: ctx.yestMeals,
      aiProfile: settings.aiProfile || "",
      favorites,
      recipes,
      lang: getActiveLang(),
    });
    try {
      localStorage.setItem(
        `macroscale_coach_v1_${ctx.dateKey}`,
        JSON.stringify({ sig: ctx.sig, data: result })
      );
    } catch {
      // ignore quota error
    }
    renderCoachPayload(result);
  } catch (err) {
    logAppError("ai-coach", err, { context: ctx.mode });
    showToast(err.message || t("aiFailed"));
    if (btnLbl) btnLbl.textContent = t("coachAskBtn");
  } finally {
    btn.disabled = false;
    spinner?.classList.add("hidden");
    btnIco?.classList.remove("hidden");
  }
}

function getEffectiveDayTargets(dateKey, dayMode, settings = getSettings()) {
  const base = dayMode === "training" ? settings.trainingTargets : settings.restTargets;
  const health = getDayHealth(dateKey);
  if (health && health.totalBurn > 0 && settings.useHealthTarget !== false) {
    const delta = Number.isFinite(Number(settings.healthDeltaKcal)) ? Number(settings.healthDeltaKcal) : -300;
    return {
      ...base,
      kcal: Math.max(1200, Math.round(health.totalBurn + delta)),
      _health: health,
    };
  }
  return { ...base, _health: health };
}

let lastHealthFetchAt = 0;

async function fetchHealthFromWebhook({ silent = true } = {}) {
  const s = getSettings();
  const baseUrl = (s.healthWebhookUrl || "").trim();
  if (!baseUrl) return false;
  lastHealthFetchAt = Date.now();
  const sep = baseUrl.includes("?") ? "&" : "?";
  const url = `${baseUrl}${sep}action=get`;

  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || data.ok === false || typeof data.days !== "object") {
      throw new Error(data?.error || t("healthFetchErrToast"));
    }
    let changed = false;
    let latestBurn = 0;
    const todayKey = toDateKey(new Date());
    for (const [dk, entry] of Object.entries(data.days || {})) {
      if (!entry || !(Number(entry.totalBurn) > 0)) continue;
      const existing = getDayHealth(dk);
      if (!existing || (Number(entry.updatedAt) || 0) > (Number(existing.updatedAt) || 0)) {
        saveDayHealth(dk, entry);
        changed = true;
      }
      if (dk === todayKey) latestBurn = Math.round(Number(entry.totalBurn));
    }
    if (changed) {
      if (state.activeTab === "today") renderToday();
      if (state.activeTab === "week") renderWeekTab();
      if (state.activeTab === "settings") renderSettingsTab();
    }
    if (!silent) {
      if (latestBurn > 0) showToast(t("healthUpdatedToast", { kcal: latestBurn }));
      else showToast(t("healthNoDataToast"));
    }
    return changed;
  } catch (err) {
    if (!silent) showToast(err?.message || t("healthFetchErrToast"));
    return false;
  }
}

function handleHealthUrlParams() {
  try {
    const params = new URLSearchParams(window.location.search);
    const activeRaw = params.get("activeKcal") ?? params.get("active");
    const restRaw = params.get("restingKcal") ?? params.get("resting") ?? params.get("basal");
    const totalRaw = params.get("totalKcal") ?? params.get("total");
    if (activeRaw === null && restRaw === null && totalRaw === null) return;

    const parseLocaleNum = (v) => Math.max(0, Number(String(v ?? "").replace(/\s+/g, "").replace(",", ".")) || 0);
    const active = parseLocaleNum(activeRaw);
    const resting = parseLocaleNum(restRaw);
    const total = parseLocaleNum(totalRaw);
    const totalBurn = active > 0 || resting > 0 ? Math.round(active + resting) : Math.round(total);
    if (!(totalBurn > 0)) return;

    const rawDate = (params.get("date") || "").trim();
    const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : toDateKey(new Date());
    saveDayHealth(dateKey, {
      activeKcal: Math.round(active),
      restingKcal: Math.round(resting),
      totalBurn,
      updatedAt: Date.now(),
    });
    state.selectedDate = dateKey;
    window.history.replaceState(null, "", window.location.pathname + window.location.hash);
    showToast(t("healthUpdatedToast", { kcal: totalBurn }));
  } catch {
    // ignore malformed URL params
  }
}

// ---------- Today View ----------
async function renderToday() {
  const settings = getSettings();
  state.dayMode = await getDayMode(state.selectedDate);
  const targets = getEffectiveDayTargets(state.selectedDate, state.dayMode, settings);
  const meals = await getMealsByDate(state.selectedDate);

  updateTodayHeader(state.selectedDate);
  updateTodaySyncButton(settings);
  document.getElementById("todayDateText").textContent = formatDateLabel(state.selectedDate);
  document.getElementById("backToTodayBtn")?.classList.toggle("hidden", state.selectedDate === toDateKey(new Date()));
  document.getElementById("modeRestBtn").classList.toggle("active", state.dayMode === "rest");
  document.getElementById("modeTrainBtn").classList.toggle("active", state.dayMode === "training");

  const totals = meals.reduce(
    (acc, m) => {
      acc.kcal += m.totals?.kcal || 0;
      acc.protein += m.totals?.protein || 0;
      acc.carbs += m.totals?.carbs || 0;
      acc.fat += m.totals?.fat || 0;
      acc.fiber += m.totals?.fiber || 0;
      return acc;
    },
    { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 }
  );

  const kcalDone = Math.round(totals.kcal);
  const rem = targets.kcal - kcalDone;
  const isOver = rem < 0;
  const loc = getLocale();
  document.getElementById("kcalConsumed").textContent = kcalDone.toLocaleString(loc);
  document.getElementById("kcalTarget").textContent = Math.round(targets.kcal).toLocaleString(loc);
  const remEl = document.getElementById("kcalRemaining");
  const remLblEl = document.getElementById("kcalRemLabel");
  remEl.textContent = isOver
    ? `+${Math.abs(rem).toLocaleString(loc)}`
    : rem.toLocaleString(loc);
  if (remLblEl) {
    remLblEl.textContent = isOver ? t("overTargetKcal") : t("kcalLeftUnit");
    remLblEl.classList.toggle("is-over", isOver);
  }
  remEl.classList.toggle("is-over", isOver);
  document.querySelector(".ring-wrap")?.classList.toggle("is-over", isOver);

  const burnPill = document.getElementById("healthBurnPill");
  const burnTxt = document.getElementById("healthBurnText");
  if (burnPill && burnTxt) {
    const burnVal = Math.round(targets._health?.totalBurn || 0);
    burnPill.classList.toggle("hidden", !(burnVal > 0));
    if (burnVal > 0) burnTxt.textContent = t("healthBurnBadge", { kcal: burnVal });
  }

  // SVG circle r = 52 -> circumference = 326.73
  const circ = 326.73;
  const ratio = Math.min(1, Math.max(0, kcalDone / Math.max(1, targets.kcal)));
  const ring = document.getElementById("kcalRingFill");
  ring.style.strokeDashoffset = String(circ * (1 - ratio));
  ring.style.stroke = isOver ? "var(--rose)" : "var(--emerald)";

  // Integrated 4 Colored Macro Rings (r = 22 -> circumference = 138.23)
  const setMacroRing = (ringId, _numId, valId, cur, tgt) => {
    const ringEl = document.getElementById(ringId);
    const valEl = document.getElementById(valId);
    const pct = Math.round((cur / Math.max(1, tgt)) * 100);
    if (ringEl) ringEl.closest(".macro-ring-wrap")?.setAttribute("title", `${pct}%`);
    if (valEl) valEl.textContent = `${Math.round(cur)}/${Math.round(tgt)}g`;
    if (ringEl) {
      const ratioM = Math.min(1, Math.max(0, cur / Math.max(1, tgt)));
      ringEl.style.strokeDashoffset = String(138.23 * (1 - ratioM));
    }
  };
  setMacroRing("macroRingProtein", "proteinNum", "proteinVal", totals.protein, targets.protein);
  setMacroRing("macroRingCarbs", "carbsNum", "carbsVal", totals.carbs, targets.carbs);
  setMacroRing("macroRingFat", "fatNum", "fatVal", totals.fat, targets.fat);
  setMacroRing("macroRingFiber", "fiberNum", "fiberVal", totals.fiber, targets.fiber);

  renderEnergyTimeline(meals, state.selectedDate);
  await renderCoachCard({ dateKey: state.selectedDate, meals, totals, targets, settings });

  // Quiet Expandable 1-Row Meal Cards
  const listEl = document.getElementById("todayMealsList");
  if (meals.length === 0) {
    listEl.innerHTML = `<div class="empty-state">${t("emptyMeals")}</div>`;
    return;
  }

  const plateIconSvg = `<svg class="svg-ico" style="width:20px;height:20px;color:var(--muted)" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/></svg>`;
  const mealTypeIcons = {
    Frukost: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v4"/><path d="M4.93 10.93l1.41 1.41"/><path d="M2 18h2"/><path d="M20 18h2"/><path d="M19.07 10.93l-1.41 1.41"/><path d="M22 22H2"/><path d="M16 18a4 4 0 0 0-8 0"/></svg>`,
    Lunch: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="M4.93 4.93l1.41 1.41"/><path d="M17.66 17.66l1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="M6.34 17.66l-1.41 1.41"/><path d="M19.07 4.93l-1.41 1.41"/></svg>`,
    Mellanmål: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 8h1a4 4 0 1 1 0 8h-1"/><path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z"/><line x1="6" y1="2" x2="6" y2="4"/><line x1="10" y1="2" x2="10" y2="4"/><line x1="14" y1="2" x2="14" y2="4"/></svg>`,
    Middag: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2v0a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/></svg>`,
    Kvällsmål: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>`,
  };
  const favSvg = `<svg class="svg-ico-sm" style="opacity:1" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
  const copySvg = `<svg class="svg-ico-sm" style="opacity:1" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
  const editSvg = `<svg class="svg-ico-sm" style="opacity:1" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`;
  const trashSvg = `<svg class="svg-ico-sm" style="opacity:1" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`;

  const recentImageByName = new Map();
  for (const rb of getRecentBarcodes(getActiveLang())) {
    if (rb.name && rb.imageUrl) recentImageByName.set(rb.name.toLowerCase(), rb.imageUrl);
  }

  listEl.innerHTML = meals
    .map((m) => {
      const thumbHtml =
        m.thumbnails && m.thumbnails.length > 0
          ? `<img src="${m.thumbnails[0]}" alt="${escapeHtml(m.title)}" class="meal-thumb" onerror="this.style.display='none'">`
          : `<div class="meal-thumb-placeholder">${plateIconSvg}</div>`;
      const timeStr = m.timeStr || "";
      const typeIcon = mealTypeIcons[m.mealType] || mealTypeIcons.Middag;
      const topIngs =
        (m.items || []).length > 1
          ? [...m.items]
              .sort((a, b) => (Number(b.grams) || 0) - (Number(a.grams) || 0))
              .slice(0, 3)
              .map((it) => it.name)
              .join(" · ")
          : "";
      const itemsHtml = (m.items || [])
        .map((it) => {
          const itemImg = it.imageUrl || recentImageByName.get(String(it.name || "").toLowerCase()) || "";
          const itemImgHtml = renderIngThumbHtml(itemImg, "meal-ing", it.name);
          return `
          <div class="meal-ing-row">
            ${itemImgHtml}
            <span class="meal-ing-name">${escapeHtml(it.name)}</span>
            <span class="meal-ing-grams">${Math.round(it.grams)} g</span>
            <span class="meal-ing-kcal">${Math.round(it.kcal)} kcal</span>
            <span class="meal-ing-ns">${renderNutriscoreBadge(it.nutriscore, true, { placeholder: true, estimated: Boolean(it.nutriscoreEstimated) })}</span>
          </div>`;
        })
        .join("");

      const cardHtml = `
      <article class="meal-card" data-meal-id="${escapeHtml(m.id)}">
        <div class="meal-summary-row" data-toggle-meal="${escapeHtml(m.id)}">
          ${thumbHtml}
          <div class="meal-info">
            <h3 class="meal-title">${escapeHtml(m.title)}</h3>
            <div class="meal-meta">
              <span class="meal-type-badge" data-meal-type="${escapeHtml(m.mealType || "")}">${typeIcon}<span>${escapeHtml(displayMealType(m.mealType))}</span></span>
              ${timeStr ? `<span class="meal-time-str">· ${escapeHtml(timeStr)}</span>` : ""}
            </div>
            ${topIngs ? `<div class="meal-top-ings">${escapeHtml(topIngs)}</div>` : ""}
          </div>
          <div class="meal-right-nums">
            <span class="meal-kcal-num">${Math.round(m.totals.kcal)} kcal</span>
            ${macroBadge("protein", `${round1(m.totals.protein)} g`)}
          </div>
        </div>
        <div class="meal-drawer">
          ${itemsHtml ? `<div class="meal-ing-list">${itemsHtml}</div>` : ""}
          <div class="meal-items-preview macro-inline-row">${macroBadge("carbs", `${round1(m.totals.carbs)} g`)}${macroBadge("fat", `${round1(m.totals.fat)} g`)}${macroBadge("fiber", `${round1(m.totals.fiber)} g`)}</div>
          <div class="meal-actions-row">
            <button type="button" class="icon-action-btn" data-action="fav" data-id="${escapeHtml(m.id)}">${favSvg}<span>${escapeHtml(t("favBtn"))}</span></button>
            <button type="button" class="icon-action-btn" data-action="copy" data-id="${escapeHtml(m.id)}">${copySvg}<span>${escapeHtml(t("copyBtn"))}</span></button>
            <button type="button" class="icon-action-btn" data-action="edit" data-id="${escapeHtml(m.id)}">${editSvg}<span>${escapeHtml(t("editBtn"))}</span></button>
            <button type="button" class="icon-action-btn" style="color:var(--rose)" data-action="del" data-id="${escapeHtml(m.id)}">${trashSvg}<span>${escapeHtml(t("deleteBtn"))}</span></button>
          </div>
        </div>
      </article>`;
      return wrapSwipe(cardHtml, `data-swipe-type="meal" data-swipe-id="${escapeHtml(m.id)}"`);
    })
    .join("");
}

function getBucketById(id) {
  if (!Array.isArray(state.buckets) || state.buckets.length === 0) {
    const b = createBucket(1);
    state.buckets = [b];
    state.activeBucketId = b.id;
  }
  return state.buckets.find((b) => b.id === id) || state.buckets[0];
}

function getActiveBucket() {
  return getBucketById(state.activeBucketId);
}

function isBucketNonEmpty(b) {
  return Boolean(
    b &&
      ((b.images && b.images.length > 0) ||
        (b.scannedProducts && b.scannedProducts.length > 0) ||
        (b.weighedItems && b.weighedItems.length > 0) ||
        (b.draftName && b.draftName.trim().length > 0))
  );
}

function hasAnyBucketContent() {
  return (state.buckets || []).some((b) => isBucketNonEmpty(b));
}

function hasAnyLogInput() {
  return hasAnyBucketContent() || Boolean(state.reviewItems?.length);
}

function getAllLogThumbnails() {
  const candidates = [
    ...(state.mealThumbnails || []),
    ...(state.buckets || [])
      .flatMap((b) => b.images || [])
      .map((img) => img.thumbUrl || img.dataUrl),
    ...(state.buckets || [])
      .flatMap((b) => b.scannedProducts || [])
      .map((p) => p.imageUrl),
  ].filter(Boolean);
  return [...new Set(candidates)].slice(0, 2);
}

function sortRecipesRecent(recipes) {
  return [...(recipes || [])].sort(
    (a, b) =>
      (b.lastUsedAt || 0) - (a.lastUsedAt || 0) ||
      (b.useCount || 0) - (a.useCount || 0) ||
      (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)
  );
}

async function renderLogRecipeStrip() {
  const block = document.getElementById("logRecipeStripBlock");
  const strip = document.getElementById("logRecipeStrip");
  const recipes = sortRecipesRecent(await getRecipes());
  if (recipes.length === 0) {
    block.classList.add("hidden");
    strip.innerHTML = "";
    return;
  }
  block.classList.remove("hidden");
  const bookIco = `<svg class="svg-ico-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`;
  strip.innerHTML = recipes
    .slice(0, 4)
    .map(
      (r) =>
        `<button type="button" class="recipe-quick-chip" data-quick-recipe="${escapeHtml(r.id)}">${bookIco}<span>${escapeHtml(getLocalizedRecipeField(r, "title"))}</span></button>`
    )
    .join("");
}

function cleanShortFoodName(rawName) {
  let s = String(rawName || "").split(" (")[0].trim();
  s = s.replace(/^(kotimaista|valio|arla|pirkka|rainbow|fazer|vaasan|meira|elovena|lidl|profeel|x-tra|coop|atria|hk|snellman|kariniemen)\s+/i, "");
  s = s.replace(/\b(sokeroimaton|laktoositon|laktosfri|rasvaton|fettfri|kevyt|luomu|ekologisk|\+kuitu)\b/gi, "");
  s = s.replace(/\s*\+\s*$/g, "").replace(/\s{2,}/g, " ").trim();
  if (s.length > 26) {
    s = s.slice(0, 25).trim() + "…";
  }
  return s || String(rawName || "").trim();
}

function buildShortMealTitle(items) {
  const list = (items || []).filter(Boolean);
  if (list.length === 0) return "";
  if (list.length === 1) return cleanShortFoodName(list[0].name);
  const head = list.slice(0, 2).map((it) => cleanShortFoodName(it.name));
  return `${head.join(" + ")}${list.length > 2 ? "…" : ""}`;
}

let aiTitleDebounceTimer = null;
function scheduleAutoAiMealTitle() {
  clearTimeout(aiTitleDebounceTimer);
  const settings = getSettings();
  if (!settings.apiKey || state.mealTitleManuallyEdited || !state.reviewItems?.length) return;
  const seq = ++state.aiTitleSeq;
  aiTitleDebounceTimer = setTimeout(async () => {
    if (seq !== state.aiTitleSeq || state.mealTitleManuallyEdited || !state.reviewItems?.length) return;
    try {
      const cleanItems = state.reviewItems.map(({ _base, ...rest }) => rest);
      const shortTitle = await generateMealTitle({
        apiKey: settings.apiKey,
        model: settings.model,
        items: cleanItems,
        mealType: state.mealType,
        lang: getActiveLang(),
      });
      if (shortTitle && seq === state.aiTitleSeq && !state.mealTitleManuallyEdited) {
        const titleEl = document.getElementById("reviewMealTitle");
        if (titleEl) titleEl.value = shortTitle;
        state.aiTitleGeneratedForCurrentItems = true;
      }
    } catch {
      // keep local concise title on background failure
    }
  }, 850);
}

function addItemsToLiveMeal(
  newItems,
  { titleHint = "", scaleSummary = "", confidence = "", thumbUrl = "", skipAutoTitle = false } = {}
) {
  if (!Array.isArray(newItems) || newItems.length === 0) return;
  if (!state.reviewItems) state.reviewItems = [];
  const prevTitle = document.getElementById("reviewMealTitle").value.trim();
  const prevFirstClean = cleanShortFoodName(state.reviewItems[0]?.name || "");
  state.reviewItems.push(...attachBase(newItems));

  if (thumbUrl && !state.mealThumbnails.includes(thumbUrl) && state.mealThumbnails.length < 2) {
    state.mealThumbnails.push(thumbUrl);
  }

  const titleEl = document.getElementById("reviewMealTitle");
  const autoTitle = titleHint || buildShortMealTitle(state.reviewItems);
  if (!state.mealTitleManuallyEdited) {
    if (!prevTitle || prevTitle === prevFirstClean || prevTitle === state.reviewItems[0]?.name) {
      titleEl.value = autoTitle;
    } else if (titleHint && state.reviewItems.length === newItems.length) {
      titleEl.value = titleHint;
    } else {
      titleEl.value = buildShortMealTitle(state.reviewItems);
    }
  }

  if (scaleSummary) {
    state.reviewScaleSummary = scaleSummary;
  } else if (!state.reviewScaleSummary) {
    state.reviewScaleSummary = t("barcodeComputed");
  }
  if (confidence) {
    state.reviewConfidence = confidence;
  } else if (!state.reviewConfidence) {
    state.reviewConfidence = t("confidenceHigh");
  }

  renderReviewCard();
  if (skipAutoTitle && titleHint) {
    state.aiTitleGeneratedForCurrentItems = true;
  } else {
    state.aiTitleGeneratedForCurrentItems = false;
    scheduleAutoAiMealTitle();
  }
}

// ---------- Log & Review View ----------
function computeRecipeNutriscore(recipe) {
  const items = recipe?.items || [];
  if (items.length === 0) return null;

  const gradeToNum = { a: 1, b: 2, c: 3, d: 4, e: 5 };
  const numToGrade = ["a", "a", "b", "c", "d", "e"];
  let totalItemG = 0;
  let coveredG = 0;
  let weightedSum = 0;

  for (const it of items) {
    const g = Math.max(0, Number(it.grams) || 0);
    totalItemG += g;
    const gLetter = String(it.nutriscore || "").trim().toLowerCase();
    if (gradeToNum[gLetter] && g > 0) {
      coveredG += g;
      weightedSum += gradeToNum[gLetter] * g;
    }
  }

  if (totalItemG > 0 && coveredG / totalItemG >= 0.5 && coveredG > 0) {
    const avg = Math.min(5, Math.max(1, Math.round(weightedSum / coveredG)));
    return { grade: numToGrade[avg], estimated: false };
  }

  const effG = getEffectiveRecipeWeight(recipe);
  const totals = recipe.totals || computeTotalsFromItems(items);
  if (!(effG > 0)) return null;

  const r100 = 100 / effG;
  const kcal100 = (Number(totals.kcal) || 0) * r100;
  const kj100 = kcal100 * 4.184;
  const p100 = (Number(totals.protein) || 0) * r100;
  const f100 = (Number(totals.fat) || 0) * r100;
  const fib100 = (Number(totals.fiber) || 0) * r100;

  const scoreBracket = (val, steps) => {
    let pts = 0;
    for (const s of steps) {
      if (val > s) pts += 1;
    }
    return pts;
  };

  const ePts = scoreBracket(kj100, [335, 670, 1005, 1340, 1675, 2010, 2345, 2680, 3015, 3350]);
  const allNames = items.map((it) => String(it.name || "").toLowerCase()).join(" | ");
  const hasRichDairyOrMeat = /(ost|juusto|smör|voi|grädde|kerma|nötfärs|nauta|fläsk|possu|bacon|pekoni|korv|makkara|smetana|crème)/.test(allNames);
  const satFatEst = f100 * (hasRichDairyOrMeat ? 0.42 : 0.30);
  const sPts = scoreBracket(satFatEst, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const hasAddedSugar = /(socker|sokeri|sylt|hillo|honung|hunaja|sirap|siirappi|choklad|suklaa|glass|jäätelö)/.test(allNames);
  const sugPts = hasAddedSugar ? 2 : 0;
  const hasHighSalt = /(ost|juusto|buljong|liemikuutio|soja|soija|bacon|pekoni|lasagne)/.test(allNames);
  const isSweetBowl = /(kvarg|rahka|lingon|puolukka|blåbär|mustikka|jordgub|mansikka|havre|kaura)/.test(allNames) && !hasRichDairyOrMeat;
  const saltPts = isSweetBowl ? 0 : hasHighSalt ? 2 : 1;

  const negPts = ePts + sPts + sugPts + saltPts;

  const fibPts = scoreBracket(fib100, [1.8, 3.0, 4.1, 5.2, 6.3]);
  const protPts = scoreBracket(p100, [2.4, 4.8, 7.2, 9.6, 12.0, 14.4, 16.8]);
  let fvlGrams = 0;
  for (const it of items) {
    const nm = String(it.name || "").toLowerCase();
    if (/(tomat|tomaatti|lök|sipuli|morot|porkkana|palsternacka|palsternakka|rotfrukt|juures|paprika|broccoli|parsakaali|spenat|pinaatti|lingon|puolukka|bär|marja|lins|linssi|bön|papu|grönsak|kasvis|äpple|omena|banan|banaani|mansikka|jordgub|hallon|vadelma|blåbär|mustikka)/.test(nm)) {
      fvlGrams += Math.max(0, Number(it.grams) || 0);
    }
  }
  const fvlPct = totalItemG > 0 ? (fvlGrams / totalItemG) * 100 : 0;
  const fvlPts = fvlPct >= 80 ? 5 : fvlPct >= 60 ? 2 : fvlPct >= 40 ? 1 : 0;

  const posPts = fibPts + protPts + fvlPts;
  const finalScore = negPts - posPts;
  const grade =
    finalScore <= 0
      ? "a"
      : finalScore <= 2
        ? "b"
        : finalScore <= 10
          ? "c"
          : finalScore <= 18
            ? "d"
            : "e";
  return { grade, estimated: true };
}

function renderNutriscoreBadge(grade, compact = false, opts = {}) {
  const g = String(grade || "").trim().toLowerCase();
  if (!["a", "b", "c", "d", "e"].includes(g)) {
    return opts?.placeholder ? `<span class="nutri-placeholder" aria-hidden="true"></span>` : "";
  }
  const est = Boolean(opts?.estimated);
  const label = est ? `~${g.toUpperCase()}` : g.toUpperCase();
  const titleAttr = est ? t("nutriEstTitle") : `Nutri-Score ${g.toUpperCase()}`;
  return `<span class="nutri-badge${compact ? " nutri-sm" : ""}${est ? " is-estimated" : ""} nutri-${g}" title="${escapeHtml(titleAttr)}">${label}</span>`;
}

function formatAmountShort(mode, val) {
  const m = mode || "pkt";
  const v = val !== undefined && val !== "" ? val : (m === "g" ? "100" : "1");
  if (m === "pkt") return `${v} ${t("unitPkgShort")}`;
  if (m === "st") return `${v} ${t("unitPieceShort")}`;
  return `${v} ${t("unitGramShort")}`;
}

async function renderLogScannedStrip() {
  const block = document.getElementById("logScannedStripBlock");
  const titleEl = document.getElementById("logScannedStripTitle");
  const strip = document.getElementById("logScannedStrip");
  if (!block || !strip || !titleEl) return;

  const { items, isMealSpecific } = getRecentBarcodesForMealType(state.mealType, getActiveLang(), 8);
  if (items.length === 0) {
    block.classList.add("hidden");
    strip.innerHTML = "";
    return;
  }

  titleEl.textContent = isMealSpecific
    ? t("quickPickForMeal", { meal: displayMealType(state.mealType) })
    : t("recentScannedHeading");

  strip.innerHTML = items
    .map((p) => {
      const thumbHtml = p.imageUrl
        ? `<img class="scanned-quick-thumb" src="${escapeHtml(p.imageUrl)}" alt="" loading="lazy" onerror="this.style.display='none'">`
        : "";
      const nutriHtml = renderNutriscoreBadge(p.nutriscore, true);
      const amtLbl = formatAmountShort(p.lastAmountMode || "pkt", p.lastAmountValue || "1");
      return `
      <button type="button" class="scanned-quick-chip" data-quick-scan-ean="${escapeHtml(p.ean)}">
        ${thumbHtml}
        <span class="scanned-quick-name">${escapeHtml(p.name)}</span>
        ${nutriHtml}
        <span class="scanned-quick-amt">${escapeHtml(amtLbl)}</span>
      </button>`;
    })
    .join("");
  block.classList.remove("hidden");
}

function renderLogTab() {
  const settings = getSettings();
  document.getElementById("missingKeyBanner").classList.toggle("hidden", Boolean(settings.apiKey));
  const isOtherDay = state.selectedDate !== toDateKey(new Date());
  const otherDayBanner = document.getElementById("logOtherDayBanner");
  if (otherDayBanner) {
    otherDayBanner.classList.toggle("hidden", !isOtherDay);
    if (isOtherDay) {
      const txtEl = document.getElementById("logOtherDayText");
      if (txtEl) txtEl.textContent = t("loggingOtherDayWarn", { date: formatDateLabel(state.selectedDate) });
    }
  }

  document.querySelectorAll(".type-pill").forEach((b) => {
    b.classList.toggle("active", b.dataset.type === state.mealType);
  });

  const isEditing = Boolean(state.editingMealId);
  document.getElementById("logFormHeading").textContent = isEditing ? t("editTitle") : t("logTitle");
  document.getElementById("cancelEditBtn").classList.toggle("hidden", !isEditing);
  document.getElementById("manualEntryBtn").classList.toggle("hidden", isEditing);

  renderLogScannedStrip();
  renderLogRecipeStrip();
  renderBuckets();
  renderReviewCard();
}

function productToItem(prod, grams) {
  const g = Math.max(0, Number(grams) || prod.defaultGrams || 100);
  const ratio = g / 100;
  return {
    name: prod.name,
    grams: g,
    kcal: Math.round(prod.per100g.kcal * ratio),
    protein: round1(prod.per100g.protein * ratio),
    carbs: round1(prod.per100g.carbs * ratio),
    fat: round1(prod.per100g.fat * ratio),
    fiber: round1(prod.per100g.fiber * ratio),
    basis: "streckkod",
    nutriscore: prod.nutriscore || "",
    imageUrl: prod.imageUrl || "",
  };
}

function resolveScannedGrams(sp) {
  const mode = sp?.amountMode || "pkt";
  const val = Number(sp?.amountValue ?? sp?.userGrams) || 0;
  if (mode === "pkt") {
    const pkgG = sp?.packageGrams || sp?.defaultGrams || 0;
    return val > 0 && pkgG > 0 ? Math.round(val * pkgG) : null;
  }
  if (mode === "st") {
    return val > 0 && sp?.pieceGrams > 0 ? Math.round(val * sp.pieceGrams) : null;
  }
  return val > 0 ? val : null;
}

function formatScannedHint(sp) {
  const mode = sp?.amountMode || "pkt";
  const resolved = resolveScannedGrams(sp);
  const baseHtml = `<span>${Math.round(sp.per100g.kcal)} kcal/100 g</span> ${macroBadge("protein", `${round1(sp.per100g.protein)} g`)}`;
  if (resolved) return `${baseHtml} <span>· = ${resolved} g</span>`;
  if (mode === "pkt") return `${baseHtml} <span>· ${escapeHtml(t("hintWholePkg"))}</span>`;
  if (mode === "st") return `${baseHtml} <span>· ${escapeHtml(t("hintAiPiece"))}</span>`;
  return `${baseHtml} <span>· ${escapeHtml(t("hintFromScale"))}</span>`;
}

function updateLogActionsVisibility() {
  const wrap = document.getElementById("analyzeActionsWrap");
  const analyzeBtn = document.getElementById("analyzeBtn");
  const label = document.getElementById("analyzeBtnLabel");
  const replaceBtn = document.getElementById("analyzeReplaceBtn");
  const replaceLabel = document.getElementById("analyzeReplaceLabel");
  const instrInp = document.getElementById("aiInstructionInput");
  const quickBtn = document.getElementById("aiQuickTextBtn");
  const modeHint = document.getElementById("aiInstrModeHint");
  const nonEmpty = (state.buckets || []).filter((b) => isBucketNonEmpty(b));
  const hasBuckets = nonEmpty.length > 0;
  const canReplaceExisting =
    hasBuckets && Boolean(state.editingMealId) && Array.isArray(state.reviewItems) && state.reviewItems.length > 0;

  if (instrInp) {
    instrInp.placeholder = hasBuckets ? t("aiPhotoNotePlaceholder") : t("aiTextFoodPlaceholder");
  }
  if (quickBtn) quickBtn.classList.toggle("hidden", hasBuckets);
  if (modeHint) modeHint.classList.toggle("hidden", !hasBuckets);

  if (!hasBuckets) {
    wrap.classList.add("hidden");
    analyzeBtn.className = "btn btn-primary btn-full";
    if (replaceBtn) replaceBtn.classList.add("hidden");
    return;
  }

  wrap.classList.remove("hidden");
  analyzeBtn.className = "btn btn-primary btn-full";
  if (replaceBtn) {
    replaceBtn.classList.toggle("hidden", !canReplaceExisting);
    if (canReplaceExisting) {
      replaceBtn.className = "btn btn-ghost btn-sm btn-full replace-subtle-btn";
      if (!state.isAnalyzing && replaceLabel) {
        replaceLabel.textContent =
          nonEmpty.length > 1
            ? t("analyzeReplaceRoundsBtn", { n: nonEmpty.length })
            : t("analyzeReplaceMealBtn");
      }
    }
  }

  if (!state.isAnalyzing) {
    label.textContent =
      nonEmpty.length > 1
        ? t("analyzeAddRoundsBtn", { n: nonEmpty.length })
        : t("analyzeAddToMealBtn");
  }
}

function syncLogBuilderCompactState() {
  const builder = document.getElementById("logBuilder");
  const compactBar = document.getElementById("logCompactAddBar");
  const hasMeal = Boolean(state.reviewItems && state.reviewItems.length > 0);
  const compact = hasMeal && !hasAnyBucketContent();
  if (builder) builder.classList.toggle("is-compact", compact);
  if (compactBar) compactBar.classList.toggle("hidden", !compact);
}

function renderBuckets() {
  const aiSec = document.getElementById("aiBucketsSection");
  if (aiSec) aiSec.classList.toggle("hidden", !hasAnyBucketContent());
  syncLogBuilderCompactState();

  const container = document.getElementById("logBucketsList");
  const multi = state.buckets.length > 1;
  const loc = getLocale();

  container.innerHTML = state.buckets
    .map((b, idx) => {
      b.label = t("roundLabel", { n: idx + 1 });
      const counts = [];
      if (b.images.length) counts.push(t("photoCount", { n: b.images.length }));
      if (b.scannedProducts.length) counts.push(t("codeCount", { n: b.scannedProducts.length }));
      if (b.weighedItems.length) counts.push(t("itemCount", { n: b.weighedItems.length }));

      const queueHtml = b.images.length
        ? `<div class="photo-queue">${b.images
            .map((img, i) => {
              const tStr = img.capturedAt
                ? new Date(img.capturedAt).toLocaleTimeString(loc, { hour: "2-digit", minute: "2-digit" })
                : "";
              return `
                <div class="queue-item">
                  <img src="${img.thumbUrl || img.dataUrl}" alt="Bild ${i + 1}">
                  <span class="queue-num">${i + 1}</span>
                  ${tStr ? `<span class="queue-time">${tStr}</span>` : ""}
                  <button type="button" class="queue-del" data-bucket-id="${b.id}" data-remove-img="${i}" aria-label="×">×</button>
                </div>`;
            })
            .join("")}</div>`
        : "";

      const scannedHtml = b.scannedProducts.length
        ? `<div class="scanned-list">${b.scannedProducts
            .map((p, i) => {
              const mode = p.amountMode || "pkt";
              const valStr = p.amountValue !== undefined ? p.amountValue : (p.userGrams || "1");
              const imgHtml = p.imageUrl
                ? `<img class="scanned-thumb" src="${escapeHtml(p.imageUrl)}" alt="" loading="lazy" onerror="this.style.display='none'">`
                : "";
              const rowHtml = `
              <div class="scanned-item scanned-item-stack">
                <div class="scanned-top-row">
                  <div class="scanned-main-row">
                    ${imgHtml}
                    <div class="scanned-name">${escapeHtml(p.name)}</div>
                    ${renderNutriscoreBadge(p.nutriscore, true)}
                  </div>
                  <button type="button" class="text-btn" style="color:var(--rose)" data-bucket-id="${b.id}" data-remove-scan="${i}" aria-label="×">×</button>
                </div>
                <div class="scanned-bottom-row">
                  <div class="scanned-sub macro-inline-row" data-scan-hint="${b.id}:${i}">${formatScannedHint(p)}</div>
                  <div class="unit-controls">
                    <input type="number" inputmode="decimal" step="any" class="unit-num-input" data-bucket-id="${b.id}" data-scan-val="${i}" value="${escapeHtml(valStr)}" placeholder="${mode === "g" ? t("scaleGPlaceholder") : t("qtyPlaceholder")}">
                    <select class="unit-select" data-bucket-id="${b.id}" data-scan-unit="${i}">
                      <option value="pkt"${mode === "pkt" ? " selected" : ""}>${t("unitPkgShort")}</option>
                      <option value="st"${mode === "st" ? " selected" : ""}>${t("unitPieceShort")}</option>
                      <option value="g"${mode === "g" ? " selected" : ""}>${t("unitGramShort")}</option>
                    </select>
                  </div>
                </div>
              </div>`;
              return wrapSwipe(rowHtml, `data-swipe-type="scan" data-swipe-bucket="${b.id}" data-swipe-idx="${i}"`, true);
            })
            .join("")}</div>`
        : "";

      const weighedHtml = b.weighedItems.length
        ? `<div class="weighed-list">${b.weighedItems
            .map((w, i) => {
              const unit = w.unit || "g";
              const amt = w.amount ?? w.grams ?? "";
              const rowHtml = `
              <div class="weighed-row">
                <span class="weighed-name">${escapeHtml(w.name)}</span>
                <input type="number" inputmode="decimal" step="any" class="unit-num-input" data-bucket-id="${b.id}" data-weighed-val="${i}" value="${amt ? escapeHtml(amt) : ""}" placeholder="0">
                <select class="unit-select" data-bucket-id="${b.id}" data-weighed-unit="${i}">
                  <option value="pkt"${unit === "pkt" ? " selected" : ""}>${t("unitPkgShort")}</option>
                  <option value="st"${unit === "st" ? " selected" : ""}>${t("unitPieceShort")}</option>
                  <option value="g"${unit === "g" ? " selected" : ""}>${t("unitGramShort")}</option>
                </select>
                <button type="button" class="text-btn" style="color:var(--rose)" data-bucket-id="${b.id}" data-remove-weighed="${i}" aria-label="×">×</button>
              </div>`;
              return wrapSwipe(rowHtml, `data-swipe-type="weighed" data-swipe-bucket="${b.id}" data-swipe-idx="${i}"`, true);
            })
            .join("")}</div>`
        : "";

      const clearOrDelBtn = multi
        ? `<button type="button" class="text-btn" style="color:var(--rose)" data-bucket-action="remove-bucket" data-bucket-id="${b.id}">${escapeHtml(t("deleteBtn"))}</button>`
        : isBucketNonEmpty(b)
          ? `<button type="button" class="text-btn" style="color:var(--muted)" data-bucket-action="clear-bucket" data-bucket-id="${b.id}">${escapeHtml(t("clearBtn"))}</button>`
          : "";

      const draftUnit = b.draftUnit || "pkt";

      return `
      <div class="bucket-card" data-bucket-id="${b.id}">
        <div class="bucket-head">
          <div class="bucket-title-group">
            <span class="bucket-title">${escapeHtml(b.label)}</span>
            ${counts.length ? `<span class="bucket-count-pill">${counts.join(" · ")}</span>` : ""}
          </div>
          ${clearOrDelBtn}
        </div>

        <label class="tare-row ${b.plateTared ? "" : "is-untared"}">
          <span class="tare-left">
            <input type="checkbox" data-bucket-tare="${b.id}" ${b.plateTared ? "checked" : ""}>
            <span>${escapeHtml(t("taredLabel"))}</span>
          </span>
          <span class="tare-hint">${escapeHtml(b.plateTared ? t("taredHint") : t("untaredHint"))}</span>
        </label>

        <label class="tare-row picadeli-toggle-row ${b.picadeliMode ? "is-picadeli" : ""}">
          <span class="tare-left">
            <input type="checkbox" data-bucket-picadeli="${b.id}" ${b.picadeliMode ? "checked" : ""}>
            <span>${escapeHtml(t("picadeliToggleLabel"))}</span>
          </span>
          <span class="tare-hint">${escapeHtml(t("picadeliToggleHint"))}</span>
        </label>

        <div class="photo-actions bucket-photo-actions">
          <button type="button" class="photo-btn photo-btn-primary" data-bucket-action="camera" data-bucket-id="${b.id}">
            <svg class="svg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
            <span>${escapeHtml(t("takePhotoBtn"))}</span>
          </button>
          <button type="button" class="photo-btn photo-btn-laser" data-bucket-action="barcode" data-bucket-id="${b.id}">
            <svg class="svg-ico" viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5v14M7 5v14M11 5v14M16 5v14M21 5v14" stroke="currentColor"/><line x1="1" y1="12" x2="23" y2="12" stroke="#ff453a" stroke-width="2.4"/></svg>
            <span>${escapeHtml(t("scanCodeBtn"))}</span>
          </button>
          <button type="button" class="photo-btn photo-btn-secondary" data-bucket-action="gallery" data-bucket-id="${b.id}">
            <svg class="svg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
            <span>${escapeHtml(t("chooseImagesBtn"))}</span>
          </button>
        </div>

        ${queueHtml}
        ${scannedHtml}
        ${weighedHtml}

        <div class="weighed-add-box">
          <input type="text" class="input-field input-compact" data-draft-name="${b.id}" value="${escapeHtml(b.draftName)}" placeholder="${escapeHtml(t("weighedPlaceholder"))}">
          <div class="weighed-add-row">
            <input type="number" inputmode="decimal" step="any" class="input-field input-compact" data-draft-amount="${b.id}" value="${escapeHtml(b.draftAmount)}" placeholder="${draftUnit === "g" ? "g" : t("qtyPlaceholder")}">
            <select class="unit-select" data-draft-unit="${b.id}">
              <option value="pkt"${draftUnit === "pkt" ? " selected" : ""}>${t("unitPkgFull")}</option>
              <option value="st"${draftUnit === "st" ? " selected" : ""}>${t("unitPieceFull")}</option>
              <option value="g"${draftUnit === "g" ? " selected" : ""}>${t("unitGramFull")}</option>
            </select>
            <button type="button" class="btn btn-secondary btn-sm" data-bucket-action="add-weighed" data-bucket-id="${b.id}">${escapeHtml(t("addBtn"))}</button>
          </div>
        </div>
      </div>`;
    })
    .join("");

  updateLogActionsVisibility();
}

function attachBase(items) {
  return (items || []).map((it) => ({
    ...it,
    _base: {
      grams: Number(it.grams) || 0,
      kcal: Number(it.kcal) || 0,
      protein: Number(it.protein) || 0,
      carbs: Number(it.carbs) || 0,
      fat: Number(it.fat) || 0,
      fiber: Number(it.fiber) || 0,
    },
  }));
}

function computeTotalsFromItems(items) {
  return (items || []).reduce(
    (acc, it) => {
      acc.kcal += Number(it.kcal) || 0;
      acc.protein += Number(it.protein) || 0;
      acc.carbs += Number(it.carbs) || 0;
      acc.fat += Number(it.fat) || 0;
      acc.fiber += Number(it.fiber) || 0;
      return acc;
    },
    { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 }
  );
}

function updateReviewTotalsOnly() {
  if (!state.reviewItems) return;
  const totals = computeTotalsFromItems(state.reviewItems);
  const totalGrams = (state.reviewItems || []).reduce((s, it) => s + (Number(it.grams) || 0), 0);
  const gramsEl = document.getElementById("revTotalGrams");
  if (gramsEl) gramsEl.textContent = totalGrams > 0 ? `· ${Math.round(totalGrams)} g` : "";
  document.getElementById("revKcal").textContent = String(Math.round(totals.kcal));
  document.getElementById("revProtein").textContent = `${round1(totals.protein)} g`;
  document.getElementById("revCarbs").textContent = `${round1(totals.carbs)} g`;
  document.getElementById("revFat").textContent = `${round1(totals.fat)} g`;
  document.getElementById("revFiber").textContent = `${round1(totals.fiber)} g`;
}

function renderItemEditorRow(it, idx) {
  const thumbHtml = renderIngThumbHtml(it.imageUrl, "item-row", it.name);
  return `
    <div class="item-editor" data-item-idx="${idx}">
      <div class="item-compact-row">
        ${thumbHtml}
        <input type="text" class="item-name-input" data-field="name" data-idx="${idx}" value="${escapeHtml(it.name)}">
        <div class="item-grams-wrap">
          <input type="number" step="1" class="item-grams-input" data-field="grams" data-idx="${idx}" value="${round1(it.grams)}">
          <span>g</span>
        </div>
      </div>
      <div class="item-inline-meta">
        <span class="item-inline-summary macro-inline-row" data-summary-idx="${idx}"><span>${Math.round(it.kcal)} kcal</span> ${macroBadge("protein", `${round1(it.protein)} g`)}</span>
        ${renderNutriscoreBadge(it.nutriscore, true)}
        <div class="item-scale-chips">
          <button type="button" class="scale-chip-btn" data-scale-item="${idx}" data-scale-factor="1.1">+10%</button>
          <button type="button" class="scale-chip-btn" data-scale-item="${idx}" data-scale-factor="1.25">+25%</button>
          <button type="button" class="scale-chip-btn" data-scale-item="${idx}" data-scale-factor="2">×2</button>
        </div>
        <button type="button" class="text-btn" data-toggle-adv="${idx}">${escapeHtml(t("editMacrosBtn"))}</button>
      </div>
      <div class="item-adv-drawer">
        <div class="item-macros-grid">
          <div class="mini-macro-box"><label>${escapeHtml(t("kcalHeader"))}</label><input type="number" class="mini-macro-input" data-field="kcal" data-idx="${idx}" value="${Math.round(it.kcal)}"></div>
          <div class="mini-macro-box"><label class="macro-head-lbl" style="color:var(--macro-protein)"><svg class="macro-head-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 6.5L17.5 17.5"/><path d="M21 21l-1-1"/><path d="M3 3l1 1"/><path d="M18 22l4-4"/><path d="M2 6l4-4"/><path d="M3 10l7-7"/><path d="M14 21l7-7"/></svg>g</label><input type="number" step="0.1" class="mini-macro-input" data-field="protein" data-idx="${idx}" value="${round1(it.protein)}"></div>
          <div class="mini-macro-box"><label class="macro-head-lbl" style="color:var(--macro-carbs)"><svg class="macro-head-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 22L16 8"/><path d="M3.47 12.53L5 11l1.53 1.53a3.5 3.5 0 0 1 0 4.94L5 19l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z"/><path d="M7.47 8.53L9 7l1.53 1.53a3.5 3.5 0 0 1 0 4.94L9 15l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z"/><path d="M11.47 4.53L13 3l1.53 1.53a3.5 3.5 0 0 1 0 4.94L13 11l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z"/></svg>g</label><input type="number" step="0.1" class="mini-macro-input" data-field="carbs" data-idx="${idx}" value="${round1(it.carbs)}"></div>
          <div class="mini-macro-box"><label class="macro-head-lbl" style="color:var(--macro-fat)"><svg class="macro-head-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>g</label><input type="number" step="0.1" class="mini-macro-input" data-field="fat" data-idx="${idx}" value="${round1(it.fat)}"></div>
          <div class="mini-macro-box"><label class="macro-head-lbl" style="color:var(--macro-fiber)"><svg class="macro-head-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/></svg>g</label><input type="number" step="0.1" class="mini-macro-input" data-field="fiber" data-idx="${idx}" value="${round1(it.fiber)}"></div>
        </div>
        <div class="item-foot-row">
          <span>${escapeHtml(t("sourceLabel"))}: ${escapeHtml(it.basis || "uppskattning")}</span>
          <button type="button" class="text-btn" style="color:var(--rose)" data-del-item="${idx}">${escapeHtml(t("removeRowBtn"))}</button>
        </div>
      </div>
    </div>`;
}

function handleItemEditorInput(items, inp, onAfterChange) {
  const idx = Number(inp.dataset.idx);
  const field = inp.dataset.field;
  if (Number.isNaN(idx) || !field || !items?.[idx]) return;
  const item = items[idx];

  if (field === "name") {
    item.name = inp.value;
    onAfterChange({ nameOnly: true });
    return;
  }

  const numVal = Math.max(0, Number(inp.value) || 0);
  const card = inp.closest(".item-editor");
  if (field === "grams") {
    item.grams = numVal;
    const baseG = item._base?.grams || 0;
    if (baseG > 0) {
      const ratio = numVal / baseG;
      item.kcal = Math.round(item._base.kcal * ratio);
      item.protein = round1(item._base.protein * ratio);
      item.carbs = round1(item._base.carbs * ratio);
      item.fat = round1(item._base.fat * ratio);
      item.fiber = round1(item._base.fiber * ratio);

      card.querySelector('[data-field="kcal"]').value = item.kcal;
      card.querySelector('[data-field="protein"]').value = item.protein;
      card.querySelector('[data-field="carbs"]').value = item.carbs;
      card.querySelector('[data-field="fat"]').value = item.fat;
      card.querySelector('[data-field="fiber"]').value = item.fiber;
    }
  } else {
    item[field] = numVal;
    item._base = {
      grams: item.grams,
      kcal: item.kcal,
      protein: item.protein,
      carbs: item.carbs,
      fat: item.fat,
      fiber: item.fiber,
    };
  }

  const sumSpan = card.querySelector(`[data-summary-idx="${idx}"]`);
  if (sumSpan) sumSpan.innerHTML = `<span>${Math.round(item.kcal)} kcal</span> ${macroBadge("protein", `${round1(item.protein)} g`)}`;
  onAfterChange({ nameOnly: false });
}

function renderReviewCard() {
  const card = document.getElementById("reviewCard");
  if (!state.reviewItems) {
    card.classList.add("hidden");
    return;
  }
  card.classList.remove("hidden");

  const timeInp = document.getElementById("mealTimeInput");
  if (timeInp) {
    timeInp.value = state.mealTimeOverride || formatHHMM(state.editingMealCreatedAt || Date.now());
  }

  const confBadge = document.getElementById("confidenceBadge");
  confBadge.textContent = state.reviewConfidence ? `Säkerhet: ${state.reviewConfidence}` : "Granska";

  const scaleEl = document.getElementById("scaleSummaryText");
  if (state.reviewScaleSummary) {
    scaleEl.textContent = state.reviewScaleSummary;
    scaleEl.classList.remove("hidden");
  } else {
    scaleEl.classList.add("hidden");
  }

  document.getElementById("recalcBox").classList.toggle("hidden", !state.reviewItems || state.reviewItems.length === 0);
  document.getElementById("copyEditingMealBtn")?.classList.toggle("hidden", !state.editingMealId);

  const list = document.getElementById("reviewItemsList");
  list.innerHTML = state.reviewItems
    .map((it, idx) => wrapSwipe(renderItemEditorRow(it, idx), `data-swipe-type="review-item" data-swipe-idx="${idx}"`, true))
    .join("");

  updateReviewTotalsOnly();
  syncLogBuilderCompactState();
}

async function handleImageFiles(fileList, target = "bucket", bucketId = null) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;

  const bucket = target === "recipe" ? null : getBucketById(bucketId || state.activeBucketId);
  const queue = target === "recipe" ? state.recipeQueuedImages : bucket.images;
  const remainingSlots = MAX_BUCKET_PHOTOS - queue.length;
  if (remainingSlots <= 0) {
    showToast(t("maxPhotosToast"));
    return;
  }

  const chosen = files.slice(0, remainingSlots);
  const denseBatch = queue.length + chosen.length > 5;
  const maxDim = denseBatch ? 1024 : 1280;
  const quality = denseBatch ? 0.78 : 0.82;

  for (const file of chosen) {
    try {
      const [compressed, thumbUrl, capturedAt] = await Promise.all([
        compressImage(file, maxDim, quality),
        createThumbnail(file, 220, 0.65),
        extractPhotoTimestamp(file),
      ]);
      queue.push({ ...compressed, thumbUrl, capturedAt });
    } catch {
      showToast("Kunde inte läsa en av bilderna.");
    }
  }
  queue.sort((a, b) => (a.capturedAt || 0) - (b.capturedAt || 0));
  if (target !== "recipe") renderBuckets();
}

function flushBucketDrafts() {
  let flushed = false;
  for (const b of state.buckets) {
    const nm = (b.draftName || "").trim();
    if (nm) {
      const unit = b.draftUnit || "pkt";
      const amt = Math.max(0, Number(b.draftAmount) || (unit === "g" ? 0 : 1));
      b.weighedItems.push({ id: uid(), name: nm, amount: amt, unit });
      b.draftName = "";
      b.draftAmount = unit === "g" ? "" : "1";
      flushed = true;
    }
  }
  if (flushed) renderBuckets();
}

async function runAiAnalysis(isRecalc = false, { replaceExisting = false } = {}) {
  if (state.isAnalyzing) return;
  const settings = getSettings();
  const errBox = document.getElementById("analyzeErrorBox");
  errBox.classList.add("hidden");

  await flushPendingInlineDeletes();
  flushBucketDrafts();
  const nonEmptyBuckets = state.buckets.filter((b) => isBucketNonEmpty(b));
  const aiBuckets = isRecalc
    ? (nonEmptyBuckets.length > 0 ? nonEmptyBuckets : state.buckets)
    : nonEmptyBuckets;

  if (!isRecalc && aiBuckets.length === 0) {
    showToast(t("needMealInputToast"));
    return;
  }

  const recalcText = isRecalc ? (document.getElementById("recalcInput")?.value || "").trim() : "";
  if (isRecalc && !recalcText && nonEmptyBuckets.length === 0) {
    showToast(t("needRecalcNoteToast"));
    return;
  }

  if (!settings.apiKey) {
    switchTab("settings");
    showToast(t("addApiKeyToast"));
    return;
  }

  const analyzeBtn = document.getElementById("analyzeBtn");
  const analyzeLabel = document.getElementById("analyzeBtnLabel");
  const replaceBtn = document.getElementById("analyzeReplaceBtn");
  const replaceLabel = document.getElementById("analyzeReplaceLabel");
  const recalcBtn = document.getElementById("recalcBtn");
  const statusBar = document.getElementById("aiStatusBar");
  const statusText = document.getElementById("aiStatusText");
  const recalcSpin = document.getElementById("recalcSpinner");
  activeAiAbortController = new AbortController();
  state.isAnalyzing = true;
  analyzeBtn.disabled = true;
  if (replaceBtn) replaceBtn.disabled = true;
  recalcBtn.disabled = true;
  if (isRecalc) recalcSpin?.classList.remove("hidden");
  const waitText = isRecalc
    ? t("analyzingWait")
    : nonEmptyBuckets.length > 1
      ? t("analyzingBuckets", { n: nonEmptyBuckets.length })
      : t("analyzingSingle");
  if (replaceExisting && replaceLabel) {
    replaceBtn?.classList.add("btn-working");
    replaceLabel.textContent = waitText;
  } else {
    analyzeBtn.classList.add("btn-working");
    analyzeLabel.textContent = waitText;
  }
  if (statusBar && statusText) {
    statusText.textContent = waitText;
    statusBar.classList.remove("hidden");
  }

  try {
    const upfrontNote = document.getElementById("aiInstructionInput")?.value.trim() || "";
    const correctionNote = isRecalc
      ? document.getElementById("recalcInput").value
      : upfrontNote;
    const previousItems =
      (isRecalc || state.editingMealId) && state.reviewItems
        ? state.reviewItems.map(({ _base, ...rest }) => rest)
        : null;

    const mealTitleVal = document.getElementById("reviewMealTitle")?.value || "";
    const usePicadeli =
      aiBuckets.some((b) => b.picadeliMode) ||
      (previousItems || []).some((it) => Boolean(it.picadeliId) || String(it.imageUrl || "").includes("picadeli")) ||
      /(picadeli|salladsbar|salaattibaari)/i.test(`${correctionNote || ""} ${mealTitleVal}`);
    const picadeliCatalog = usePicadeli ? await loadPicadeliCatalog() : [];

    const result = await analyzeMealImages({
      apiKey: settings.apiKey,
      model: settings.model,
      buckets: aiBuckets,
      stagedRecipeNames: (isRecalc || replaceExisting || state.editingMealId) ? [] : (state.reviewItems || []).map((r) => r.name),
      picadeliCatalog,
      aiProfile: settings.aiProfile || "",
      lang: getActiveLang(),
      mealType: state.mealType,
      previousItems: isRecalc ? previousItems : null,
      correctionNote,
      signal: activeAiAbortController.signal,
    });

    const returnedItems = result.items || [];
    if (isRecalc) {
      if (!state.mealTitleManuallyEdited) {
        document.getElementById("reviewMealTitle").value =
          result.mealTitle || document.getElementById("reviewMealTitle").value || buildShortMealTitle(returnedItems);
        state.aiTitleGeneratedForCurrentItems = Boolean(result.mealTitle);
      }
      state.reviewScaleSummary = result.scaleSummary || state.reviewScaleSummary;
      state.reviewConfidence = result.confidence || "medel";
      state.reviewItems = attachBase(returnedItems);
      document.getElementById("recalcInput").value = "";
      renderReviewCard();
    } else if (replaceExisting) {
      const bucketThumbs = aiBuckets
        .flatMap((b) => [
          ...(b.images || []).map((img) => img.thumbUrl || img.dataUrl),
          ...(b.scannedProducts || []).map((p) => p.imageUrl),
        ])
        .filter(Boolean);
      if (bucketThumbs.length > 0) {
        state.mealThumbnails = bucketThumbs.slice(0, 2);
      }
      state.reviewItems = attachBase(returnedItems);
      state.reviewScaleSummary = result.scaleSummary || "";
      state.reviewConfidence = result.confidence || "medel";
      document.getElementById("reviewMealTitle").value =
        result.mealTitle || buildShortMealTitle(returnedItems) || document.getElementById("reviewMealTitle").value;
      state.mealTitleManuallyEdited = false;
      state.aiTitleGeneratedForCurrentItems = Boolean(result.mealTitle);
      renderReviewCard();

      const nb = createBucket(1);
      state.buckets = [nb];
      state.activeBucketId = nb.id;
      const instrEl = document.getElementById("aiInstructionInput");
      if (instrEl) instrEl.value = "";
      renderBuckets();
      showToast(t("aiReplacedItemsToast", { n: returnedItems.length }));
    } else {
      const bucketThumbs = aiBuckets
        .flatMap((b) => [
          ...(b.images || []).map((img) => img.thumbUrl || img.dataUrl),
          ...(b.scannedProducts || []).map((p) => p.imageUrl),
        ])
        .filter(Boolean);
      bucketThumbs.forEach((th) => {
        if (!state.mealThumbnails.includes(th) && state.mealThumbnails.length < 2) {
          state.mealThumbnails.push(th);
        }
      });

      addItemsToLiveMeal(returnedItems, {
        titleHint: result.mealTitle || "",
        scaleSummary: result.scaleSummary || "",
        confidence: result.confidence || "medel",
        skipAutoTitle: Boolean(result.mealTitle),
      });

      const nb = createBucket(1);
      state.buckets = [nb];
      state.activeBucketId = nb.id;
      const instrEl = document.getElementById("aiInstructionInput");
      if (instrEl) instrEl.value = "";
      renderBuckets();
      showToast(t("aiAddedItemsToast", { n: returnedItems.length }));
    }

    document.getElementById("reviewCard").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    if (err?.name === "AbortError") {
      showToast(t("aiCancelledToast"));
    } else {
      logAppError("ai", err, { context: isRecalc ? "recalc" : "analyzeMealImages" });
      errBox.textContent = err.message || "Okänt fel vid AI-analys.";
      errBox.classList.remove("hidden");
    }
  } finally {
    activeAiAbortController = null;
    state.isAnalyzing = false;
    analyzeBtn.disabled = false;
    if (replaceBtn) replaceBtn.disabled = false;
    recalcBtn.disabled = false;
    document.getElementById("recalcSpinner")?.classList.add("hidden");
    analyzeBtn.classList.remove("btn-working");
    replaceBtn?.classList.remove("btn-working");
    statusBar?.classList.add("hidden");
    updateLogActionsVisibility();
  }
}

function resetLogDraft() {
  clearTimeout(aiTitleDebounceTimer);
  const b = createBucket(1);
  state.buckets = [b];
  state.activeBucketId = b.id;
  state.mealThumbnails = [];
  state.editingMealId = null;
  state.editingMealCreatedAt = null;
  state.mealTimeOverride = null;
  state.reviewItems = null;
  state.reviewScaleSummary = "";
  state.reviewConfidence = "medel";
  state.mealTitleManuallyEdited = false;
  state.aiTitleGeneratedForCurrentItems = false;
  state.aiTitleSeq += 1;
  state.mealType = guessMealTypeByHour();
  document.getElementById("reviewMealTitle").value = "";
  document.getElementById("recalcInput").value = "";
  const instrEl = document.getElementById("aiInstructionInput");
  if (instrEl) instrEl.value = "";
  document.getElementById("saveAsFavCheck").checked = false;
  document.getElementById("saveAsFavBtn")?.classList.remove("is-active");
  document.getElementById("saveAsFavBtn")?.setAttribute("aria-pressed", "false");
  document.getElementById("analyzeErrorBox").classList.add("hidden");
  syncLogBuilderCompactState();
}

// ---------- Week View & Charts ----------
function formatDDMM(dateKey) {
  if (!dateKey || dateKey.length < 10) return String(dateKey || "");
  return `${dateKey.slice(8, 10)}.${dateKey.slice(5, 7)}`;
}

function buildMiniTimelineSvg(dayMeals) {
  const startH = 6;
  const endH = 23;
  const spanH = endH - startH;
  const w = 280;
  const padL = 4;
  const padR = 4;
  const padT = 5;
  const baseY = 26;
  const plotH = baseY - padT;
  const plotW = w - padL - padR;
  const toX = (h) => padL + ((Math.min(endH, Math.max(startH, h)) - startH) / spanH) * plotW;

  const waves = (dayMeals || []).map((m) => {
    const kcal = Number(m.totals?.kcal) || 0;
    const prot = Number(m.totals?.protein) || 0;
    const fib = Number(m.totals?.fiber) || 0;
    const dur = Math.min(5.5, Math.max(1.8, 1.9 + kcal / 450 + (prot / 45) * 0.55 + (fib / 14) * 0.45));
    const amp = Math.min(0.95, Math.max(0.28, kcal / 650 + prot / 90));
    return { h: parseMealHourFloat(m), dur, amp };
  });

  const pts = buildEnergyCurvePoints(startH, endH, waves, 36, toX, baseY, plotH);
  const lineD = pts.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const areaD = `${lineD} L${pts[pts.length - 1].x.toFixed(1)},${baseY} L${pts[0].x.toFixed(1)},${baseY} Z`;

  let dots = "";
  waves.forEach((mw) => {
    const hClamped = Math.min(endH, Math.max(startH, mw.h));
    const cx = toX(hClamped);
    const cy = baseY - computeEnergyCurveAt(hClamped, waves) * plotH;
    dots += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.2" fill="var(--surface-2)" stroke="var(--macro-protein)" stroke-width="1.5"/>`;
  });

  return `<svg viewBox="0 0 ${w} 30" class="wdc-mini-svg" aria-hidden="true">
    <line x1="${padL}" y1="${baseY}" x2="${w - padR}" y2="${baseY}" stroke="var(--border)" stroke-width="0.8"/>
    <path d="${areaD}" fill="var(--macro-protein)" opacity="0.16"/>
    <path d="${lineD}" fill="none" stroke="var(--macro-protein)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
    ${dots}
  </svg>`;
}

async function renderWeekTab() {
  const settings = getSettings();
  updateDriveStatusLabels(settings);
  const endKey = state.selectedDate;
  const dateKeys = [];
  for (let i = 6; i >= 0; i--) {
    dateKeys.push(addDays(endKey, -i));
  }
  document.getElementById("weekRangeLabel").textContent =
    `${formatDDMM(dateKeys[0])} → ${formatDDMM(dateKeys[6])}`;

  const [meals, dayModes] = await Promise.all([
    getMealsInRange(dateKeys[0], dateKeys[6]),
    getAllDayModes(),
  ]);

  const byDate = Object.fromEntries(dateKeys.map((dk) => [dk, []]));
  for (const m of meals) {
    if (byDate[m.dateKey]) byDate[m.dateKey].push(m);
  }

  const daily = dateKeys.map((dk) => {
    const list = byDate[dk];
    const mode = dayModes[dk] || "rest";
    const tgt = getEffectiveDayTargets(dk, mode, settings);
    const sum = list.reduce(
      (a, m) => {
        a.kcal += m.totals?.kcal || 0;
        a.protein += m.totals?.protein || 0;
        a.fiber += m.totals?.fiber || 0;
        return a;
      },
      { kcal: 0, protein: 0, fiber: 0 }
    );
    return { dk, mode, tgt, count: list.length, meals: list, ...sum };
  });

  const logged = daily.filter((d) => d.count > 0);
  const div = Math.max(1, logged.length);
  const avgKcal = logged.length ? Math.round(logged.reduce((s, d) => s + d.kcal, 0) / div) : 0;
  const avgProt = logged.length ? round1(logged.reduce((s, d) => s + d.protein, 0) / div) : 0;
  const avgFib = logged.length ? round1(logged.reduce((s, d) => s + d.fiber, 0) / div) : 0;

  document.getElementById("weekAvgKcal").textContent = `${avgKcal}`;
  document.getElementById("weekAvgProtein").textContent = `${avgProt} g`;
  document.getElementById("weekAvgFiber").textContent = `${avgFib} g`;
  document.getElementById("weekLoggedDays").textContent = `${logged.length} / 7`;

  drawWeekBarChart("weekKcalChart", daily, (d) => d.kcal, settings.restTargets.kcal, "var(--sky)", 142, "kcal");
  drawWeekBarChart("weekProteinChart", daily, (d) => d.protein, settings.restTargets.protein, "var(--emerald)", 124, "g");

  const weekCoachEl = document.getElementById("weekCoachCard");
  if (weekCoachEl) {
    if (logged.length === 0) {
      weekCoachEl.classList.add("hidden");
    } else {
      const protHitDays = logged.filter((d) => d.protein >= (d.tgt?.protein || 140) * 0.9).length;
      const kcalBalancedDays = logged.filter((d) => {
        const tgtK = d.tgt?.kcal || 2275;
        return d.kcal >= tgtK * 0.8 && d.kcal <= tgtK * 1.1;
      }).length;
      const avgTgtKcal = Math.round(logged.reduce((s, d) => s + (d.tgt?.kcal || 2275), 0) / div);
      const kcalDiff = avgKcal - avgTgtKcal;

      document.getElementById("weekCoachTitle").textContent = t("weekCoachTitle", { days: kcalBalancedDays });
      document.getElementById("weekCoachSummary").innerHTML = formatCoachTextWithProteinBadge(
        t("weekCoachSummary", {
          kcal: avgKcal,
          prot: `${avgProt} g`,
          protDays: protHitDays,
          logged: logged.length,
        })
      );

      const tipTitleEl = document.getElementById("weekCoachTipTitle");
      const tipDetailEl = document.getElementById("weekCoachTipDetail");
      const tipRowEl = document.getElementById("weekCoachTipRow");
      if (protHitDays < Math.ceil(logged.length * 0.7)) {
        tipTitleEl.textContent = t("weekCoachTipProtLow");
        tipDetailEl.innerHTML = formatCoachTextWithProteinBadge(t("weekCoachTipProtLowDetail"));
      } else if (kcalDiff > 160) {
        tipTitleEl.textContent = t("weekCoachTipKcalOver");
        tipDetailEl.textContent = t("weekCoachTipKcalOverDetail", { diff: kcalDiff });
      } else if (protHitDays === logged.length) {
        tipTitleEl.textContent = t("weekCoachTipProtGood");
        tipDetailEl.textContent = t("weekCoachTipProtGoodDetail");
      } else {
        tipTitleEl.textContent = t("weekCoachTipSteady");
        tipDetailEl.textContent = t("weekCoachTipSteadyDetail");
      }
      tipRowEl.classList.remove("hidden");
      weekCoachEl.classList.remove("hidden");
    }
  }

  const tableEl = document.getElementById("weekDaysTable");
  const loc = getLocale();
  tableEl.innerHTML = daily
    .slice()
    .reverse()
    .map((d) => {
      const [y, mo, da] = d.dk.split("-").map(Number);
      const dt = new Date(y, mo - 1, da);
      const weekday = dt.toLocaleDateString(loc, { weekday: "short" });
      const dateStr = `${weekday} ${formatDDMM(d.dk)}`;
      const modeLbl = d.mode === "training" ? t("modeTraining") : t("modeRest");
      return `
      <div class="week-day-card${d.count === 0 ? " is-empty" : ""}">
        <div class="wdc-top">
          <div class="wdc-left">
            <span class="wdr-date">${escapeHtml(dateStr)}</span>
            <span class="wdr-mode${d.mode === "training" ? " is-train" : ""}">${escapeHtml(modeLbl)}</span>
          </div>
          <div class="wdc-right">
            <span class="wdr-kcal">${Math.round(d.kcal)} <small>kcal</small></span>
            <span class="wdr-prot">${macroBadge("protein", `${round1(d.protein)} g`)}</span>
          </div>
        </div>
        ${d.count > 0 ? `
        <div class="wdc-timeline-wrap">
          ${buildMiniTimelineSvg(d.meals)}
          <span class="wdc-meals-tag">${d.count} ${escapeHtml(t("weekMealsUnit"))}</span>
        </div>` : ""}
      </div>`;
    })
    .join("");
}

function drawWeekBarChart(svgId, daily, valueFn, targetVal, color, height, unit = "") {
  const svg = document.getElementById(svgId);
  const w = 360;
  const padL = 16;
  const padR = 16;
  const padT = 18;
  const padB = 24;
  const plotH = height - padT - padB;
  const maxVal = Math.max(targetVal * 1.18, ...daily.map(valueFn), 10);
  const slotW = (w - padL - padR) / 7;
  const barW = Math.min(26, slotW * 0.54);

  const tgtY = padT + plotH * (1 - targetVal / maxVal);
  let out = `<line class="chart-target-line" x1="${padL}" y1="${tgtY.toFixed(1)}" x2="${w - padR}" y2="${tgtY.toFixed(1)}"/>`;

  daily.forEach((d, i) => {
    const v = valueFn(d);
    const bh = (v / maxVal) * plotH;
    const x = padL + i * slotW + (slotW - barW) / 2;
    const y = padT + plotH - bh;
    const dayLbl = formatDDMM(d.dk);
    if (bh > 0.5) {
      out += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW}" height="${bh.toFixed(1)}" rx="6" fill="${color}" opacity="0.9"/>`;
      out += `<text class="chart-val-lbl" x="${(x + barW / 2).toFixed(1)}" y="${Math.max(11, y - 4).toFixed(1)}" text-anchor="middle">${Math.round(v)}</text>`;
    }
    out += `<text class="chart-day-lbl" x="${(x + barW / 2).toFixed(1)}" y="${height - 7}" text-anchor="middle">${dayLbl}</text>`;
  });

  if (targetVal > 0) {
    const tgtText = t("chartTargetLbl", { v: `${Math.round(targetVal)}${unit ? ` ${unit}` : ""}` });
    const lblW = Math.max(48, tgtText.length * 6.1 + 10);
    const lblX = w - padR - lblW;
    const lblY = Math.max(11, tgtY - 4);
    out += `<rect class="chart-target-bg" x="${lblX.toFixed(1)}" y="${(lblY - 9.5).toFixed(1)}" width="${lblW.toFixed(1)}" height="12" rx="4"/>`;
    out += `<text class="chart-target-lbl" x="${(w - padR - 4).toFixed(1)}" y="${lblY.toFixed(1)}" text-anchor="end">${escapeHtml(tgtText)}</text>`;
  }

  svg.innerHTML = out;
}

async function shareOrDownloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const file = new File([blob], filename, { type: mimeType });

  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ title: filename, files: [file] });
      return;
    } catch (err) {
      if (err && err.name === "AbortError") return;
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  showToast(`Laddade ner ${filename}`);
}

function buildCsv(meals, dayModes) {
  const sep = ";";
  const header = [
    "Datum", "Tid", "Dagsläge", "Måltidstyp", "Måltid",
    "Kcal", "Protein_g", "Kolhydrater_g", "Fett_g", "Fiber_g", "Ingredienser",
  ].join(sep);

  const rows = meals.map((m) => {
    const mode = (dayModes[m.dateKey] || "rest") === "training" ? "Träningsdag" : "Vilodag";
    const itemsDesc = (m.items || []).map((it) => `${it.name} ${round1(it.grams)}g`).join(" | ");
    const clean = (s) => `"${String(s || "").replace(/"/g, '""')}"`;
    return [
      m.dateKey,
      m.timeStr || "",
      mode,
      clean(m.mealType),
      clean(m.title),
      Math.round(m.totals?.kcal || 0),
      round1(m.totals?.protein || 0),
      round1(m.totals?.carbs || 0),
      round1(m.totals?.fat || 0),
      round1(m.totals?.fiber || 0),
      clean(itemsDesc),
    ].join(sep);
  });

  return "\uFEFF" + [header, ...rows].join("\n");
}

function renderAccentSwatches(containerId, presets, activeHex, customInputId, settingKey) {
  const el = document.getElementById(containerId);
  const custom = document.getElementById(customInputId);
  if (custom) custom.value = activeHex;
  if (!el) return;
  const lower = String(activeHex || "").toLowerCase();
  el.innerHTML = presets
    .map(
      (hex) =>
        `<button type="button" class="accent-swatch${hex.toLowerCase() === lower ? " active" : ""}" data-accent-key="${settingKey}" data-accent-hex="${hex}" style="background:${hex}" aria-label="${hex}"></button>`
    )
    .join("");
}

function syncTargetKcal(prefix) {
  const kcalEl = document.getElementById(`${prefix}Kcal`);
  if (!kcalEl) return;
  const kcal = computeKcalFromMacros({
    protein: document.getElementById(`${prefix}Protein`)?.value,
    carbs: document.getElementById(`${prefix}Carbs`)?.value,
    fat: document.getElementById(`${prefix}Fat`)?.value,
    fiber: document.getElementById(`${prefix}Fiber`)?.value,
  });
  kcalEl.value = kcal;
  return kcal;
}

// ---------- Settings View ----------
async function renderSettingsTab() {
  const s = getSettings();
  const lang = s.language || "sv";
  document.getElementById("langSvBtn").classList.toggle("active", lang === "sv");
  document.getElementById("langFiBtn").classList.toggle("active", lang === "fi");

  const theme = s.theme || "auto";
  applyTheme(theme, s);
  document.getElementById("themeAutoBtn").classList.toggle("active", theme === "auto");
  document.getElementById("themeLightBtn").classList.toggle("active", theme === "light");
  document.getElementById("themeDarkBtn").classList.toggle("active", theme === "dark");

  renderAccentSwatches("accentLightSwatches", ACCENT_PRESETS_LIGHT, s.accentLight, "accentLightCustom", "accentLight");
  renderAccentSwatches("accentDarkSwatches", ACCENT_PRESETS_DARK, s.accentDark, "accentDarkCustom", "accentDark");

  document.getElementById("apiKeyInput").value = s.apiKey || "";
  document.getElementById("userNameInput").value = s.userName || "";
  const aiProfEl = document.getElementById("aiProfileInput");
  if (aiProfEl) aiProfEl.value = s.aiProfile || "";
  document.getElementById("modelSelect").value = s.model || "gemini-3.5-flash-lite";
  document.getElementById("googleClientIdInput").value = s.googleClientId || "";
  const dbgCheck = document.getElementById("debugSyncPhotosCheck");
  if (dbgCheck) dbgCheck.checked = Boolean(s.debugSyncPhotos);

  // Update Accordion statuses
  document.getElementById("accAiStatus").textContent = s.apiKey ? t("accConnected") : t("accMissingKey");
  if (!s.apiKey) document.getElementById("accAi").open = true;

  document.getElementById("accDriveStatus").textContent = s.googleClientId
    ? (s.lastDriveSync ? t("driveSynced") : t("driveReady"))
    : t("driveNotLinked");

  const todayHealth = getDayHealth(toDateKey(new Date()));
  const healthStatusEl = document.getElementById("accHealthStatus");
  if (healthStatusEl) {
    healthStatusEl.textContent = todayHealth?.totalBurn > 0
      ? `${Math.round(todayHealth.totalBurn)} kcal`
      : t("healthAccNotSet");
  }
  const useHealthEl = document.getElementById("useHealthTargetCheck");
  if (useHealthEl) useHealthEl.checked = s.useHealthTarget !== false;
  const deltaHealthEl = document.getElementById("healthDeltaInput");
  if (deltaHealthEl) deltaHealthEl.value = Number.isFinite(Number(s.healthDeltaKcal)) ? s.healthDeltaKcal : -300;
  const webhookEl = document.getElementById("healthWebhookUrlInput");
  if (webhookEl) webhookEl.value = s.healthWebhookUrl || "";

  updateDriveStatusLabels(s);

  document.getElementById("restProtein").value = s.restTargets.protein;
  document.getElementById("restCarbs").value = s.restTargets.carbs;
  document.getElementById("restFat").value = s.restTargets.fat;
  document.getElementById("restFiber").value = s.restTargets.fiber;
  const restAutoKcal = syncTargetKcal("rest");

  document.getElementById("trainProtein").value = s.trainingTargets.protein;
  document.getElementById("trainCarbs").value = s.trainingTargets.carbs;
  document.getElementById("trainFat").value = s.trainingTargets.fat;
  document.getElementById("trainFiber").value = s.trainingTargets.fiber;
  const trainAutoKcal = syncTargetKcal("train");

  document.getElementById("accTargetsStatus").textContent = `${restAutoKcal} / ${trainAutoKcal} kcal`;

  const favs = await getFavorites();
  document.getElementById("accFavsStatus").textContent = `${favs.length}`;
  const favEl = document.getElementById("manageFavoritesList");
  if (favs.length === 0) {
    favEl.innerHTML = `<p class="helper-text">${escapeHtml(t("noFavsSaved"))}</p>`;
  } else {
    favEl.innerHTML = favs
      .map(
        (f) => `
      <div class="fav-manage-row">
        <div>
          <strong>${escapeHtml(f.title)}</strong>
          <div class="muted-hint macro-inline-row"><span>${Math.round(f.totals.kcal)} kcal</span> ${macroBadge("protein", `${round1(f.totals.protein)} g`)}</div>
        </div>
        <button type="button" class="text-btn" style="color:var(--rose)" data-del-fav="${escapeHtml(f.id)}">${escapeHtml(t("deleteBtn"))}</button>
      </div>`
      )
      .join("");
  }

  renderFeedbackList();
  renderErrorLogList();
}

function renderFeedbackRowHtml(item, archived = false) {
  const loc = getLocale();
  const kind = item.kind === "bug" ? "bug" : "idea";
  const badgeLbl = kind === "bug" ? t("feedbackKindBug") : t("feedbackKindIdea");
  const rawTs = item.archivedAt || item.createdAt || item.updatedAt;
  const dtStr = rawTs
    ? new Date(rawTs).toLocaleDateString(loc, { month: "short", day: "numeric" })
    : "";
  const statusBadge = archived
    ? `<span class="feedback-done-badge">✓ ${escapeHtml(item.doneVersion ? `v${item.doneVersion}` : t("doneTag"))}</span>`
    : `<span class="feedback-kind-tag feedback-kind-${kind}">${escapeHtml(badgeLbl)}</span>`;
  const actionsHtml = archived
    ? `<button type="button" class="text-btn" style="color:var(--rose)" data-del-feedback="${escapeHtml(item.id)}" aria-label="×">×</button>`
    : `<div class="feedback-row-actions">
        <button type="button" class="text-btn" data-edit-feedback="${escapeHtml(item.id)}">${escapeHtml(t("editFeedbackBtn"))}</button>
        <button type="button" class="text-btn" style="color:var(--rose)" data-del-feedback="${escapeHtml(item.id)}" aria-label="×">×</button>
      </div>`;
  return `
  <div class="feedback-row${archived ? " is-archived" : ""}">
    <div class="feedback-meta">
      ${statusBadge}
      <span class="feedback-text">${escapeHtml(item.text)}</span>
      ${dtStr ? `<span class="feedback-date">${escapeHtml(dtStr)}</span>` : ""}
    </div>
    ${actionsHtml}
  </div>`;
}

function renderFeedbackList() {
  const listEl = document.getElementById("feedbackList");
  if (!listEl) return;
  const items = getFeedbackItems();
  const isArch = (it) => it.status === "done" || it.status === "archived";
  const openItems = items.filter((it) => !isArch(it));
  const archivedItems = items.filter(isArch);

  if (openItems.length === 0 && archivedItems.length === 0) {
    listEl.innerHTML = `<p class="helper-text">${escapeHtml(t("feedbackEmpty"))}</p>`;
    return;
  }

  const visibleOpen = state.showAllOpenFeedback ? openItems : openItems.slice(0, 3);
  let html = visibleOpen.map((it) => renderFeedbackRowHtml(it, false)).join("");
  if (openItems.length > 3) {
    const moreLbl = state.showAllOpenFeedback
      ? t("showLessIdeasBtn")
      : t("showMoreIdeasBtn", { n: openItems.length - 3 });
    html += `<button type="button" class="btn btn-ghost btn-sm btn-full feedback-more-btn" data-toggle-feedback-more="open">${escapeHtml(moreLbl)}</button>`;
  }

  if (archivedItems.length > 0) {
    const visibleArch = state.showAllArchivedFeedback ? archivedItems : archivedItems.slice(0, 3);
    const archMoreBtn =
      archivedItems.length > 3
        ? `<button type="button" class="btn btn-ghost btn-sm btn-full feedback-more-btn" data-toggle-feedback-more="archived">${escapeHtml(
            state.showAllArchivedFeedback
              ? t("showLessIdeasBtn")
              : t("showMoreIdeasBtn", { n: archivedItems.length - 3 })
          )}</button>`
        : "";
    html += `
    <details class="feedback-archive-details"${state.showAllArchivedFeedback ? " open" : ""}>
      <summary>${escapeHtml(t("archivedIdeasHeading", { n: archivedItems.length }))}</summary>
      <div class="feedback-archive-list">
        ${visibleArch.map((it) => renderFeedbackRowHtml(it, true)).join("")}
        ${archMoreBtn}
      </div>
    </details>`;
  }
  listEl.innerHTML = html;
}

function renderErrorLogList() {
  const listEl = document.getElementById("errorLogList");
  const statusEl = document.getElementById("accErrorStatus");
  if (!listEl) return;
  const logs = getErrorLog();
  if (statusEl) statusEl.textContent = `${logs.length} st`;
  if (logs.length === 0) {
    listEl.innerHTML = `<p class="helper-text">${escapeHtml(t("noErrorsLogged"))}</p>`;
    return;
  }
  const loc = getLocale();
  listEl.innerHTML = logs
    .slice(0, 40)
    .map((entry) => {
      const rawTs = entry.ts || entry.createdAt || entry.iso;
      const ts = rawTs
        ? new Date(rawTs).toLocaleString(loc, {
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          })
        : "";
      const cat = entry.category || entry.source || "app";
      const codePart = entry.code ? ` · ${entry.code}` : "";
      return `
      <div class="error-log-row">
        <div class="error-log-top">
          <span>${escapeHtml(cat)}${escapeHtml(codePart)}</span>
          <span>${escapeHtml(ts)}</span>
        </div>
        <div class="error-log-msg">${escapeHtml(entry.message)}${entry.context ? ` — ${escapeHtml(entry.context)}` : ""}</div>
      </div>`;
    })
    .join("");
}

// ---------- Recipes & Storkok ----------
function persistRecipeDraft() {
  if (!state.recipeDraft) return;
  try {
    const clean = {
      ...state.recipeDraft,
      items: (state.recipeDraft.items || []).map(({ _base, ...rest }) => rest),
    };
    localStorage.setItem(RECIPE_DRAFT_KEY, JSON.stringify(clean));
  } catch {
    // ignore quota errors
  }
}

function loadRecipeDraft() {
  try {
    const raw = localStorage.getItem(RECIPE_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function clearRecipeDraft() {
  localStorage.removeItem(RECIPE_DRAFT_KEY);
}

function getEffectiveRecipeWeight(recipeOrDraft) {
  const cooked = Number(recipeOrDraft?.cookedWeightGrams) || 0;
  if (cooked > 0) return cooked;
  const raw = (recipeOrDraft?.items || []).reduce((s, it) => s + (Number(it.grams) || 0), 0);
  return Math.max(0, raw);
}

const RECIPE_CATEGORIES = [
  { id: "storkok", labelKey: "recipeCatStorkok" },
  { id: "varmratt", labelKey: "recipeCatVarmratt" },
  { id: "soppa", labelKey: "recipeCatSoppa" },
  { id: "frukost", labelKey: "recipeCatFrukost" },
  { id: "mellanmal", labelKey: "recipeCatMellanmal" },
  { id: "snabbt", labelKey: "recipeCatSnabbt" },
];

const RECIPE_CAT_LABEL_MAP = Object.fromEntries(RECIPE_CATEGORIES.map((c) => [c.id, c.labelKey]));

function getRecipeCategories(recipe) {
  if (Array.isArray(recipe?.categories) && recipe.categories.length > 0) {
    return recipe.categories.filter((c) => RECIPE_CAT_LABEL_MAP[c]);
  }
  const text = `${recipe?.title || ""} ${recipe?.description || ""}`.toLowerCase();
  const cats = [];
  if (/(soppa|keitt|gryt|pata)/.test(text)) cats.push("soppa");
  if (/(kvarg|rahka|bar|patukka|skål)/.test(text)) {
    cats.push("mellanmal", "snabbt");
  }
  if (/(låda|laatikko|lasagne|limpa|mureke|storkok|mega|sats|quinoa)/.test(text)) {
    cats.push("storkok");
  }
  if (/(kyckling|kana|färs|jauheliha|lasagne|quinoa|soppa|keitt)/.test(text)) {
    cats.push("varmratt");
  }
  if (cats.length === 0) cats.push("varmratt");
  return [...new Set(cats)];
}

function sortRecipes(recipes, sortMode = "recent") {
  const list = [...(recipes || [])];
  if (sortMode === "name") {
    return list.sort((a, b) =>
      getLocalizedRecipeField(a, "title").localeCompare(getLocalizedRecipeField(b, "title"), getLocale())
    );
  }
  if (sortMode === "nutri") {
    const rank = { a: 1, b: 2, c: 3, d: 4, e: 5 };
    return list.sort((a, b) => {
      const na = a.nutriscore || computeRecipeNutriscore(a)?.grade || "z";
      const nb = b.nutriscore || computeRecipeNutriscore(b)?.grade || "z";
      return (rank[na] || 9) - (rank[nb] || 9);
    });
  }
  if (sortMode === "kcal") {
    const kcal100 = (r) => {
      const effG = getEffectiveRecipeWeight(r) || 1;
      const tot = r.totals || computeTotalsFromItems(r.items || []);
      return (Number(tot.kcal) || 0) * (100 / effG);
    };
    return list.sort((a, b) => kcal100(a) - kcal100(b));
  }
  return sortRecipesRecent(list);
}

function renderRecipeTagsPicker(selected = []) {
  const picker = document.getElementById("recipeTagsPicker");
  if (!picker) return;
  const set = new Set(selected || []);
  picker.innerHTML = RECIPE_CATEGORIES.map(
    (c) =>
      `<button type="button" class="recipe-tag-pick${set.has(c.id) ? " active" : ""}" data-recipe-tag="${c.id}">${escapeHtml(t(c.labelKey))}</button>`
  ).join("");
}

function createEmptyRecipeDraft() {
  return {
    id: null,
    title: "",
    notes: "",
    imageUrl: "",
    description: "",
    healthPros: "",
    healthCons: "",
    categories: [],
    cookedWeightGrams: "",
    servings: 4,
    items: [],
    createdAt: null,
    useCount: 0,
  };
}

function renderRecipePhotoPreview(imageUrl = "") {
  const img = document.getElementById("recipePhotoPreview");
  const rmBtn = document.getElementById("recipePhotoRemoveBtn");
  if (!img || !rmBtn) return;
  if (imageUrl) {
    img.src = imageUrl;
    img.classList.remove("hidden");
    rmBtn.classList.remove("hidden");
  } else {
    img.src = "";
    img.classList.add("hidden");
    rmBtn.classList.add("hidden");
  }
}

function openRecipeEditor(recipe = null) {
  if (recipe) {
    state.recipeDraft = {
      id: recipe.id,
      title: getLocalizedRecipeField(recipe, "title"),
      notes: getLocalizedRecipeField(recipe, "notes"),
      imageUrl: recipe.imageUrl || "",
      description: getLocalizedRecipeField(recipe, "description"),
      healthPros: getLocalizedRecipeField(recipe, "healthPros"),
      healthCons: getLocalizedRecipeField(recipe, "healthCons"),
      categories: getRecipeCategories(recipe),
      cookedWeightGrams: recipe.cookedWeightGrams || "",
      servings: recipe.servings || 4,
      items: attachBase(structuredClone(recipe.items || [])),
      createdAt: recipe.createdAt || Date.now(),
      useCount: recipe.useCount || 0,
    };
  } else {
    state.recipeDraft = createEmptyRecipeDraft();
  }
  state.recipeView = "editor";
  document.getElementById("recipeAiErrorBox").classList.add("hidden");
  renderRecipesTab();
}

function updateRecipeMetrics() {
  const d = state.recipeDraft;
  if (!d) return;
  const items = d.items || [];
  const totals = computeTotalsFromItems(items);
  const rawG = Math.round(items.reduce((s, it) => s + (Number(it.grams) || 0), 0));
  const effG = getEffectiveRecipeWeight(d);
  const serv = Math.max(0.5, Number(d.servings) || 1);

  document.getElementById("recipeRawWeightHint").textContent = t("rawWeightHint", { g: rawG });
  document.getElementById("recipeItemCount").textContent = String(items.length);

  document.getElementById("recTotKcal").textContent = `${Math.round(totals.kcal)} kcal`;
  document.getElementById("recTotMacros").innerHTML =
    `<span class="macro-inline-row">${macroBadge("protein", `${round1(totals.protein)} g`)}${macroBadge("carbs", `${round1(totals.carbs)} g`)}${macroBadge("fat", `${round1(totals.fat)} g`)}</span>`;

  if (effG > 0) {
    const r100 = 100 / effG;
    document.getElementById("rec100Kcal").textContent = `${Math.round(totals.kcal * r100)} kcal`;
    document.getElementById("rec100Macros").innerHTML =
      `<span class="macro-inline-row">${macroBadge("protein", `${round1(totals.protein * r100)} g`)}${macroBadge("carbs", `${round1(totals.carbs * r100)} g`)}${macroBadge("fat", `${round1(totals.fat * r100)} g`)}</span>`;
  } else {
    document.getElementById("rec100Kcal").textContent = "0 kcal";
    document.getElementById("rec100Macros").innerHTML =
      `<span class="macro-inline-row">${macroBadge("protein", "0 g")}${macroBadge("carbs", "0 g")}${macroBadge("fat", "0 g")}</span>`;
  }

  const rPort = 1 / serv;
  document.getElementById("recPortKcal").textContent = `${Math.round(totals.kcal * rPort)} kcal`;
  document.getElementById("recPortMacros").innerHTML =
    `<span class="macro-inline-row">${macroBadge("protein", `${round1(totals.protein * rPort)} g`)}${macroBadge("carbs", `${round1(totals.carbs * rPort)} g`)}${macroBadge("fat", `${round1(totals.fat * rPort)} g`)}</span>`;
}

function renderRecipeItemsList() {
  const listEl = document.getElementById("recipeItemsList");
  const items = state.recipeDraft?.items || [];
  if (items.length === 0) {
    listEl.innerHTML = `<div class="empty-state" style="padding:18px 12px">${t("emptyRecipeIngs")}</div>`;
  } else {
    listEl.innerHTML = items
      .map((it, idx) => wrapSwipe(renderItemEditorRow(it, idx), `data-swipe-type="recipe-item" data-swipe-idx="${idx}"`, true))
      .join("");
  }
  updateRecipeMetrics();
}

async function renderRecipesTab() {
  const listView = document.getElementById("recipeListView");
  const editorView = document.getElementById("recipeEditorView");

  if (state.recipeView === "editor" && state.recipeDraft) {
    listView.classList.add("hidden");
    editorView.classList.remove("hidden");

    const d = state.recipeDraft;
    document.getElementById("recipeEditorHeading").textContent = d.id ? t("editRecipeHeading") : t("newRecipeHeading");
    document.getElementById("recipeTitleInput").value = d.title || "";
    document.getElementById("recipeCookedWeightInput").value = d.cookedWeightGrams || "";
    document.getElementById("recipeServingsInput").value = d.servings || 4;
    document.getElementById("recipeNotesInput").value = d.notes || "";
    document.getElementById("recipeDescInput").value = d.description || "";
    document.getElementById("recipeProsInput").value = d.healthPros || "";
    document.getElementById("recipeConsInput").value = d.healthCons || "";
    renderRecipeTagsPicker(d.categories || []);
    renderRecipePhotoPreview(d.imageUrl || "");
    renderRecipeItemsList();
    return;
  }

  editorView.classList.add("hidden");
  listView.classList.remove("hidden");

  const draft = loadRecipeDraft();
  const banner = document.getElementById("recipeDraftBanner");
  if (draft && ((draft.items && draft.items.length > 0) || (draft.title && draft.title.trim()))) {
    document.getElementById("recipeDraftTitle").textContent = draft.title?.trim()
      ? t("draftProgress", { title: draft.title.trim() })
      : t("draftProgressCount", { n: draft.items?.length || 0 });
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }

  const allRecipes = await getRecipes();
  const catChipsEl = document.getElementById("recipeCategoryChips");
  if (catChipsEl) {
    const chips = [
      `<button type="button" class="recipe-cat-chip${state.recipeCategoryFilter === "all" ? " active" : ""}" data-recipe-cat="all">${escapeHtml(t("recipeCatAll"))} (${allRecipes.length})</button>`,
      ...RECIPE_CATEGORIES.map((c) => {
        const count = allRecipes.filter((r) => getRecipeCategories(r).includes(c.id)).length;
        if (count === 0) return "";
        return `<button type="button" class="recipe-cat-chip${state.recipeCategoryFilter === c.id ? " active" : ""}" data-recipe-cat="${c.id}">${escapeHtml(t(c.labelKey))} (${count})</button>`;
      }),
    ].join("");
    catChipsEl.innerHTML = chips;
  }

  const sortSel = document.getElementById("recipeSortSelect");
  if (sortSel) sortSel.value = state.recipeSort || "recent";
  document.getElementById("recipeViewCompactBtn")?.classList.toggle("active", state.recipeViewMode !== "cards");
  document.getElementById("recipeViewCardsBtn")?.classList.toggle("active", state.recipeViewMode === "cards");

  const container = document.getElementById("recipesList");
  if (allRecipes.length === 0) {
    container.className = "recipes-list";
    container.innerHTML = `<div class="empty-state">${t("emptyRecipes")}</div>`;
    return;
  }

  const filtered =
    state.recipeCategoryFilter === "all"
      ? allRecipes
      : allRecipes.filter((r) => getRecipeCategories(r).includes(state.recipeCategoryFilter));
  const recipes = sortRecipes(filtered, state.recipeSort);

  if (recipes.length === 0) {
    container.className = "recipes-list";
    container.innerHTML = `<div class="empty-state">${escapeHtml(t("noRecipesInCategory"))}</div>`;
    return;
  }

  const favSvg = `<svg class="svg-ico-sm" style="opacity:1" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
  const copySvg = `<svg class="svg-ico-sm" style="opacity:1" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
  const editSvg = `<svg class="svg-ico-sm" style="opacity:1" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`;
  const trashSvg = `<svg class="svg-ico-sm" style="opacity:1" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`;
  const bookPhSvg = `<svg class="svg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`;

  if (state.recipeViewMode !== "cards") {
    container.className = "recipes-compact-list";
    container.innerHTML = recipes
      .map((r) => {
        const totals = r.totals || computeTotalsFromItems(r.items || []);
        const effG = getEffectiveRecipeWeight(r);
        const serv = Math.max(0.5, Number(r.servings) || 1);
        const r100 = effG > 0 ? 100 / effG : 0;
        const kcal100 = Math.round(totals.kcal * r100);
        const prot100 = round1(totals.protein * r100);
        const kcalPort = Math.round(totals.kcal / serv);
        const protPort = round1(totals.protein / serv);
        const ingCount = (r.items || []).length;
        const recTitle = getLocalizedRecipeField(r, "title");
        const recNotes = getLocalizedRecipeField(r, "notes");
        const recDesc = getLocalizedRecipeField(r, "description");
        const recPros = getLocalizedRecipeField(r, "healthPros");
        const recCons = getLocalizedRecipeField(r, "healthCons");
        const ns = r.nutriscore
          ? { grade: r.nutriscore, estimated: Boolean(r.nutriscoreEstimated) }
          : computeRecipeNutriscore(r);
        const cats = getRecipeCategories(r);
        const tagsHtml = cats
          .slice(0, 2)
          .map((cid) => `<span class="recipe-mini-tag">${escapeHtml(t(RECIPE_CAT_LABEL_MAP[cid]))}</span>`)
          .join("");
        const thumbHtml = r.imageUrl
          ? `<img class="recipe-compact-thumb" src="${escapeHtml(r.imageUrl)}" alt="${escapeHtml(recTitle)}" loading="lazy" onerror="this.style.display='none'">`
          : `<div class="recipe-compact-thumb-ph">${bookPhSvg}</div>`;
        const healthHtml = recPros || recCons
          ? `<div class="recipe-health-box" style="margin-bottom:0">
              ${recPros ? `<div class="recipe-health-row"><span class="health-tag health-tag-pro">${escapeHtml(t("healthProsTag"))}</span><span>${escapeHtml(recPros)}</span></div>` : ""}
              ${recCons ? `<div class="recipe-health-row"><span class="health-tag health-tag-con">${escapeHtml(t("healthConsTag"))}</span><span>${escapeHtml(recCons)}</span></div>` : ""}
            </div>`
          : "";
        const ingRows = (r.items || [])
          .map(
            (it) => `<div class="recipe-ing-row"><span>${escapeHtml(it.name)} (${round1(it.grams)} g)</span><span class="macro-inline-row"><span>${Math.round(it.kcal)} kcal</span>${macroBadge("protein", `${round1(it.protein)} g`)}</span></div>`
          )
          .join("");

        const cardHtml = `
        <article class="recipe-compact-row" data-recipe-id="${escapeHtml(r.id)}">
          <div class="recipe-compact-summary" data-toggle-recipe="${escapeHtml(r.id)}">
            ${thumbHtml}
            <div class="recipe-compact-info">
              <h3 class="recipe-compact-title">${escapeHtml(recTitle)}</h3>
              <div class="recipe-compact-sub">
                <span>${kcalPort} kcal/${t("unitPortShort")}</span>
                ${macroBadge("protein", `${protPort} g`)}
              </div>
              ${tagsHtml ? `<div class="recipe-compact-tags">${tagsHtml}</div>` : ""}
            </div>
            <div class="recipe-compact-right">
              ${renderNutriscoreBadge(ns?.grade, false, { estimated: ns?.estimated })}
              <button type="button" class="recipe-quick-log-btn" data-recipe-action="log" data-id="${escapeHtml(r.id)}" aria-label="${escapeHtml(t("logPortionBtn"))}">+</button>
            </div>
          </div>
          <div class="recipe-compact-drawer">
            ${recDesc ? `<p class="recipe-desc" style="margin:0">${escapeHtml(recDesc)}</p>` : ""}
            ${recNotes ? `<div class="recipe-card-notes">${escapeHtml(recNotes)}</div>` : ""}
            ${healthHtml}
            <div class="recipe-card-badges">
              <div class="recipe-badge">
                <span class="recipe-badge-lbl">${t("per100gLbl")}</span>
                <span class="recipe-badge-val macro-inline-row"><span>${kcal100} kcal</span>${macroBadge("protein", `${prot100} g`)}</span>
              </div>
              <div class="recipe-badge">
                <span class="recipe-badge-lbl">1 ${t("unitPortShort")} (${effG > 0 ? Math.round(effG / serv) : "?"} g)</span>
                <span class="recipe-badge-val macro-inline-row"><span>${kcalPort} kcal</span>${macroBadge("protein", `${protPort} g`)}</span>
              </div>
            </div>
            <details class="recipe-ingredients-preview">
              <summary>${t("showIngredients", { n: ingCount, kcal: Math.round(totals.kcal) })}</summary>
              <div class="recipe-ing-list">${ingRows}</div>
            </details>
            <div class="recipe-card-actions">
              <button type="button" class="btn btn-primary btn-sm" data-recipe-action="log" data-id="${escapeHtml(r.id)}">${t("logPortionBtn")}</button>
              <button type="button" class="icon-action-btn" data-recipe-action="edit" data-id="${escapeHtml(r.id)}">${editSvg}<span>${t("editShortBtn")}</span></button>
              <button type="button" class="icon-action-btn" style="color:var(--rose)" data-recipe-action="del" data-id="${escapeHtml(r.id)}" aria-label="${escapeHtml(t("deleteBtn"))}">${trashSvg}</button>
            </div>
          </div>
        </article>`;
        return wrapSwipe(cardHtml, `data-swipe-type="recipe" data-swipe-id="${escapeHtml(r.id)}"`, true);
      })
      .join("");
    return;
  }

  container.className = "recipes-list";
  container.innerHTML = recipes
    .map((r) => {
      const totals = r.totals || computeTotalsFromItems(r.items || []);
      const effG = getEffectiveRecipeWeight(r);
      const isRawFallback = !(Number(r.cookedWeightGrams) > 0);
      const serv = Math.max(0.5, Number(r.servings) || 1);
      const r100 = effG > 0 ? 100 / effG : 0;
      const kcal100 = Math.round(totals.kcal * r100);
      const prot100 = round1(totals.protein * r100);
      const kcalPort = Math.round(totals.kcal / serv);
      const protPort = round1(totals.protein / serv);
      const ingCount = (r.items || []).length;
      const weightLbl = effG > 0 ? `${Math.round(effG)} g${isRawFallback ? ` (${t("rawWeightTag")})` : ""}` : t("unknownWeight");
      const recTitle = getLocalizedRecipeField(r, "title");
      const recNotes = getLocalizedRecipeField(r, "notes");
      const recDesc = getLocalizedRecipeField(r, "description");
      const recPros = getLocalizedRecipeField(r, "healthPros");
      const recCons = getLocalizedRecipeField(r, "healthCons");
      const ns = r.nutriscore
        ? { grade: r.nutriscore, estimated: Boolean(r.nutriscoreEstimated) }
        : computeRecipeNutriscore(r);
      const nutriHtml = ns?.grade
        ? `<div class="recipe-head-right">${renderNutriscoreBadge(ns.grade, false, { estimated: ns.estimated })}</div>`
        : "";
      const tagsHtml = getRecipeCategories(r)
        .map((cid) => `<span class="recipe-mini-tag">${escapeHtml(t(RECIPE_CAT_LABEL_MAP[cid]))}</span>`)
        .join("");

      const coverHtml = r.imageUrl
        ? `<img class="recipe-card-cover" src="${escapeHtml(r.imageUrl)}" alt="${escapeHtml(recTitle)}" loading="lazy" onerror="this.style.display='none'">`
        : "";
      const healthHtml = recPros || recCons
        ? `<div class="recipe-health-box">
            ${recPros ? `<div class="recipe-health-row"><span class="health-tag health-tag-pro">${escapeHtml(t("healthProsTag"))}</span><span>${escapeHtml(recPros)}</span></div>` : ""}
            ${recCons ? `<div class="recipe-health-row"><span class="health-tag health-tag-con">${escapeHtml(t("healthConsTag"))}</span><span>${escapeHtml(recCons)}</span></div>` : ""}
          </div>`
        : "";

      const ingRows = (r.items || [])
        .map(
          (it) => `<div class="recipe-ing-row"><span>${escapeHtml(it.name)} (${round1(it.grams)} g)</span><span class="macro-inline-row"><span>${Math.round(it.kcal)} kcal</span>${macroBadge("protein", `${round1(it.protein)} g`)}</span></div>`
        )
        .join("");

      const cardHtml = `
      <article class="recipe-card" data-recipe-id="${escapeHtml(r.id)}">
        ${coverHtml}
        <div class="recipe-card-head">
          <div>
            <h3 class="recipe-card-title">${escapeHtml(recTitle)}</h3>
            <p class="recipe-card-sub">${weightLbl} · ${serv} ${t("unitPortShort")} · ${ingCount} ingr.</p>
            ${tagsHtml ? `<div class="recipe-compact-tags">${tagsHtml}</div>` : ""}
          </div>
          ${nutriHtml}
        </div>
        ${recDesc ? `<p class="recipe-desc">${escapeHtml(recDesc)}</p>` : ""}
        ${recNotes ? `<div class="recipe-card-notes">${escapeHtml(recNotes)}</div>` : ""}
        ${healthHtml}
        <div class="recipe-card-badges">
          <div class="recipe-badge">
            <span class="recipe-badge-lbl">${t("per100gLbl")}</span>
            <span class="recipe-badge-val macro-inline-row"><span>${kcal100} kcal</span>${macroBadge("protein", `${prot100} g`)}</span>
          </div>
          <div class="recipe-badge">
            <span class="recipe-badge-lbl">1 ${t("unitPortShort")} (${effG > 0 ? Math.round(effG / serv) : "?"} g)</span>
            <span class="recipe-badge-val macro-inline-row"><span>${kcalPort} kcal</span>${macroBadge("protein", `${protPort} g`)}</span>
          </div>
        </div>
        <details class="recipe-ingredients-preview">
          <summary>${t("showIngredients", { n: ingCount, kcal: Math.round(totals.kcal) })}</summary>
          <div class="recipe-ing-list">${ingRows}</div>
        </details>
        <div class="recipe-card-actions">
          <button type="button" class="btn btn-primary btn-sm" data-recipe-action="log" data-id="${escapeHtml(r.id)}">${t("logPortionBtn")}</button>
          <button type="button" class="icon-action-btn" data-recipe-action="edit" data-id="${escapeHtml(r.id)}">${editSvg}<span>${t("editShortBtn")}</span></button>
          <button type="button" class="icon-action-btn" style="color:var(--rose)" data-recipe-action="del" data-id="${escapeHtml(r.id)}" aria-label="${escapeHtml(t("deleteBtn"))}">${trashSvg}</button>
        </div>
      </article>`;
      return wrapSwipe(cardHtml, `data-swipe-type="recipe" data-swipe-id="${escapeHtml(r.id)}"`);
    })
    .join("");
}

async function saveCurrentRecipe() {
  await flushPendingInlineDeletes();
  const d = state.recipeDraft;
  if (!d) return;
  const title = document.getElementById("recipeTitleInput").value.trim() || t("myRecipeFallback");
  const cookedWeightGrams = Math.max(0, Number(document.getElementById("recipeCookedWeightInput").value) || 0);
  const servings = Math.max(0.5, Number(document.getElementById("recipeServingsInput").value) || 4);
  const notes = document.getElementById("recipeNotesInput").value.trim();
  const description = document.getElementById("recipeDescInput").value.trim();
  const healthPros = document.getElementById("recipeProsInput").value.trim();
  const healthCons = document.getElementById("recipeConsInput").value.trim();
  const imageUrl = d.imageUrl || "";

  if (!d.items || d.items.length === 0) {
    showToast(t("needIngredientToast"));
    return;
  }

  const cleanItems = d.items.map(({ _base, ...rest }) => rest);
  const totals = computeTotalsFromItems(cleanItems);
  const cookedG = cookedWeightGrams || Math.round(cleanItems.reduce((s, it) => s + (Number(it.grams) || 0), 0));
  const computedNs = computeRecipeNutriscore({
    items: cleanItems,
    totals,
    cookedWeightGrams: cookedG,
  });
  const recipe = {
    id: d.id || uid(),
    title,
    notes,
    imageUrl,
    description,
    healthPros,
    healthCons,
    categories: Array.isArray(d.categories) ? d.categories.filter((c) => RECIPE_CAT_LABEL_MAP[c]) : [],
    cookedWeightGrams: cookedG,
    servings,
    nutriscore: computedNs?.grade || "",
    nutriscoreEstimated: Boolean(computedNs?.estimated),
    items: cleanItems,
    totals: {
      kcal: Math.round(totals.kcal),
      protein: round1(totals.protein),
      carbs: round1(totals.carbs),
      fat: round1(totals.fat),
      fiber: round1(totals.fiber),
    },
    createdAt: d.createdAt || Date.now(),
    useCount: d.useCount || 0,
  };

  await saveRecipe(recipe);
  clearRecipeDraft();
  state.recipeDraft = null;
  state.recipeView = "list";
  await renderRecipesTab();
  showToast(t("savedRecipeToast", { title }));
}

async function addRecipeIngredientsFromAi({ text = "", images = [] }) {
  const settings = getSettings();
  const errBox = document.getElementById("recipeAiErrorBox");
  errBox.classList.add("hidden");

  if (!settings.apiKey) {
    switchTab("settings");
    showToast(t("addApiKeyToast"));
    return false;
  }

  const aiBtn = document.getElementById("recipeAiAddBtn");
  aiBtn.disabled = true;
  aiBtn.textContent = t("analyzing");
  if (images.length > 0) showToast(t("analyzingImgs", { n: images.length }));

  try {
    const newItems = await analyzeRecipeIngredients({
      apiKey: settings.apiKey,
      model: settings.model,
      text,
      images,
      aiProfile: settings.aiProfile || "",
      lang: getActiveLang(),
    });
    if (!newItems || newItems.length === 0) {
      showToast(t("noIngredientsFound"));
      return false;
    }
    if (!state.recipeDraft) openRecipeEditor();
    state.recipeDraft.items.push(...attachBase(newItems));
    persistRecipeDraft();
    renderRecipeItemsList();
    showToast(t("addedIngredientsCount", { n: newItems.length }));
    return true;
  } catch (err) {
    logAppError("recipe-ai", err, { context: "addRecipeIngredientsFromAi" });
    errBox.textContent = err.message || t("aiFailed");
    errBox.classList.remove("hidden");
    return false;
  } finally {
    aiBtn.disabled = false;
    aiBtn.textContent = t("recipeAiBtn");
  }
}

// ---------- Recipe Portion Log Modal & Picker ----------
function openRecipeLogModal(recipe, target = "direct") {
  const effG = getEffectiveRecipeWeight(recipe) || 100;
  const serv = Math.max(0.5, Number(recipe.servings) || 1);
  const onePortGrams = Math.max(50, Math.round((effG / serv) / 10) * 10);

  state.recipeLogContext = {
    recipe,
    target, // "direct" | "log" | "review"
    mode: "grams",
    amount: onePortGrams,
    mealType: target === "direct" ? guessMealTypeByHour() : state.mealType,
  };

  document.getElementById("recipeLogTitle").textContent = getLocalizedRecipeField(recipe, "title");
  document.getElementById("recipeLogModal").classList.remove("hidden");
  renderRecipeLogModal();
}

function closeRecipeLogModal() {
  state.recipeLogContext = null;
  document.getElementById("recipeLogModal").classList.add("hidden");
}

function buildPortionItemFromContext(ctx) {
  const frac = getRecipeLogFraction(ctx);
  const { recipe, mode, amount } = ctx;
  const totals = recipe.totals || computeTotalsFromItems(recipe.items || []);
  const effG = getEffectiveRecipeWeight(recipe);
  const eatenG = Math.round(effG * frac);
  const amountLbl = mode === "grams"
    ? `${Math.round(Number(amount) || eatenG)} g`
    : mode === "servings"
      ? `${round1(amount)} ${t("unitPortShort")}`
      : `${round1(amount)}%`;

  const mealTotals = {
    kcal: Math.round(totals.kcal * frac),
    protein: round1(totals.protein * frac),
    carbs: round1(totals.carbs * frac),
    fat: round1(totals.fat * frac),
    fiber: round1(totals.fiber * frac),
  };

  const ns = recipe.nutriscore
    ? { grade: recipe.nutriscore, estimated: Boolean(recipe.nutriscoreEstimated) }
    : computeRecipeNutriscore(recipe);

  return {
    frac,
    eatenG,
    amountLbl,
    mealTotals,
    item: {
      name: `${getLocalizedRecipeField(recipe, "title")} (${amountLbl})`,
      grams: eatenG,
      ...mealTotals,
      nutriscore: ns?.grade || "",
      nutriscoreEstimated: Boolean(ns?.estimated),
      imageUrl: recipe.imageUrl || "",
      basis: mode === "grams" ? "våg" : "uppskattning",
    },
  };
}

async function openRecipePicker(target = "log") {
  state.recipePickerTarget = target;
  const recipes = sortRecipesRecent(await getRecipes());
  const listEl = document.getElementById("recipePickerList");
  if (recipes.length === 0) {
    listEl.innerHTML = `<div class="empty-state">${t("noSavedRecipesPicker")}</div>`;
  } else {
    listEl.innerHTML = recipes
      .map((r) => {
        const effG = getEffectiveRecipeWeight(r);
        const serv = Math.max(0.5, Number(r.servings) || 1);
        const kcalPort = Math.round((r.totals?.kcal || 0) / serv);
        const protPort = round1((r.totals?.protein || 0) / serv);
        const ns = r.nutriscore
          ? { grade: r.nutriscore, estimated: Boolean(r.nutriscoreEstimated) }
          : computeRecipeNutriscore(r);
        return `
        <button type="button" class="recipe-picker-item" data-pick-recipe="${escapeHtml(r.id)}">
          <div>
            <strong>${escapeHtml(getLocalizedRecipeField(r, "title"))}</strong>
            <span class="macro-inline-row"><span>1 ${t("unitPortShort")} (~${effG > 0 ? Math.round(effG / serv) : "?"} g) · ${kcalPort} kcal</span>${macroBadge("protein", `${protPort} g`)}</span>
          </div>
          <div style="display:inline-flex;align-items:center;gap:6px;flex-shrink:0">
            ${renderNutriscoreBadge(ns?.grade, true, { estimated: ns?.estimated })}
            <svg class="svg-ico" style="color:var(--muted)" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
          </div>
        </button>`;
      })
      .join("");
  }
  document.getElementById("recipePickerModal").classList.remove("hidden");
}

function closeRecipePicker() {
  document.getElementById("recipePickerModal").classList.add("hidden");
}

function getRecipeLogFraction(ctx) {
  const { recipe, mode, amount } = ctx;
  const val = Math.max(0, Number(amount) || 0);
  if (mode === "grams") {
    const effG = Math.max(1, getEffectiveRecipeWeight(recipe));
    return val / effG;
  }
  if (mode === "servings") {
    const serv = Math.max(0.1, Number(recipe.servings) || 1);
    return val / serv;
  }
  return val / 100;
}

function updateRecipeLogPreview() {
  const ctx = state.recipeLogContext;
  if (!ctx) return;
  const { recipe, mode, amount } = ctx;
  const frac = getRecipeLogFraction(ctx);
  const totals = recipe.totals || computeTotalsFromItems(recipe.items || []);
  const effG = getEffectiveRecipeWeight(recipe);
  const eatenG = Math.round(effG * frac);
  const pct = round1(frac * 100);

  document.getElementById("rlKcal").textContent = String(Math.round(totals.kcal * frac));
  document.getElementById("rlProtein").textContent = `${round1(totals.protein * frac)} g`;
  document.getElementById("rlCarbs").textContent = `${round1(totals.carbs * frac)} g`;
  document.getElementById("rlFat").textContent = `${round1(totals.fat * frac)} g`;
  document.getElementById("rlFiber").textContent = `${round1(totals.fiber * frac)} g`;

  const ratioEl = document.getElementById("recipeLogRatioText");
  ratioEl.textContent = mode === "grams"
    ? t("pctOfBatch", { pct, g: Math.round(effG) })
    : t("pctOfBatchApprox", { pct, g: eatenG });

  document.querySelectorAll("#recipeLogPresets .preset-chip").forEach((ch) => {
    ch.classList.toggle("active", Number(ch.dataset.presetVal) === Number(amount));
  });
}

function renderRecipeLogModal() {
  const ctx = state.recipeLogContext;
  if (!ctx) return;

  const isDirect = (ctx.target || "direct") === "direct";
  document.getElementById("recipeLogMealTypes").classList.toggle("hidden", !isDirect);
  document.getElementById("stageRecipeToLogBtn").classList.toggle("hidden", !isDirect);
  document.getElementById("confirmRecipeLogLabel").textContent = isDirect
    ? t("logMealConfirmBtn")
    : ctx.target === "log"
      ? t("addToMealBtn")
      : t("addToListBtn");

  document.querySelectorAll("#recipeLogMealTypes [data-rl-type]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.rlType === ctx.mealType);
  });

  document.querySelectorAll("#recipeLogModeSwitch [data-rmode]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.rmode === ctx.mode);
  });

  const inp = document.getElementById("recipeLogAmountInput");
  inp.value = ctx.amount;
  const unitEl = document.getElementById("recipeLogUnitLabel");
  const presetsEl = document.getElementById("recipeLogPresets");

  let presets = [];
  if (ctx.mode === "grams") {
    unitEl.textContent = "g";
    const effG = getEffectiveRecipeWeight(ctx.recipe) || 1000;
    const serv = Math.max(1, Number(ctx.recipe.servings) || 4);
    const portG = Math.max(50, Math.round((effG / serv) / 10) * 10);
    presets = Array.from(new Set([
      Math.max(50, Math.round((portG * 0.6) / 25) * 25),
      Math.max(50, Math.round((portG * 0.8) / 25) * 25),
      portG,
      Math.round((portG * 1.25) / 25) * 25,
      Math.round((portG * 1.5) / 25) * 25,
    ])).sort((a, b) => a - b);
    presetsEl.innerHTML = presets.map((v) => `<button type="button" class="preset-chip" data-preset-val="${v}">${v} g</button>`).join("");
  } else if (ctx.mode === "servings") {
    const portUnit = t("unitPortShort");
    unitEl.textContent = portUnit;
    presets = [0.5, 1, 1.5, 2];
    presetsEl.innerHTML = presets.map((v) => `<button type="button" class="preset-chip" data-preset-val="${v}">${v} ${portUnit}</button>`).join("");
  } else {
    unitEl.textContent = "%";
    presets = [10, 12.5, 15, 20, 25];
    presetsEl.innerHTML = presets.map((v) => `<button type="button" class="preset-chip" data-preset-val="${v}">${v}%</button>`).join("");
  }

  updateRecipeLogPreview();
}

// ---------- Barcode Modal ----------
function renderRecentBarcodes() {
  const sec = document.getElementById("recentBarcodesSection");
  const listEl = document.getElementById("recentBarcodesList");
  if (!sec || !listEl) return;
  const items = getRecentBarcodes(getActiveLang());
  if (items.length === 0) {
    sec.classList.add("hidden");
    listEl.innerHTML = "";
    return;
  }
  const icoSvg = `<svg class="svg-ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 5v14M7 5v14M11 5v14M16 5v14M21 5v14"/></svg>`;
  listEl.innerHTML = items
    .map((p) => {
      const thumbHtml = p.imageUrl
        ? `<img class="recent-barcode-thumb" src="${escapeHtml(p.imageUrl)}" alt="" loading="lazy" onerror="this.style.display='none'">`
        : `<span class="recent-barcode-placeholder">${icoSvg}</span>`;
      const kcal100 = Math.round(p.per100g?.kcal || 0);
      const prot100 = round1(p.per100g?.protein || 0);
      const pkgText = p.packageGrams ? `${p.packageGrams} g · ` : "";
      return `
      <button type="button" class="recent-barcode-btn" data-recent-ean="${escapeHtml(p.ean)}">
        ${thumbHtml}
        <span class="recent-barcode-info">
          <span class="recent-barcode-name">${escapeHtml(p.name)}</span>
          <span class="recent-barcode-sub macro-inline-row"><span>${pkgText}${kcal100} kcal/100 g</span>${macroBadge("protein", `${prot100} g`)}</span>
        </span>
        ${renderNutriscoreBadge(p.nutriscore, true)}
        <span class="recent-barcode-plus">+</span>
      </button>`;
    })
    .join("");
  sec.classList.remove("hidden");
}

async function openBarcodeModal(target = "bucket", bucketId = null) {
  await closeCameraModal(false);
  state.barcodeTarget = target;
  if (target === "bucket" && bucketId) state.activeBucketId = bucketId;
  document.getElementById("manualEanInput").value = "";
  const statusEl = document.getElementById("barcodeStatus");
  statusEl.textContent = t("startingCamera");
  renderRecentBarcodes();
  document.getElementById("barcodeModal").classList.remove("hidden");

  try {
    await startLiveScanner(
      "barcodeReader",
      (code) => handleEanDetected(code),
      (msg) => {
        statusEl.textContent = msg;
      }
    );
  } catch (err) {
    statusEl.textContent = err.message || t("noActiveScanner");
  }
}

async function closeBarcodeModal() {
  await stopLiveScanner();
  document.getElementById("barcodeModal").classList.add("hidden");
}

function getRememberedProductMeta(ean) {
  return getRecentBarcodes(getActiveLang()).find((p) => p.ean === ean) || null;
}

function computeBarcodeAmountGrams(ctx) {
  if (!ctx) return null;
  const { prod, mode, amount } = ctx;
  const val = Number(amount) || 0;
  if (val <= 0) return null;
  if (mode === "pkt") {
    const pkgG = prod.packageGrams || prod.defaultGrams || 0;
    return pkgG > 0 ? Math.round(val * pkgG) : null;
  }
  if (mode === "st") {
    return prod.pieceGrams > 0 ? Math.round(val * prod.pieceGrams) : null;
  }
  return Math.round(val);
}

function updateBarcodeAmountPreview() {
  const ctx = state.barcodeAmountContext;
  if (!ctx) return;
  const { prod, mode, amount } = ctx;
  const grams = computeBarcodeAmountGrams(ctx);
  const ratio = grams ? grams / 100 : 0;

  document.getElementById("baKcal").textContent = grams ? String(Math.round(prod.per100g.kcal * ratio)) : "—";
  document.getElementById("baProtein").textContent = grams ? `${round1(prod.per100g.protein * ratio)} g` : "—";
  document.getElementById("baCarbs").textContent = grams ? `${round1(prod.per100g.carbs * ratio)} g` : "—";
  document.getElementById("baFat").textContent = grams ? `${round1(prod.per100g.fat * ratio)} g` : "—";
  document.getElementById("baFiber").textContent = grams ? `${round1(prod.per100g.fiber * ratio)} g` : "—";

  const hintEl = document.getElementById("baGramsHint");
  if (grams) {
    hintEl.textContent = t("computedGramsHint", { g: grams });
  } else if (mode === "pkt" && prod.packageGrams) {
    hintEl.textContent = t("pkgSizeHint", { g: prod.packageGrams });
  } else if (mode === "st" && prod.pieceGrams) {
    hintEl.textContent = t("pieceSizeHint", { g: prod.pieceGrams });
  } else {
    hintEl.textContent = t("unknownUnitGramsHint");
  }

  document.querySelectorAll("#baPresets .preset-chip").forEach((ch) => {
    ch.classList.toggle("active", String(ch.dataset.bapreset) === String(amount));
  });
}

function renderBarcodeAmountModal() {
  const ctx = state.barcodeAmountContext;
  if (!ctx) return;
  const { prod, mode, amount, target } = ctx;

  const thumb = document.getElementById("baProductThumb");
  if (prod.imageUrl) {
    thumb.src = prod.imageUrl;
    thumb.classList.remove("hidden");
  } else {
    thumb.src = "";
    thumb.classList.add("hidden");
  }

  document.getElementById("baProductName").textContent = prod.name;
  document.getElementById("baNutriSlot").innerHTML = renderNutriscoreBadge(prod.nutriscore, false);
  const pkgInfo = prod.packageGrams ? ` · ${t("pkgSizeHint", { g: prod.packageGrams })}` : "";
  document.getElementById("baProductMeta").innerHTML =
    `<span class="macro-inline-row"><span>${Math.round(prod.per100g.kcal)} kcal/100 g</span>${macroBadge("protein", `${round1(prod.per100g.protein)} g`)}${pkgInfo ? `<span>${escapeHtml(pkgInfo)}</span>` : ""}</span>`;

  document.querySelectorAll("#baModeSwitch [data-bamode]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.bamode === mode);
  });

  const amtInp = document.getElementById("baAmountInput");
  amtInp.value = amount;
  amtInp.placeholder = t("amountPlaceholderGrams", {
    g: ctx.suggestedAmount || (mode === "g" ? String(prod.defaultGrams || 100) : "1"),
  });
  const unitEl = document.getElementById("baUnitLabel");
  const presetsEl = document.getElementById("baPresets");
  let presets = [];

  if (mode === "pkt") {
    const unit = t("unitPkgShort");
    unitEl.textContent = unit;
    presets = [0.5, 1, 1.5, 2];
    presetsEl.innerHTML = presets
      .map((v) => `<button type="button" class="preset-chip" data-bapreset="${v}">${v} ${unit}</button>`)
      .join("");
  } else if (mode === "st") {
    const unit = t("unitPieceShort");
    unitEl.textContent = unit;
    presets = [1, 2, 3, 4];
    presetsEl.innerHTML = presets
      .map((v) => `<button type="button" class="preset-chip" data-bapreset="${v}">${v} ${unit}</button>`)
      .join("");
  } else {
    unitEl.textContent = t("unitGramShort");
    const savedNum = Math.round(Number(ctx.savedGrams) || 0);
    const set = new Set([50, 100, 150, 200, 250]);
    if (prod.packageGrams >= 10 && prod.packageGrams <= 2000) set.add(prod.packageGrams);
    if (savedNum >= 5 && savedNum <= 2000) set.add(savedNum);
    presets = [...set].sort((a, b) => a - b).slice(0, 6);
    presetsEl.innerHTML = presets
      .map((v) => `<button type="button" class="preset-chip" data-bapreset="${v}">${v} g</button>`)
      .join("");
  }

  document.getElementById("confirmBarcodeAddLabel").textContent =
    target === "bucket"
      ? t("addToMealBtn")
      : target === "review"
        ? t("addToListBtn")
        : t("addToListBtn");
  document.getElementById("confirmBarcodeLogNowBtn").classList.toggle("hidden", target !== "bucket");
  document.getElementById("confirmBarcodeWeighAiBtn").classList.toggle("hidden", target !== "bucket");

  updateBarcodeAmountPreview();
}

function openBarcodeAmountModal(prod) {
  const saved = getRememberedProductMeta(prod.ean);
  const mode = saved?.lastAmountMode || "g";
  const suggestedAmount = saved?.lastAmountValue ?? (mode === "g" ? String(prod.defaultGrams || 100) : "1");
  state.barcodeAmountContext = {
    prod,
    target: state.barcodeTarget || "bucket",
    bucketId: state.activeBucketId,
    mode,
    amount: "",
    suggestedAmount,
    savedGrams: mode === "g" ? Number(suggestedAmount) || prod.defaultGrams : prod.defaultGrams,
  };
  document.getElementById("barcodeAmountModal").classList.remove("hidden");
  renderBarcodeAmountModal();
  requestAnimationFrame(() => {
    const inp = document.getElementById("baAmountInput");
    if (inp) {
      inp.focus();
      inp.select?.();
    }
  });
}

function closeBarcodeAmountModal() {
  state.barcodeAmountContext = null;
  document.getElementById("barcodeAmountModal").classList.add("hidden");
}

async function commitBarcodeAmount(actionMode = "add") {
  const ctx = state.barcodeAmountContext;
  if (!ctx) return;
  const { prod, target, bucketId, mode } = ctx;
  if (actionMode === "weigh-ai") {
    const useBucketId = bucketId || state.activeBucketId || state.buckets[0]?.id;
    recordRecentBarcode(prod, {
      amountMode: "g",
      amountValue: "",
      mealType: target === "bucket" ? state.mealType : undefined,
    });
    const b = getBucketById(useBucketId);
    b.scannedProducts.push({ ...prod, amountMode: "g", amountValue: "" });
    renderBuckets();
    renderLogScannedStrip();
    closeBarcodeAmountModal();
    showToast(t("addedToAiWeighToast", { name: prod.name }));
    return;
  }
  const valNum = Number(ctx.amount);
  if (!(valNum > 0)) {
    showToast(t("amountGtZero"));
    return;
  }

  const valStr = String(ctx.amount).trim() || "1";
  const grams = computeBarcodeAmountGrams(ctx) || prod.defaultGrams;
  recordRecentBarcode(prod, {
    amountMode: mode,
    amountValue: valStr,
    mealType: target === "bucket" ? state.mealType : undefined,
  });

  if (actionMode === "log-now" && target === "bucket") {
    const item = productToItem(prod, grams);
    const now = new Date();
    const title = `${prod.name} (${mode === "g" ? `${grams} g` : formatAmountShort(mode, valStr)})`;
    const meal = {
      id: uid(),
      dateKey: state.selectedDate,
      createdAt: Date.now(),
      timeStr: now.toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" }),
      mealType: state.mealType,
      title,
      items: [item],
      totals: {
        kcal: item.kcal,
        protein: item.protein,
        carbs: item.carbs,
        fat: item.fat,
        fiber: item.fiber,
      },
      thumbnails: prod.imageUrl ? [prod.imageUrl] : [],
    };
    await saveMeal(meal);
    closeBarcodeAmountModal();
    switchTab("today");
    showToast(t("loggedItem", { title }));
    return;
  }

  if (target === "review") {
    if (!state.reviewItems) state.reviewItems = [];
    state.reviewItems.push(...attachBase([productToItem(prod, grams)]));
    renderReviewCard();
    closeBarcodeAmountModal();
    showToast(t("addedItemToast", { name: prod.name }));
  } else if (target === "recipe") {
    if (!state.recipeDraft) openRecipeEditor();
    state.recipeDraft.items.push(...attachBase([productToItem(prod, grams)]));
    persistRecipeDraft();
    renderRecipeItemsList();
    closeBarcodeAmountModal();
    showToast(t("addedItemToast", { name: prod.name }));
  } else {
    const item = productToItem(prod, grams);
    addItemsToLiveMeal([item], {
      titleHint: prod.name,
      scaleSummary: t("barcodeComputed"),
      confidence: t("confidenceHigh"),
      thumbUrl: prod.imageUrl || "",
    });
    renderLogScannedStrip();
    closeBarcodeAmountModal();
    showToast(t("addedItemToast", { name: prod.name }));
  }

  if (actionMode === "scan-more") {
    openBarcodeModal(target, bucketId);
  }
}

async function openProductAiCamera({ ean = "", returnTarget = "bucket", bucketId = null } = {}) {
  const s = getSettings();
  if (!s.apiKey) {
    showToast(t("addApiKeySettings"));
    return;
  }
  state.productAiImages = [];
  state.productAiContext = {
    ean: String(ean || "").replace(/\D/g, ""),
    returnTarget: returnTarget || "bucket",
    bucketId: bucketId || state.activeBucketId,
  };
  await closeBarcodeModal();
  await new Promise((r) => setTimeout(r, 150));
  await openCameraModal("product-ai");
}

async function handleEanDetected(rawCode) {
  const statusEl = document.getElementById("barcodeStatus");
  statusEl.textContent = t("searchingProduct", { code: rawCode });
  playScanBlip();
  await stopLiveScanner();

  try {
    const prod = await lookupBarcode(rawCode, getActiveLang());
    await closeBarcodeModal();
    openBarcodeAmountModal(prod);
  } catch (err) {
    logAppError("barcode", err, { context: rawCode });
    if (err?.code === "NOT_FOUND" && getSettings().apiKey) {
      showToast(t("barcodeNotFoundOpenCamToast"));
      await openProductAiCamera({
        ean: rawCode,
        returnTarget: state.barcodeTarget || "bucket",
        bucketId: state.activeBucketId,
      });
      return;
    }
    statusEl.textContent = err.message || t("barcodeNotFound");
  }
}

async function snapBarcodeWithAi() {
  const statusEl = document.getElementById("barcodeStatus");
  const btn = document.getElementById("barcodeSnapAiBtn");
  const vid = getBarcodeVideoEl("barcodeReader");
  if (!vid || !vid.videoWidth) {
    showToast(t("noActiveScanner"));
    return;
  }
  const s = getSettings();
  if (!s.apiKey) {
    showToast(t("addApiKeySettings"));
    return;
  }

  btn.disabled = true;
  statusEl.textContent = t("readingDigitsAi");
  try {
    const frame = captureVideoFrame(vid, 1280, 0.88);
    const ean = await readBarcodeDigitsFromImage({
      apiKey: s.apiKey,
      model: s.model,
      image: frame,
    });
    if (!ean || ean.length < 7) {
      statusEl.textContent = t("digitsUnreadable");
      return;
    }
    await handleEanDetected(ean);
  } catch (err) {
    logAppError("barcode-ai", err, { context: "snapBarcodeWithAi" });
    statusEl.textContent = err.message || t("aiFailed");
  } finally {
    btn.disabled = false;
  }
}

// ---------- Multi-Shot Unified Studio Camera Modal ----------
let camStream = null;
let camTorchOn = false;

function getCameraQueue() {
  if (state.cameraTarget === "recipe") return state.recipeQueuedImages;
  if (state.cameraTarget === "product-ai") return state.productAiImages;
  return getActiveBucket().images;
}

function syncCamModePills() {
  const dock = document.getElementById("camModeDock");
  if (!dock) return;
  const isBucket = state.cameraTarget === "bucket";
  dock.classList.toggle("hidden", !isBucket);
  if (!isBucket) return;
  const isFavs = Boolean(state.camFavoritesOpen);
  const isPicadeli = Boolean(getActiveBucket().picadeliMode);
  dock.querySelectorAll("[data-cam-mode]").forEach((btn) => {
    const m = btn.dataset.camMode;
    btn.classList.toggle(
      "active",
      isFavs ? m === "favorites" : isPicadeli ? m === "picadeli" : m === "food"
    );
  });
  const statusEl = document.getElementById("camStatusText");
  if (statusEl && camStream && !isFavs) {
    statusEl.textContent = isPicadeli ? t("camPicadeliReady") : t("camReady");
  }
}

async function renderCameraFavoritesOverlay() {
  const listEl = document.getElementById("camFavoritesList");
  if (!listEl) return;
  const favs = await getFavorites();
  if (favs.length === 0) {
    listEl.innerHTML = `<p class="helper-text" style="color:rgba(255,255,255,0.75);text-align:center;margin:20px 10px">${escapeHtml(t("camFavsEmpty"))}</p>`;
    return;
  }
  listEl.innerHTML = favs
    .map(
      (f) => `
    <div class="cam-fav-row">
      <button type="button" class="cam-fav-pick" data-cam-fav-add="${escapeHtml(f.id)}">
        <strong>${escapeHtml(f.title)}</strong>
        <span class="cam-fav-meta"><span>${Math.round(f.totals?.kcal || 0)} kcal</span> ${macroBadge("protein", `${round1(f.totals?.protein || 0)} g`)}</span>
      </button>
      <button type="button" class="cam-fav-quick-btn" data-cam-fav-log="${escapeHtml(f.id)}" title="${escapeHtml(t("camFavLogNowTitle"))}" aria-label="${escapeHtml(t("camFavLogNowTitle"))}">
        <svg class="svg-ico-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
      </button>
    </div>`
    )
    .join("");
}

function renderCamStrip() {
  const strip = document.getElementById("camStrip");
  const doneBtn = document.getElementById("camDoneBtn");
  const countPill = document.getElementById("camCountPill");
  const queue = getCameraQueue();
  if (countPill) {
    countPill.textContent = t("camPhotoCount", { n: queue.length, max: MAX_BUCKET_PHOTOS });
  }
  doneBtn.textContent =
    state.cameraTarget === "product-ai" || (state.cameraTarget === "bucket" && queue.length > 0)
      ? t("camAnalyzeCountBtn", { n: queue.length })
      : t("doneCountBtn", { n: queue.length });
  if (queue.length === 0) {
    strip.classList.add("hidden");
    strip.innerHTML = "";
    return;
  }
  strip.classList.remove("hidden");
  strip.innerHTML = queue
    .map((img, i) => `<img src="${img.thumbUrl || img.dataUrl}" alt="${i + 1}">`)
    .join("");
  strip.scrollLeft = strip.scrollWidth;
}

async function openCameraModal(target = "bucket", bucketId = null) {
  unlockScanAudio();
  state.cameraTarget = target;
  if (target === "recipe") {
    state.recipeQueuedImages = [];
  } else if (target === "product-ai") {
    if (!Array.isArray(state.productAiImages)) state.productAiImages = [];
  } else if (bucketId) {
    state.activeBucketId = bucketId;
  }
  const queue = getCameraQueue();
  if (queue.length >= MAX_BUCKET_PHOTOS) {
    showToast(t("maxPhotosToast"));
    return;
  }
  await stopLiveScanner();

  const modal = document.getElementById("cameraModal");
  const stage = document.getElementById("cameraStage");
  const titleEl = document.getElementById("cameraModalTitle");
  const statusEl = document.getElementById("camStatusText");
  const fallbackBtn = document.getElementById("camNativeFallbackBtn");
  const shutterBtn = document.getElementById("camShutterBtn");
  const torchBtn = document.getElementById("camTorchBtn");

  camTorchOn = false;
  torchBtn?.classList.add("hidden");
  torchBtn?.classList.remove("is-on");

  if (titleEl) {
    titleEl.textContent = target === "product-ai" ? t("camProductTitle") : t("cameraTitle");
  }
  stage.classList.remove("is-error");
  fallbackBtn.className = "cam-glass-pill";
  shutterBtn.classList.remove("hidden");
  modal.classList.remove("hidden");
  state.camFavoritesOpen = false;
  document.getElementById("camFavoritesOverlay")?.classList.add("hidden");
  renderCamStrip();
  syncCamModePills();

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    stage.classList.add("is-error");
    shutterBtn.classList.add("hidden");
    statusEl.textContent = t("camUnsupported");
    return;
  }

  statusEl.textContent = t("startingCamera");
  const vid = document.getElementById("cameraVideo");
  vid.classList.remove("is-ready");

  try {
    try {
      camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      });
    } catch (firstErr) {
      if (firstErr && ["NotAllowedError", "PermissionDeniedError", "SecurityError"].includes(firstErr.name)) {
        throw firstErr;
      }
      camStream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false,
      });
    }
    vid.muted = true;
    vid.playsInline = true;
    vid.setAttribute("playsinline", "");
    vid.srcObject = camStream;
    await new Promise((resolve) => {
      if (vid.readyState >= 1) resolve();
      else vid.addEventListener("loadedmetadata", resolve, { once: true });
    });
    await vid.play();
    requestAnimationFrame(() => requestAnimationFrame(() => vid.classList.add("is-ready")));
    const track = camStream.getVideoTracks?.()[0];
    if (torchBtn && track?.getCapabilities?.()?.torch) {
      torchBtn.classList.remove("hidden");
    }
    if (target === "product-ai") {
      statusEl.textContent = t("camProductHint");
    } else if (target === "bucket" && getActiveBucket().picadeliMode) {
      statusEl.textContent = t("camPicadeliReady");
    } else {
      statusEl.textContent = t("camReady");
    }
  } catch (err) {
    logAppError("camera", err, { context: "openCameraModal" });
    stage.classList.add("is-error");
    shutterBtn.classList.add("hidden");
    const errName = err?.name || t("errorWord");
    statusEl.textContent = t("camBlocked", { err: errName });
  }
}

async function closeCameraModal(commit = false) {
  camTorchOn = false;
  document.getElementById("camTorchBtn")?.classList.remove("is-on");
  if (camStream) {
    camStream.getTracks().forEach((tr) => tr.stop());
    camStream = null;
  }
  const vid = document.getElementById("cameraVideo");
  if (vid) {
    vid.classList.remove("is-ready");
    vid.srcObject = null;
  }
  state.camFavoritesOpen = false;
  document.getElementById("camFavoritesOverlay")?.classList.add("hidden");
  document.getElementById("cameraModal").classList.add("hidden");

  if (state.cameraTarget === "recipe") {
    const imgs = [...state.recipeQueuedImages];
    state.recipeQueuedImages = [];
    if (commit && imgs.length > 0) {
      await addRecipeIngredientsFromAi({ images: imgs });
    }
  } else if (state.cameraTarget === "product-ai") {
    const imgs = [...(state.productAiImages || [])];
    const ctx = state.productAiContext;
    state.productAiImages = [];
    state.productAiContext = null;
    if (commit && imgs.length > 0) {
      const s = getSettings();
      if (!s.apiKey) {
        showToast(t("addApiKeySettings"));
        return;
      }
      showToast(t("analyzingProductToast"), { duration: 4000 });
      try {
        const prod = await analyzeProductPackage({
          apiKey: s.apiKey,
          model: s.model,
          images: imgs,
          ean: ctx?.ean || "",
          lang: getActiveLang(),
        });
        cacheCustomBarcodeProduct(ctx?.ean || prod.ean, prod);
        state.barcodeTarget = ctx?.returnTarget || "bucket";
        if (ctx?.bucketId) state.activeBucketId = ctx.bucketId;
        showToast(t("productAiAddedToast", { name: prod.name }));
        openBarcodeAmountModal(prod);
      } catch (err) {
        logAppError("product-ai", err, { context: ctx?.ean || "camera" });
        showToast(err.message || t("aiFailed"));
      }
    }
  } else {
    renderBuckets();
    if (commit && getActiveBucket().images.length > 0) {
      runAiAnalysis(false);
    }
  }
}

function takeCameraShot() {
  const queue = getCameraQueue();
  if (queue.length >= MAX_BUCKET_PHOTOS) {
    showToast(t("maxPhotosToast"));
    return;
  }
  const vid = document.getElementById("cameraVideo");
  if (!vid || !vid.videoWidth) return;

  playCameraPlupp();
  const flash = document.getElementById("cameraFlash");
  flash.classList.remove("hidden");
  setTimeout(() => flash.classList.add("hidden"), 110);

  const denseBatch = queue.length >= 5;
  const shot = captureVideoFrame(vid, denseBatch ? 1024 : 1280, denseBatch ? 0.78 : 0.84);
  queue.push(shot);
  renderCamStrip();
}

// ---------- Google Drive Sync ----------
function updateDriveStatusLabels(settings = getSettings()) {
  const txt = settings.lastDriveSync
    ? `${t("driveSynced")} ${new Date(settings.lastDriveSync).toLocaleString(getLocale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`
    : settings.googleClientId
      ? t("driveReady")
      : t("driveNotLinked");
  const w = document.getElementById("driveSyncStatusWeek");
  const st = document.getElementById("driveSyncStatusSettings");
  const top = document.getElementById("driveSyncStatusTop");
  if (w) w.textContent = txt;
  if (st) st.textContent = txt;
  if (top) top.textContent = txt;
  updateTodaySyncButton(settings);
}

async function runDriveSync() {
  const s = getSettings();
  if (!s.googleClientId) {
    switchTab("settings");
    document.getElementById("accDrive").open = true;
    showToast(t("addClientIdToast"));
    return;
  }
  const topBtn = document.getElementById("topDriveSyncBtn");
  const todayBtn = document.getElementById("todayQuickSyncBtn");
  const todayIco = todayBtn?.querySelector("svg");
  if (topBtn) topBtn.disabled = true;
  if (todayBtn) todayBtn.disabled = true;
  if (todayIco) todayIco.classList.add("spin");
  showToast(t("syncingDrive"));

  try {
    const res = await syncWithGoogleDrive({
      clientId: s.googleClientId,
      getLocalState: getSyncSnapshot,
      applyMergedState: applySyncedState,
    });
    const updatedSettings = getSettings();
    applyTheme(updatedSettings.theme, updatedSettings);
    updateDriveStatusLabels(updatedSettings);
    renderToday();
    if (state.activeTab === "recipes") renderRecipesTab();
    if (state.activeTab === "week") renderWeekTab();
    if (state.activeTab === "settings") renderSettingsTab();
    const recNote = res.recipeCount ? t("syncRecSuffix", { n: res.recipeCount }) : "";
    showToast(t("syncDone", { meals: res.mealCount, rec: recNote }));
  } catch (err) {
    logAppError("drive-sync", err, { context: "runDriveSync" });
    showToast(err.message || t("syncFailed"));
  } finally {
    if (topBtn) topBtn.disabled = false;
    if (todayBtn) todayBtn.disabled = false;
    if (todayIco) todayIco.classList.remove("spin");
  }
}

// ---------- Calendar Modal ----------
async function openCalendar() {
  const [y, m] = state.selectedDate.split("-").map(Number);
  state.calYear = y;
  state.calMonth = m - 1;
  document.getElementById("calendarModal").classList.remove("hidden");
  await renderCalendar();
}

function closeCalendar() {
  document.getElementById("calendarModal").classList.add("hidden");
}

async function renderCalendar() {
  const [meals, dayModes] = await Promise.all([getAllMeals(), getAllDayModes()]);
  const loggedDays = new Set(meals.map((m) => m.dateKey));

  const firstOfMonth = new Date(state.calYear, state.calMonth, 1);
  document.getElementById("calMonthLabel").textContent =
    firstOfMonth.toLocaleDateString(getLocale(), { month: "long", year: "numeric" });

  const startOffset = (firstOfMonth.getDay() + 6) % 7;
  const gridStart = new Date(state.calYear, state.calMonth, 1 - startOffset);
  const daysInMonth = new Date(state.calYear, state.calMonth + 1, 0).getDate();
  const totalCells = startOffset + daysInMonth > 35 ? 42 : 35;

  const todayKey = toDateKey(new Date());
  let html = "";
  for (let i = 0; i < totalCells; i++) {
    const dt = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    const dk = toDateKey(dt);
    const isOther = dt.getMonth() !== state.calMonth;
    const isToday = dk === todayKey;
    const isSelected = dk === state.selectedDate;
    const hasLog = loggedDays.has(dk);
    const isTrain = dayModes[dk] === "training";

    const cls = [
      "cal-day",
      isOther ? "is-other-month" : "",
      isToday ? "is-today" : "",
      isSelected ? "is-selected" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const dots =
      hasLog || isTrain
        ? `<span class="cal-day-dots">${hasLog ? '<i class="dot dot-logged"></i>' : ""}${isTrain ? '<i class="dot dot-train"></i>' : ""}</span>`
        : `<span class="cal-day-dots"></span>`;

    html += `<button type="button" class="${cls}" data-cal-date="${dk}"><span>${dt.getDate()}</span>${dots}</button>`;
  }

  document.getElementById("calGrid").innerHTML = html;
}

// ---------- Pull-and-Hold Swipe Delete & Inline Undo ----------
const pendingInlineDeletes = new Set();

async function flushPendingInlineDeletes() {
  if (pendingInlineDeletes.size === 0) return;
  const entries = [...pendingInlineDeletes];
  for (const entry of entries) {
    await entry.commitNow();
  }
}

async function resolveSwipeTarget(wrapEl) {
  const type = wrapEl?.dataset?.swipeType;
  if (!type) return null;

  if (type === "meal") {
    const meals = await getMealsByDate(state.selectedDate);
    const meal = meals.find((m) => m.id === wrapEl.dataset.swipeId);
    if (!meal) return null;
    return {
      label: meal.title,
      commitData: async () => {
        await deleteMeal(meal.id);
      },
      rerender: async () => {
        await renderToday();
      },
    };
  }

  if (type === "recipe") {
    const recipes = await getRecipes();
    const rec = recipes.find((r) => r.id === wrapEl.dataset.swipeId);
    if (!rec) return null;
    return {
      label: rec.title,
      commitData: async () => {
        await deleteRecipe(rec.id);
      },
      rerender: async () => {
        await renderRecipesTab();
        await renderLogRecipeStrip();
      },
    };
  }

  const idx = Number(wrapEl.dataset.swipeIdx);
  if (Number.isNaN(idx)) return null;

  if (type === "scan") {
    const b = getBucketById(wrapEl.dataset.swipeBucket);
    const item = b.scannedProducts[idx];
    if (!item) return null;
    return {
      label: item.name,
      commitData: () => {
        const curIdx = b.scannedProducts.indexOf(item);
        if (curIdx !== -1) b.scannedProducts.splice(curIdx, 1);
      },
      rerender: () => {
        renderBuckets();
      },
    };
  }

  if (type === "weighed") {
    const b = getBucketById(wrapEl.dataset.swipeBucket);
    const item = b.weighedItems[idx];
    if (!item) return null;
    return {
      label: item.name,
      commitData: () => {
        const curIdx = b.weighedItems.indexOf(item);
        if (curIdx !== -1) b.weighedItems.splice(curIdx, 1);
      },
      rerender: () => {
        renderBuckets();
      },
    };
  }

  if (type === "review-item" && state.reviewItems) {
    const item = state.reviewItems[idx];
    if (!item) return null;
    return {
      label: item.name,
      commitData: () => {
        if (!state.reviewItems) return;
        const curIdx = state.reviewItems.indexOf(item);
        if (curIdx !== -1) state.reviewItems.splice(curIdx, 1);
      },
      rerender: () => {
        renderReviewCard();
      },
    };
  }

  if (type === "recipe-item" && state.recipeDraft?.items) {
    const item = state.recipeDraft.items[idx];
    if (!item) return null;
    return {
      label: item.name,
      commitData: () => {
        if (!state.recipeDraft?.items) return;
        const curIdx = state.recipeDraft.items.indexOf(item);
        if (curIdx !== -1) {
          state.recipeDraft.items.splice(curIdx, 1);
          persistRecipeDraft();
        }
      },
      rerender: () => {
        renderRecipeItemsList();
      },
    };
  }

  return null;
}

async function triggerInlineUndoDelete(wrapEl) {
  if (!wrapEl || wrapEl.dataset.pendingDelete === "1") return;
  const target = await resolveSwipeTarget(wrapEl);
  if (!target) return;

  wrapEl.dataset.pendingDelete = "1";
  const prevHeight = Math.round(wrapEl.getBoundingClientRect().height);
  const fg = wrapEl.querySelector(":scope > .swipe-fg");
  const bg = wrapEl.querySelector(":scope > .swipe-bg");

  wrapEl.classList.remove("is-holding", "is-swiping");
  wrapEl.classList.add("is-removing");
  if (fg) fg.style.transform = "translateX(-106%)";

  await new Promise((r) => setTimeout(r, 160));
  if (!wrapEl.isConnected) {
    await target.commitData();
    return;
  }

  const slot = document.createElement("div");
  slot.className = "swipe-undo-slot";
  if (prevHeight > 0) slot.style.minHeight = `${prevHeight}px`;
  slot.innerHTML = `
    <span class="swipe-undo-text">${escapeHtml(t("removedLabel"))} · ${escapeHtml(target.label)}</span>
    <button type="button" class="swipe-undo-btn">${escapeHtml(t("undoBtn"))}</button>
    <span class="swipe-undo-progress"></span>
  `;

  wrapEl.classList.remove("is-removing");
  wrapEl.classList.add("is-undoing");
  if (bg) bg.style.display = "none";
  if (fg) fg.style.display = "none";
  wrapEl.appendChild(slot);

  let settled = false;
  let undoTimer = null;

  const entry = {
    async commitNow() {
      if (settled) return;
      settled = true;
      clearTimeout(undoTimer);
      pendingInlineDeletes.delete(entry);
      if (wrapEl.isConnected) {
        wrapEl.style.maxHeight = `${wrapEl.offsetHeight}px`;
        requestAnimationFrame(() => {
          wrapEl.classList.add("is-collapsing");
          wrapEl.style.maxHeight = "0px";
        });
        await new Promise((r) => setTimeout(r, 190));
      }
      await target.commitData();
      if (pendingInlineDeletes.size === 0) {
        await target.rerender();
      } else if (wrapEl.isConnected) {
        wrapEl.remove();
      }
    },
    cancel() {
      if (settled) return;
      settled = true;
      clearTimeout(undoTimer);
      pendingInlineDeletes.delete(entry);
      delete wrapEl.dataset.pendingDelete;
      slot.remove();
      wrapEl.classList.remove("is-undoing", "is-removing", "is-holding", "is-swiping");
      if (bg) {
        bg.style.display = "";
        const lbl = bg.querySelector(".swipe-bg-label");
        if (lbl) lbl.textContent = t("swipePullHold");
      }
      if (fg) {
        fg.style.display = "";
        fg.style.transform = "";
      }
    },
  };

  pendingInlineDeletes.add(entry);
  slot.querySelector(".swipe-undo-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    entry.cancel();
  });

  undoTimer = setTimeout(() => {
    entry.commitNow();
  }, 4500);
}

let swipeSuppressUntil = 0;
function initSwipeToDelete() {
  let drag = null;

  document.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    const wrap = e.target.closest(".swipe-wrap");
    if (!wrap || wrap.dataset.pendingDelete === "1") return;
    const tag = e.target.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
    const fg = wrap.querySelector(":scope > .swipe-fg");
    if (!fg) return;
    drag = {
      wrap,
      fg,
      startX: e.touches[0].clientX,
      startY: e.touches[0].clientY,
      dx: 0,
      locked: null, // null | "h" | "v"
      readyToDelete: false,
    };
  }, { passive: true });

  document.addEventListener("touchmove", (e) => {
    if (!drag || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - drag.startX;
    const dy = e.touches[0].clientY - drag.startY;

    if (drag.locked === null) {
      if (Math.abs(dy) > 8 && Math.abs(dy) >= Math.abs(dx)) {
        drag.locked = "v";
        drag = null;
        return;
      }
      if (dx < -10 && Math.abs(dx) > Math.abs(dy) * 1.35) {
        drag.locked = "h";
        drag.wrap.classList.add("is-swiping");
      }
    }

    if (drag && drag.locked === "h") {
      const w = drag.wrap.offsetWidth || 300;
      const clamped = Math.min(0, Math.max(-Math.round(w * 0.92), dx));
      drag.dx = clamped;
      drag.fg.style.transform = `translateX(${clamped}px)`;
      const threshold = Math.round(w * 0.60);
      const isReady = -clamped >= threshold;

      if (isReady !== drag.readyToDelete) {
        drag.readyToDelete = isReady;
        drag.wrap.classList.toggle("is-holding", isReady);
        const lbl = drag.wrap.querySelector(":scope > .swipe-bg .swipe-bg-label");
        if (lbl) lbl.textContent = isReady ? t("swipeReleaseDelete") : t("swipePullHold");
        if (isReady) {
          try { navigator.vibrate?.(12); } catch {}
        }
      }

      e.preventDefault();
    }
  }, { passive: false });

  const endSwipe = (cancelled = false) => {
    if (!drag) return;
    const cur = drag;
    drag = null;
    cur.wrap.classList.remove("is-swiping", "is-holding");
    const lbl = cur.wrap.querySelector(":scope > .swipe-bg .swipe-bg-label");
    if (lbl) lbl.textContent = t("swipePullHold");

    if (!cancelled && cur.locked === "h" && cur.readyToDelete) {
      swipeSuppressUntil = Date.now() + 300;
      triggerInlineUndoDelete(cur.wrap);
      return;
    }

    if (cur.locked === "h") {
      swipeSuppressUntil = Date.now() + 200;
    }
    cur.fg.style.transform = "";
  };

  document.addEventListener("touchend", () => endSwipe(false), { passive: true });
  document.addEventListener("touchcancel", () => endSwipe(true), { passive: true });

  document.addEventListener("click", (e) => {
    if (Date.now() < swipeSuppressUntil) {
      e.stopPropagation();
      e.preventDefault();
    }
  }, true);
}

// ---------- Wire Events ----------
function initEvents() {
  document.addEventListener("gesturestart", (e) => e.preventDefault(), { passive: false });
  document.addEventListener("gesturechange", (e) => e.preventDefault(), { passive: false });
  initSwipeToDelete();

  document.getElementById("toastUndoBtn").addEventListener("click", async () => {
    const fn = pendingUndoFn;
    pendingUndoFn = null;
    clearTimeout(toastTimer);
    document.getElementById("toastBox").classList.add("hidden");
    if (fn) {
      await fn();
      showToast(t("restoredToast"), { duration: 1800 });
    }
  });

  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const targetTab = btn.dataset.nav;
      if (targetTab === "log") {
        const alreadyLog = state.activeTab === "log";
        const hasDraft =
          Boolean(state.editingMealId) ||
          (Array.isArray(state.reviewItems) && state.reviewItems.length > 0) ||
          hasAnyBucketContent();
        await switchTab("log");
        if (alreadyLog || !hasDraft) {
          openCameraModal("bucket");
        }
        return;
      }
      switchTab(targetTab);
    });
  });

  document.getElementById("todayQuickSyncBtn")?.addEventListener("click", runDriveSync);
  document.getElementById("coachRefreshBtn")?.addEventListener("click", runDailyCoach);

  ["modeRestBtn", "modeTrainBtn"].forEach((id) => {
    document.getElementById(id).addEventListener("click", async (e) => {
      const mode = e.currentTarget.dataset.mode;
      await setDayMode(state.selectedDate, mode);
      state.dayMode = mode;
      renderToday();
    });
  });

  document.getElementById("prevDayBtn").addEventListener("click", () => {
    state.selectedDate = addDays(state.selectedDate, -1);
    renderToday();
  });
  document.getElementById("backToTodayBtn")?.addEventListener("click", () => {
    state.selectedDate = toDateKey(new Date());
    renderToday();
  });
  document.getElementById("logSwitchTodayBtn")?.addEventListener("click", () => {
    state.selectedDate = toDateKey(new Date());
    renderLogTab();
    renderToday();
  });
  document.getElementById("nextDayBtn").addEventListener("click", () => {
    state.selectedDate = addDays(state.selectedDate, 1);
    renderToday();
  });
  document.getElementById("todayDateLabel").addEventListener("click", openCalendar);
  document.getElementById("energyInfoBtn")?.addEventListener("click", () => {
    document.getElementById("energyInfoModal")?.classList.remove("hidden");
  });
  document.getElementById("energyInfoCloseBtn")?.addEventListener("click", () => {
    document.getElementById("energyInfoModal")?.classList.add("hidden");
  });
  document.getElementById("energyInfoModal")?.addEventListener("click", (e) => {
    if (e.target.id === "energyInfoModal") {
      e.currentTarget.classList.add("hidden");
    }
  });

  document.getElementById("calCloseBtn").addEventListener("click", closeCalendar);
  document.getElementById("calendarModal").addEventListener("click", (e) => {
    if (e.target.id === "calendarModal") closeCalendar();
  });
  document.getElementById("calPrevMonthBtn").addEventListener("click", () => {
    state.calMonth -= 1;
    if (state.calMonth < 0) {
      state.calMonth = 11;
      state.calYear -= 1;
    }
    renderCalendar();
  });
  document.getElementById("calNextMonthBtn").addEventListener("click", () => {
    state.calMonth += 1;
    if (state.calMonth > 11) {
      state.calMonth = 0;
      state.calYear += 1;
    }
    renderCalendar();
  });
  document.getElementById("calJumpTodayBtn").addEventListener("click", () => {
    state.selectedDate = toDateKey(new Date());
    closeCalendar();
    renderToday();
  });
  document.getElementById("calGrid").addEventListener("click", (e) => {
    const cell = e.target.closest("[data-cal-date]");
    if (!cell) return;
    state.selectedDate = cell.dataset.calDate;
    closeCalendar();
    renderToday();
  });

  document.getElementById("healthBurnPill")?.addEventListener("click", () => {
    switchTab("settings");
    const acc = document.getElementById("accAppleHealth");
    if (acc) {
      acc.open = true;
      setTimeout(() => acc.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
    }
  });

  // Expandable quiet meal cards & actions
  document.getElementById("todayMealsList").addEventListener("click", async (e) => {
    const actionBtn = e.target.closest("[data-action]");
    if (actionBtn) {
      const id = actionBtn.dataset.id;
      const action = actionBtn.dataset.action;
      const meals = await getMealsByDate(state.selectedDate);
      const meal = meals.find((m) => m.id === id);
      if (!meal) return;

      if (action === "del") {
        const wrap = actionBtn.closest(".swipe-wrap");
        if (wrap) await triggerInlineUndoDelete(wrap);
      } else if (action === "copy") {
        const now = new Date();
        const todayKey = toDateKey(now);
        const copy = {
          id: uid(),
          dateKey: todayKey,
          createdAt: Date.now(),
          timeStr: now.toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" }),
          mealType: meal.mealType || guessMealTypeByHour(),
          title: meal.title,
          items: structuredClone(meal.items || []),
          totals: structuredClone(meal.totals),
          thumbnails: structuredClone(meal.thumbnails || []),
        };
        await saveMeal(copy);
        state.selectedDate = todayKey;
        await renderToday();
        showToast(t("copiedToTodayToast", { title: meal.title }));
      } else if (action === "fav") {
        await saveFavorite({
          id: uid(),
          title: meal.title,
          items: structuredClone(meal.items || []),
          totals: structuredClone(meal.totals),
          thumbnails: meal.thumbnails || [],
          useCount: 1,
        });
        renderToday();
        showToast(t("favSaved"));
      } else if (action === "edit") {
        state.editingMealId = meal.id;
        state.editingMealCreatedAt = meal.createdAt;
        state.mealTimeOverride = normalizeTimeStrToHHMM(meal.timeStr, meal.createdAt);
        state.mealType = meal.mealType || guessMealTypeByHour();
        state.mealThumbnails = [...(meal.thumbnails || [])];
        const b = createBucket(1);
        state.buckets = [b];
        state.activeBucketId = b.id;
        state.reviewItems = attachBase(structuredClone(meal.items || []));
        state.reviewScaleSummary = t("editingSavedMeal");
        state.reviewConfidence = "sparad";
        document.getElementById("reviewMealTitle").value = meal.title;
        switchTab("log");
      }
      return;
    }

    const summaryRow = e.target.closest("[data-toggle-meal]");
    if (summaryRow) {
      const clickedCard = summaryRow.closest(".meal-card");
      if (!clickedCard) return;
      const willOpen = !clickedCard.classList.contains("is-expanded");
      document.querySelectorAll("#todayMealsList .meal-card.is-expanded").forEach((el) => {
        if (el !== clickedCard) el.classList.remove("is-expanded");
      });
      clickedCard.classList.toggle("is-expanded", willOpen);
      if (willOpen) {
        requestAnimationFrame(() => {
          const rect = clickedCard.getBoundingClientRect();
          const navH = document.querySelector(".bottom-nav")?.offsetHeight || 64;
          const maxBottom = window.innerHeight - navH - 14;
          if (rect.bottom > maxBottom) {
            const shift = Math.min(rect.bottom - maxBottom, Math.max(0, rect.top - 16));
            if (shift > 0) window.scrollBy({ top: shift, behavior: "smooth" });
          } else if (rect.top < 14) {
            window.scrollBy({ top: rect.top - 14, behavior: "smooth" });
          }
        });
      }
    }
  });

  // Log tab controls
  document.getElementById("goSettingsBannerBtn").addEventListener("click", () => switchTab("settings"));
  document.getElementById("cancelEditBtn").addEventListener("click", () => {
    resetLogDraft();
    renderLogTab();
  });

  document.getElementById("mealTypePills").addEventListener("click", (e) => {
    const pill = e.target.closest(".type-pill");
    if (!pill) return;
    state.mealType = pill.dataset.type;
    renderLogTab();
  });

  // Quick Recipes in Logga + Compact Meal Bar + Picker Modal
  document.getElementById("openRecipePickerBtn").addEventListener("click", () => openRecipePicker("log"));
  document.getElementById("logCompactCamBtn")?.addEventListener("click", () => openCameraModal("bucket"));
  document.getElementById("logCompactScanBtn")?.addEventListener("click", () => {
    unlockScanAudio();
    openBarcodeModal("bucket");
  });
  document.getElementById("logCompactRecipeBtn")?.addEventListener("click", () => openRecipePicker("review"));
  document.getElementById("saveAsFavBtn")?.addEventListener("click", (e) => {
    const chk = document.getElementById("saveAsFavCheck");
    if (!chk) return;
    chk.checked = !chk.checked;
    e.currentTarget.classList.toggle("is-active", chk.checked);
    e.currentTarget.setAttribute("aria-pressed", chk.checked ? "true" : "false");
  });
  document.getElementById("recipePickerCloseBtn").addEventListener("click", closeRecipePicker);
  document.getElementById("recipePickerModal").addEventListener("click", (e) => {
    if (e.target.id === "recipePickerModal") closeRecipePicker();
  });
  document.getElementById("recipePickerList").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-pick-recipe]");
    if (!btn) return;
    const recipes = await getRecipes();
    const rec = recipes.find((r) => r.id === btn.dataset.pickRecipe);
    closeRecipePicker();
    if (rec) openRecipeLogModal(rec, state.recipePickerTarget || "log");
  });

  document.getElementById("logRecipeStrip").addEventListener("click", async (e) => {
    const chip = e.target.closest("[data-quick-recipe]");
    if (!chip) return;
    const recipes = await getRecipes();
    const rec = recipes.find((r) => r.id === chip.dataset.quickRecipe);
    if (rec) openRecipeLogModal(rec, "log");
  });

  // Top primary quick action in Logga
  document.getElementById("logCameraBtn").addEventListener("click", () => {
    openCameraModal("bucket");
  });

  async function handleQuickAiTextOrAnalyze() {
    if (hasAnyBucketContent()) {
      await runAiAnalysis(false);
      return;
    }
    const inp = document.getElementById("aiInstructionInput");
    const text = inp?.value.trim() || "";
    if (!text) {
      showToast(t("needMealInputToast"));
      return;
    }
    const settings = getSettings();
    if (!settings.apiKey) {
      switchTab("settings");
      showToast(t("addApiKeyToast"));
      return;
    }
    const btn = document.getElementById("aiQuickTextBtn");
    const btnLbl = document.getElementById("aiQuickBtnLabel");
    const btnIco = document.getElementById("aiQuickBtnIco");
    const quickSpin = document.getElementById("aiQuickSpinner");
    activeAiAbortController = new AbortController();
    btn.disabled = true;
    btn.classList.add("btn-working");
    btnIco?.classList.add("hidden");
    quickSpin?.classList.remove("hidden");
    inp.disabled = true;
    if (btnLbl) btnLbl.textContent = t("aiWorkingBtn");
    try {
      const items = await analyzeRecipeIngredients({
        apiKey: settings.apiKey,
        model: settings.model,
        text,
        images: [],
        aiProfile: settings.aiProfile || "",
        lang: getActiveLang(),
        signal: activeAiAbortController.signal,
      });
      if (!items || items.length === 0) {
        showToast(t("noIngredientsFound"));
        return;
      }
      addItemsToLiveMeal(items, {
        scaleSummary: t("aiAddedItemsToast", { n: items.length }),
        confidence: "medel",
      });
      inp.value = "";
      showToast(t("aiAddedItemsToast", { n: items.length }));
      document.getElementById("reviewCard").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      if (err?.name === "AbortError") {
        showToast(t("aiCancelledToast"));
      } else {
        logAppError("ai-quick-text", err, { context: text });
        showToast(err.message || t("aiFailed"));
      }
    } finally {
      activeAiAbortController = null;
      btn.disabled = false;
      btn.classList.remove("btn-working");
      quickSpin?.classList.add("hidden");
      btnIco?.classList.remove("hidden");
      inp.disabled = false;
      if (btnLbl) btnLbl.textContent = t("aiQuickAddBtn");
    }
  }

  document.getElementById("aiQuickTextBtn").addEventListener("click", handleQuickAiTextOrAnalyze);
  document.getElementById("aiInstructionInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleQuickAiTextOrAnalyze();
    }
  });

  document.getElementById("camCloseBtn").addEventListener("click", () => closeCameraModal(false));
  document.getElementById("camDoneBtn").addEventListener("click", () => closeCameraModal(true));
  document.getElementById("camShutterBtn").addEventListener("click", takeCameraShot);
  document.getElementById("camTorchBtn")?.addEventListener("click", async (e) => {
    const track = camStream?.getVideoTracks?.()[0];
    if (!track?.applyConstraints) return;
    try {
      camTorchOn = !camTorchOn;
      await track.applyConstraints({ advanced: [{ torch: camTorchOn }] });
      e.currentTarget.classList.toggle("is-on", camTorchOn);
    } catch {
      camTorchOn = false;
    }
  });
  document.getElementById("camModeDock")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-cam-mode]");
    if (!btn) return;
    const mode = btn.dataset.camMode;
    if (mode === "favorites") {
      state.camFavoritesOpen = !state.camFavoritesOpen;
      const ov = document.getElementById("camFavoritesOverlay");
      ov?.classList.toggle("hidden", !state.camFavoritesOpen);
      if (state.camFavoritesOpen) await renderCameraFavoritesOverlay();
      syncCamModePills();
      return;
    }
    state.camFavoritesOpen = false;
    document.getElementById("camFavoritesOverlay")?.classList.add("hidden");
    if (mode === "food") {
      getActiveBucket().picadeliMode = false;
      syncCamModePills();
    } else if (mode === "picadeli") {
      getActiveBucket().picadeliMode = true;
      syncCamModePills();
    } else if (mode === "barcode") {
      await closeCameraModal(false);
      await openBarcodeModal("bucket", state.activeBucketId);
    } else if (mode === "gallery") {
      document.getElementById("logGalleryInput").click();
      closeCameraModal(false);
    }
  });
  document.getElementById("camFavsCloseBtn")?.addEventListener("click", () => {
    state.camFavoritesOpen = false;
    document.getElementById("camFavoritesOverlay")?.classList.add("hidden");
    syncCamModePills();
  });
  document.getElementById("camFavoritesList")?.addEventListener("click", async (e) => {
    const logBtn = e.target.closest("[data-cam-fav-log]");
    if (logBtn) {
      const favs = await getFavorites();
      const fav = favs.find((f) => f.id === logBtn.dataset.camFavLog);
      if (!fav) return;
      const now = new Date();
      const meal = {
        id: uid(),
        dateKey: state.selectedDate,
        createdAt: Date.now(),
        timeStr: now.toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" }),
        mealType: state.mealType || guessMealTypeByHour(),
        title: fav.title,
        items: structuredClone(fav.items || []),
        totals: structuredClone(fav.totals || { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 }),
        thumbnails: fav.thumbnails || [],
      };
      await saveMeal(meal);
      await saveFavorite({ ...fav, useCount: (fav.useCount || 0) + 1 });
      await closeCameraModal(false);
      switchTab("today");
      showToast(t("loggedItem", { title: fav.title }));
      return;
    }
    const pickBtn = e.target.closest("[data-cam-fav-add]");
    if (!pickBtn) return;
    const favs = await getFavorites();
    const fav = favs.find((f) => f.id === pickBtn.dataset.camFavAdd);
    if (!fav) return;
    addItemsToLiveMeal(structuredClone(fav.items || []), {
      titleHint: fav.title,
      scaleSummary: t("favBtn"),
      confidence: t("confidenceHigh"),
      thumbUrl: fav.thumbnails?.[0] || "",
    });
    await saveFavorite({ ...fav, useCount: (fav.useCount || 0) + 1 });
    await closeCameraModal(false);
    switchTab("log");
    showToast(t("addedItemToast", { name: fav.title }));
  });
  document.getElementById("cameraModal").addEventListener("click", (e) => {
    if (e.target.id === "cameraModal") closeCameraModal(false);
  });

  document.getElementById("cameraInput").addEventListener("change", async (e) => {
    const target = state.cameraTarget || "bucket";
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (target === "product-ai") {
      if (!Array.isArray(state.productAiImages)) state.productAiImages = [];
      for (const file of files.slice(0, Math.max(0, MAX_BUCKET_PHOTOS - state.productAiImages.length))) {
        try {
          const [compressed, thumbUrl] = await Promise.all([
            compressImage(file, 1280, 0.82),
            createThumbnail(file, 220, 0.65),
          ]);
          state.productAiImages.push({ ...compressed, thumbUrl });
        } catch {
          showToast(t("errorWord"));
        }
      }
      await closeCameraModal(state.productAiImages.length > 0);
      return;
    }
    await handleImageFiles(files, target, state.activeBucketId);
    await closeCameraModal(target === "recipe");
  });
  document.getElementById("logGalleryInput").addEventListener("change", (e) => {
    handleImageFiles(e.target.files, "bucket", state.activeBucketId);
    e.target.value = "";
  });

  // Weighing Buckets (Omgångar) delegated controls
  document.getElementById("addBucketBtn").addEventListener("click", () => {
    const nb = createBucket(state.buckets.length + 1);
    state.buckets.push(nb);
    state.activeBucketId = nb.id;
    renderBuckets();
  });

  const bucketsEl = document.getElementById("logBucketsList");
  bucketsEl.addEventListener("change", (e) => {
    const tareId = e.target.dataset.bucketTare;
    if (tareId) {
      const b = getBucketById(tareId);
      b.plateTared = e.target.checked;
      const row = e.target.closest(".tare-row");
      row?.classList.toggle("is-untared", !b.plateTared);
      const hint = row?.querySelector(".tare-hint");
      if (hint) hint.textContent = b.plateTared ? t("taredHint") : t("untaredHint");
      return;
    }

    const picadeliId = e.target.dataset.bucketPicadeli;
    if (picadeliId) {
      const b = getBucketById(picadeliId);
      b.picadeliMode = e.target.checked;
      const row = e.target.closest(".picadeli-toggle-row");
      row?.classList.toggle("is-picadeli", b.picadeliMode);
      return;
    }

    const bid = e.target.dataset.bucketId;
    if (e.target.dataset.scanUnit !== undefined && bid) {
      const b = getBucketById(bid);
      const sp = b.scannedProducts[Number(e.target.dataset.scanUnit)];
      if (sp) {
        const nextUnit = e.target.value;
        sp.amountMode = nextUnit;
        if (nextUnit === "g" && sp.amountValue === "1") sp.amountValue = String(sp.defaultGrams || 100);
        else if (nextUnit !== "g" && !sp.amountValue) sp.amountValue = "1";
        recordRecentBarcode(sp, {
          amountMode: sp.amountMode,
          amountValue: sp.amountValue || "1",
          mealType: state.mealType,
        });
        renderBuckets();
        renderLogScannedStrip();
      }
      return;
    }

    if (e.target.dataset.weighedUnit !== undefined && bid) {
      const b = getBucketById(bid);
      const wi = b.weighedItems[Number(e.target.dataset.weighedUnit)];
      if (wi) wi.unit = e.target.value;
      return;
    }

    if (e.target.dataset.draftUnit !== undefined) {
      const b = getBucketById(e.target.dataset.draftUnit);
      const nextUnit = e.target.value;
      b.draftUnit = nextUnit;
      if (nextUnit === "g" && b.draftAmount === "1") b.draftAmount = "";
      else if (nextUnit !== "g" && !b.draftAmount) b.draftAmount = "1";
      renderBuckets();
    }
  });

  bucketsEl.addEventListener("input", (e) => {
    const bid = e.target.dataset.bucketId;
    if (e.target.dataset.scanVal !== undefined && bid) {
      const idx = Number(e.target.dataset.scanVal);
      const b = getBucketById(bid);
      const sp = b.scannedProducts[idx];
      if (sp) {
        sp.amountValue = e.target.value;
        if (Number(e.target.value) > 0) {
          recordRecentBarcode(sp, {
            amountMode: sp.amountMode || "pkt",
            amountValue: e.target.value,
            mealType: state.mealType,
          });
        }
        const hintEl = bucketsEl.querySelector(`[data-scan-hint="${bid}:${idx}"]`);
        if (hintEl) hintEl.innerHTML = formatScannedHint(sp);
        updateLogActionsVisibility();
      }
      return;
    }
    if (e.target.dataset.weighedVal !== undefined && bid) {
      const b = getBucketById(bid);
      const wi = b.weighedItems[Number(e.target.dataset.weighedVal)];
      if (wi) wi.amount = Math.max(0, Number(e.target.value) || 0);
      return;
    }
    if (e.target.dataset.draftName !== undefined) {
      getBucketById(e.target.dataset.draftName).draftName = e.target.value;
      updateLogActionsVisibility();
      return;
    }
    if (e.target.dataset.draftAmount !== undefined) {
      getBucketById(e.target.dataset.draftAmount).draftAmount = e.target.value;
    }
  });

  bucketsEl.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const bid = e.target.dataset.draftName || e.target.dataset.draftAmount;
    if (!bid) return;
    e.preventDefault();
    const b = getBucketById(bid);
    const nm = (b.draftName || "").trim();
    if (!nm) return;
    const unit = b.draftUnit || "pkt";
    const amt = Math.max(0, Number(b.draftAmount) || (unit === "g" ? 0 : 1));
    b.weighedItems.push({ id: uid(), name: nm, amount: amt, unit });
    b.draftName = "";
    b.draftAmount = unit === "g" ? "" : "1";
    renderBuckets();
  });

  bucketsEl.addEventListener("click", async (e) => {
    const rmImg = e.target.closest("[data-remove-img]");
    if (rmImg) {
      const b = getBucketById(rmImg.dataset.bucketId);
      b.images.splice(Number(rmImg.dataset.removeImg), 1);
      renderBuckets();
      return;
    }
    const rmScan = e.target.closest("[data-remove-scan]");
    if (rmScan) {
      const wrap = rmScan.closest(".swipe-wrap");
      if (wrap) await triggerInlineUndoDelete(wrap);
      return;
    }
    const rmWeighed = e.target.closest("[data-remove-weighed]");
    if (rmWeighed) {
      const wrap = rmWeighed.closest(".swipe-wrap");
      if (wrap) await triggerInlineUndoDelete(wrap);
      return;
    }

    const actBtn = e.target.closest("[data-bucket-action]");
    if (!actBtn) return;
    const action = actBtn.dataset.bucketAction;
    const bid = actBtn.dataset.bucketId;
    const b = getBucketById(bid);
    state.activeBucketId = b.id;

    if (action === "camera") {
      openCameraModal("bucket", b.id);
    } else if (action === "barcode") {
      unlockScanAudio();
      openBarcodeModal("bucket", b.id);
    } else if (action === "gallery") {
      document.getElementById("logGalleryInput").click();
    } else if (action === "add-weighed") {
      const nm = (b.draftName || "").trim();
      if (!nm) {
        showToast(t("enterFoodNameFirst"));
        return;
      }
      const unit = b.draftUnit || "pkt";
      const amt = Math.max(0, Number(b.draftAmount) || (unit === "g" ? 0 : 1));
      b.weighedItems.push({ id: uid(), name: nm, amount: amt, unit });
      b.draftName = "";
      b.draftAmount = unit === "g" ? "" : "1";
      renderBuckets();
    } else if (action === "clear-bucket") {
      b.images = [];
      b.scannedProducts = [];
      b.weighedItems = [];
      b.draftName = "";
      b.draftAmount = b.draftUnit === "g" ? "" : "1";
      renderBuckets();
    } else if (action === "remove-bucket") {
      if (state.buckets.length <= 1) return;
      state.buckets = state.buckets.filter((x) => x.id !== b.id);
      if (state.activeBucketId === b.id) state.activeBucketId = state.buckets[0].id;
      renderBuckets();
    }
  });

  // Barcode scanner controls
  document.getElementById("barcodeCloseBtn").addEventListener("click", closeBarcodeModal);
  document.getElementById("barcodeSnapAiBtn").addEventListener("click", snapBarcodeWithAi);
  document.getElementById("barcodePhotoProductBtn").addEventListener("click", () => {
    unlockScanAudio();
    const typedEan = document.getElementById("manualEanInput")?.value.trim() || "";
    openProductAiCamera({
      ean: typedEan,
      returnTarget: state.barcodeTarget || "bucket",
      bucketId: state.activeBucketId,
    });
  });
  document.getElementById("barcodeModal").addEventListener("click", (e) => {
    if (e.target.id === "barcodeModal") closeBarcodeModal();
  });
  document.getElementById("manualEanBtn").addEventListener("click", () => {
    const code = document.getElementById("manualEanInput").value.trim();
    if (!code) {
      showToast(t("enterEanFirst"));
      return;
    }
    handleEanDetected(code);
  });

  document.getElementById("recentBarcodesList").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-recent-ean]");
    if (!btn) return;
    const prod = getRecentBarcodes(getActiveLang()).find((p) => p.ean === btn.dataset.recentEan);
    if (!prod) return;
    await closeBarcodeModal();
    openBarcodeAmountModal(prod);
  });

  // 1-tap quick add from Meal-Type Scanned Strip directly into Din måltid
  document.getElementById("logScannedStrip").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-quick-scan-ean]");
    if (!chip) return;
    const prod = getRecentBarcodes(getActiveLang()).find((p) => p.ean === chip.dataset.quickScanEan);
    if (!prod) return;
    const amountMode = prod.lastAmountMode || "pkt";
    const amountValue = prod.lastAmountValue || "1";
    const grams =
      computeBarcodeAmountGrams({ prod, mode: amountMode, amount: amountValue }) ||
      prod.defaultGrams ||
      100;
    const item = productToItem(prod, grams);
    addItemsToLiveMeal([item], {
      titleHint: prod.name,
      scaleSummary: t("barcodeComputed"),
      confidence: t("confidenceHigh"),
      thumbUrl: prod.imageUrl || "",
    });
    recordRecentBarcode(prod, { amountMode, amountValue, mealType: state.mealType });
    renderLogScannedStrip();
    showToast(t("addedItemToast", { name: prod.name }));
  });

  // Post-scan Product Amount Picker Modal events
  function stepBarcodeAmount(deltaSign) {
    const ctx = state.barcodeAmountContext;
    if (!ctx) return;
    const step = ctx.mode === "g" ? 25 : ctx.mode === "pkt" ? 0.5 : 1;
    const min = ctx.mode === "g" ? 5 : ctx.mode === "pkt" ? 0.25 : 0.5;
    const cur = Number(ctx.amount) || 0;
    const next = Math.max(min, Math.round((cur + deltaSign * step) * 100) / 100);
    ctx.amount = String(next);
    document.getElementById("baAmountInput").value = ctx.amount;
    updateBarcodeAmountPreview();
  }

  document.getElementById("baCloseBtn").addEventListener("click", closeBarcodeAmountModal);
  document.getElementById("barcodeAmountModal").addEventListener("click", (e) => {
    if (e.target.id === "barcodeAmountModal") closeBarcodeAmountModal();
  });
  document.getElementById("baMinusBtn").addEventListener("click", () => stepBarcodeAmount(-1));
  document.getElementById("baPlusBtn").addEventListener("click", () => stepBarcodeAmount(1));
  document.getElementById("baModeSwitch").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-bamode]");
    const ctx = state.barcodeAmountContext;
    if (!btn || !ctx) return;
    const newMode = btn.dataset.bamode;
    if (newMode === ctx.mode) return;
    const prevGrams = computeBarcodeAmountGrams(ctx) || ctx.prod.defaultGrams || 100;
    ctx.mode = newMode;
    if (newMode === "g") {
      ctx.amount = String(Math.max(5, Math.round(prevGrams)));
    } else if (newMode === "pkt") {
      const pkg = ctx.prod.packageGrams || ctx.prod.defaultGrams;
      ctx.amount = pkg > 0 ? String(Math.max(0.25, Math.round((prevGrams / pkg) * 4) / 4)) : "1";
    } else {
      const pc = ctx.prod.pieceGrams;
      ctx.amount = pc > 0 ? String(Math.max(1, Math.round(prevGrams / pc))) : "1";
    }
    renderBarcodeAmountModal();
  });
  document.getElementById("baAmountInput").addEventListener("input", (e) => {
    if (!state.barcodeAmountContext) return;
    state.barcodeAmountContext.amount = e.target.value;
    updateBarcodeAmountPreview();
  });
  document.getElementById("baPresets").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-bapreset]");
    if (!chip || !state.barcodeAmountContext) return;
    state.barcodeAmountContext.amount = chip.dataset.bapreset;
    document.getElementById("baAmountInput").value = state.barcodeAmountContext.amount;
    updateBarcodeAmountPreview();
  });
  document.getElementById("confirmBarcodeAddBtn").addEventListener("click", () => commitBarcodeAmount("add"));
  document.getElementById("confirmBarcodeScanMoreBtn").addEventListener("click", () => commitBarcodeAmount("scan-more"));
  document.getElementById("confirmBarcodeLogNowBtn").addEventListener("click", () => commitBarcodeAmount("log-now"));
  document.getElementById("confirmBarcodeWeighAiBtn").addEventListener("click", () => commitBarcodeAmount("weigh-ai"));

  document.getElementById("analyzeBtn").addEventListener("click", () => runAiAnalysis(false));
  document.getElementById("analyzeReplaceBtn")?.addEventListener("click", () => runAiAnalysis(false, { replaceExisting: true }));
  document.getElementById("recalcBtn").addEventListener("click", () => runAiAnalysis(true));
  document.getElementById("cancelAiBtn")?.addEventListener("click", () => {
    activeAiAbortController?.abort();
  });

  const mealTimeEl = document.getElementById("mealTimeInput");
  if (mealTimeEl) {
    mealTimeEl.addEventListener("input", (e) => {
      state.mealTimeOverride = e.target.value || null;
    });
    mealTimeEl.addEventListener("change", (e) => {
      state.mealTimeOverride = e.target.value || null;
    });
  }

  document.getElementById("manualEntryBtn").addEventListener("click", () => {
    document.getElementById("reviewMealTitle").value = t("defaultFoodName");
    state.reviewScaleSummary = t("manualEntryLabel");
    state.reviewConfidence = t("confidenceManual");
    state.reviewItems = attachBase([
      { name: t("defaultFoodName"), grams: 100, kcal: 150, protein: 20, carbs: 10, fat: 3, fiber: 2, basis: "uppskattning" },
    ]);
    renderReviewCard();
    document.getElementById("reviewCard").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  document.getElementById("addItemRowBtn").addEventListener("click", () => {
    if (!state.reviewItems) state.reviewItems = [];
    state.reviewItems.push(
      ...attachBase([
        { name: t("newIngredientName"), grams: 100, kcal: 100, protein: 10, carbs: 10, fat: 2, fiber: 1, basis: "uppskattning" },
      ])
    );
    renderReviewCard();
  });

  // Compact Ingredient Editor: proportional gram scaling + inline summary + expandable macro drawer
  const reviewList = document.getElementById("reviewItemsList");
  reviewList.addEventListener("input", (e) => {
    handleItemEditorInput(state.reviewItems, e.target, ({ nameOnly }) => {
      if (!nameOnly) updateReviewTotalsOnly();
    });
  });

  reviewList.addEventListener("click", async (e) => {
    const scaleBtn = e.target.closest("[data-scale-item]");
    if (scaleBtn && state.reviewItems) {
      const idx = Number(scaleBtn.dataset.scaleItem);
      const factor = Number(scaleBtn.dataset.scaleFactor);
      const item = state.reviewItems[idx];
      if (item && factor > 0) {
        if (!item._base || !(item._base.grams > 0)) {
          item._base = {
            grams: Number(item.grams) || 100,
            kcal: Number(item.kcal) || 0,
            protein: Number(item.protein) || 0,
            carbs: Number(item.carbs) || 0,
            fat: Number(item.fat) || 0,
            fiber: Number(item.fiber) || 0,
          };
        }
        const rawG = (Number(item.grams) || 0) * factor;
        const nextG = rawG >= 10 ? Math.round(rawG) : round1(rawG);
        const ratio = nextG / item._base.grams;
        item.grams = nextG;
        item.kcal = Math.round(item._base.kcal * ratio);
        item.protein = round1(item._base.protein * ratio);
        item.carbs = round1(item._base.carbs * ratio);
        item.fat = round1(item._base.fat * ratio);
        item.fiber = round1(item._base.fiber * ratio);
        renderReviewCard();
      }
      return;
    }
    const toggleAdv = e.target.closest("[data-toggle-adv]");
    if (toggleAdv) {
      toggleAdv.closest(".item-editor")?.classList.toggle("is-open");
      return;
    }
    const del = e.target.closest("[data-del-item]");
    if (!del || !state.reviewItems) return;
    const wrap = del.closest(".swipe-wrap");
    if (wrap) await triggerInlineUndoDelete(wrap);
  });

  // Recipes & Storkok events
  document.getElementById("newRecipeBtn").addEventListener("click", () => openRecipeEditor());
  document.getElementById("resumeRecipeDraftBtn").addEventListener("click", () => {
    const draft = loadRecipeDraft();
    if (!draft) return;
    state.recipeDraft = { ...draft, items: attachBase(draft.items || []) };
    state.recipeView = "editor";
    renderRecipesTab();
  });
  document.getElementById("discardRecipeDraftBtn").addEventListener("click", () => {
    clearRecipeDraft();
    renderRecipesTab();
    showToast(t("draftDiscardedToast"));
  });
  document.getElementById("recipeBackBtn").addEventListener("click", async () => {
    await flushPendingInlineDeletes();
    state.recipeView = "list";
    renderRecipesTab();
  });
  document.getElementById("saveRecipeTopBtn").addEventListener("click", saveCurrentRecipe);
  document.getElementById("saveRecipeBtn").addEventListener("click", saveCurrentRecipe);

  ["recipeTitleInput", "recipeCookedWeightInput", "recipeServingsInput", "recipeNotesInput", "recipeDescInput", "recipeProsInput", "recipeConsInput"].forEach((id) => {
    document.getElementById(id).addEventListener("input", () => {
      if (!state.recipeDraft) return;
      state.recipeDraft.title = document.getElementById("recipeTitleInput").value;
      state.recipeDraft.cookedWeightGrams = document.getElementById("recipeCookedWeightInput").value;
      state.recipeDraft.servings = document.getElementById("recipeServingsInput").value;
      state.recipeDraft.notes = document.getElementById("recipeNotesInput").value;
      state.recipeDraft.description = document.getElementById("recipeDescInput").value;
      state.recipeDraft.healthPros = document.getElementById("recipeProsInput").value;
      state.recipeDraft.healthCons = document.getElementById("recipeConsInput").value;
      persistRecipeDraft();
      updateRecipeMetrics();
    });
  });

  document.getElementById("recipePhotoInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !state.recipeDraft) return;
    try {
      const thumb = await createThumbnail(file, 560, 0.78);
      state.recipeDraft.imageUrl = thumb;
      renderRecipePhotoPreview(thumb);
      persistRecipeDraft();
    } catch {
      showToast(t("errorWord"));
    }
  });

  document.getElementById("recipePhotoRemoveBtn").addEventListener("click", () => {
    if (!state.recipeDraft) return;
    state.recipeDraft.imageUrl = "";
    renderRecipePhotoPreview("");
    persistRecipeDraft();
  });

  document.getElementById("useRawWeightBtn").addEventListener("click", () => {
    if (!state.recipeDraft) return;
    const rawG = Math.round((state.recipeDraft.items || []).reduce((s, it) => s + (Number(it.grams) || 0), 0));
    state.recipeDraft.cookedWeightGrams = rawG;
    document.getElementById("recipeCookedWeightInput").value = rawG;
    persistRecipeDraft();
    updateRecipeMetrics();
  });

  document.getElementById("recipeCameraBtn").addEventListener("click", () => openCameraModal("recipe"));
  document.getElementById("recipeScanBtn").addEventListener("click", () => {
    unlockScanAudio();
    openBarcodeModal("recipe");
  });
  document.getElementById("recipeAddRowBtn").addEventListener("click", () => {
    if (!state.recipeDraft) openRecipeEditor();
    state.recipeDraft.items.push(
      ...attachBase([
        { name: t("newIngredientName"), grams: 100, kcal: 150, protein: 10, carbs: 15, fat: 4, fiber: 1, basis: "uppskattning" },
      ])
    );
    persistRecipeDraft();
    renderRecipeItemsList();
  });

  document.getElementById("recipeAiAddBtn").addEventListener("click", async () => {
    const inp = document.getElementById("recipeAiTextInput");
    const txt = inp.value.trim();
    if (!txt) {
      showToast(t("enterIngredientsFirst"));
      return;
    }
    const ok = await addRecipeIngredientsFromAi({ text: txt });
    if (ok) inp.value = "";
  });

  document.getElementById("recipeAiTextInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      document.getElementById("recipeAiAddBtn").click();
    }
  });

  const recipeItemsEl = document.getElementById("recipeItemsList");
  recipeItemsEl.addEventListener("input", (e) => {
    if (!state.recipeDraft) return;
    handleItemEditorInput(state.recipeDraft.items, e.target, () => {
      persistRecipeDraft();
      updateRecipeMetrics();
    });
  });
  recipeItemsEl.addEventListener("click", async (e) => {
    const toggleAdv = e.target.closest("[data-toggle-adv]");
    if (toggleAdv) {
      toggleAdv.closest(".item-editor")?.classList.toggle("is-open");
      return;
    }
    const del = e.target.closest("[data-del-item]");
    if (!del || !state.recipeDraft) return;
    const wrap = del.closest(".swipe-wrap");
    if (wrap) await triggerInlineUndoDelete(wrap);
  });

  document.getElementById("recipeCategoryChips")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-recipe-cat]");
    if (!btn) return;
    state.recipeCategoryFilter = btn.dataset.recipeCat || "all";
    renderRecipesTab();
  });

  document.getElementById("recipeSortSelect")?.addEventListener("change", (e) => {
    state.recipeSort = e.target.value || "recent";
    renderRecipesTab();
  });

  ["recipeViewCompactBtn", "recipeViewCardsBtn"].forEach((id) => {
    document.getElementById(id)?.addEventListener("click", (e) => {
      state.recipeViewMode = e.currentTarget.dataset.recipeView || "compact";
      renderRecipesTab();
    });
  });

  document.getElementById("recipeTagsPicker")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-recipe-tag]");
    if (!btn || !state.recipeDraft) return;
    const tag = btn.dataset.recipeTag;
    const cur = new Set(state.recipeDraft.categories || []);
    if (cur.has(tag)) cur.delete(tag);
    else cur.add(tag);
    state.recipeDraft.categories = [...cur];
    persistRecipeDraft();
    renderRecipeTagsPicker(state.recipeDraft.categories);
  });

  document.getElementById("recipeAiFillTextBtn")?.addEventListener("click", async () => {
    const d = state.recipeDraft;
    if (!d || !d.items || d.items.length === 0) {
      showToast(t("needIngredientToast"));
      return;
    }
    const s = getSettings();
    if (!s.apiKey) {
      switchTab("settings");
      showToast(t("addApiKeyToast"));
      return;
    }
    const btn = document.getElementById("recipeAiFillTextBtn");
    const lbl = document.getElementById("recipeAiFillTextLabel");
    const ico = btn?.querySelector("svg");
    btn.disabled = true;
    if (lbl) lbl.textContent = t("recipeAiFillingBtn");
    ico?.classList.add("spin");
    try {
      const cleanItems = d.items.map(({ _base, ...rest }) => rest);
      const totals = computeTotalsFromItems(cleanItems);
      const effG = getEffectiveRecipeWeight(d);
      const res = await generateRecipeDetails({
        apiKey: s.apiKey,
        model: s.model,
        title: document.getElementById("recipeTitleInput").value.trim(),
        items: cleanItems,
        totals,
        cookedWeightGrams: effG,
        servings: Number(document.getElementById("recipeServingsInput").value) || 4,
        lang: getActiveLang(),
      });
      if (!document.getElementById("recipeTitleInput").value.trim() && res.suggestedTitle) {
        document.getElementById("recipeTitleInput").value = res.suggestedTitle;
        d.title = res.suggestedTitle;
      }
      if (res.description) {
        document.getElementById("recipeDescInput").value = res.description;
        d.description = res.description;
      }
      if (res.healthPros) {
        document.getElementById("recipeProsInput").value = res.healthPros;
        d.healthPros = res.healthPros;
      }
      if (res.healthCons) {
        document.getElementById("recipeConsInput").value = res.healthCons;
        d.healthCons = res.healthCons;
      }
      if (!document.getElementById("recipeNotesInput").value.trim() && res.notes) {
        document.getElementById("recipeNotesInput").value = res.notes;
        d.notes = res.notes;
      }
      if ((!d.categories || d.categories.length === 0) && res.categories?.length) {
        d.categories = res.categories;
        renderRecipeTagsPicker(d.categories);
      }
      persistRecipeDraft();
      showToast(t("recipeAiFilledToast"));
    } catch (err) {
      logAppError("recipe-ai-text", err, { context: "generateRecipeDetails" });
      showToast(err.message || t("aiFailed"));
    } finally {
      btn.disabled = false;
      if (lbl) lbl.textContent = t("recipeAiFillBtn");
      ico?.classList.remove("spin");
    }
  });

  document.getElementById("recipesList").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-recipe-action]");
    if (btn) {
      const action = btn.dataset.recipeAction;
      const recipes = await getRecipes();
      const rec = recipes.find((r) => r.id === btn.dataset.id);
      if (!rec) return;

      if (action === "log") {
        openRecipeLogModal(rec, "direct");
      } else if (action === "edit") {
        openRecipeEditor(rec);
      } else if (action === "del") {
        const wrap = btn.closest(".swipe-wrap");
        if (wrap) await triggerInlineUndoDelete(wrap);
      }
      return;
    }

    const summary = e.target.closest("[data-toggle-recipe]");
    if (summary) {
      const card = summary.closest(".recipe-compact-row");
      if (!card) return;
      const willOpen = !card.classList.contains("is-expanded");
      document.querySelectorAll("#recipesList .recipe-compact-row.is-expanded").forEach((el) => {
        if (el !== card) el.classList.remove("is-expanded");
      });
      card.classList.toggle("is-expanded", willOpen);
      if (willOpen) {
        requestAnimationFrame(() => {
          const rect = card.getBoundingClientRect();
          const navH = document.querySelector(".bottom-nav")?.offsetHeight || 64;
          const maxBottom = window.innerHeight - navH - 14;
          if (rect.bottom > maxBottom) {
            const shift = Math.min(rect.bottom - maxBottom, Math.max(0, rect.top - 16));
            if (shift > 0) window.scrollBy({ top: shift, behavior: "smooth" });
          } else if (rect.top < 14) {
            window.scrollBy({ top: rect.top - 14, behavior: "smooth" });
          }
        });
      }
    }
  });

  // Portion logging modal events
  document.getElementById("recipeLogCloseBtn").addEventListener("click", closeRecipeLogModal);
  document.getElementById("recipeLogModal").addEventListener("click", (e) => {
    if (e.target.id === "recipeLogModal") closeRecipeLogModal();
  });
  document.getElementById("recipeLogMealTypes").addEventListener("click", (e) => {
    const pill = e.target.closest("[data-rl-type]");
    if (!pill || !state.recipeLogContext) return;
    state.recipeLogContext.mealType = pill.dataset.rlType;
    renderRecipeLogModal();
  });
  document.getElementById("recipeLogModeSwitch").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-rmode]");
    if (!btn || !state.recipeLogContext) return;
    const newMode = btn.dataset.rmode;
    if (newMode === state.recipeLogContext.mode) return;
    const frac = getRecipeLogFraction(state.recipeLogContext);
    const { recipe } = state.recipeLogContext;
    const effG = getEffectiveRecipeWeight(recipe) || 1000;
    const serv = Math.max(0.5, Number(recipe.servings) || 1);
    state.recipeLogContext.mode = newMode;
    if (newMode === "grams") state.recipeLogContext.amount = Math.max(10, Math.round(effG * frac));
    else if (newMode === "servings") state.recipeLogContext.amount = Math.max(0.25, round1(serv * frac));
    else state.recipeLogContext.amount = Math.max(1, round1(frac * 100));
    renderRecipeLogModal();
  });
  document.getElementById("recipeLogAmountInput").addEventListener("input", (e) => {
    if (!state.recipeLogContext) return;
    state.recipeLogContext.amount = e.target.value;
    updateRecipeLogPreview();
  });
  document.getElementById("recipeLogPresets").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-preset-val]");
    if (!chip || !state.recipeLogContext) return;
    state.recipeLogContext.amount = Number(chip.dataset.presetVal);
    document.getElementById("recipeLogAmountInput").value = state.recipeLogContext.amount;
    updateRecipeLogPreview();
  });
  document.getElementById("confirmRecipeLogBtn").addEventListener("click", async () => {
    const ctx = state.recipeLogContext;
    if (!ctx) return;
    const { frac, amountLbl, mealTotals, item } = buildPortionItemFromContext(ctx);
    if (frac <= 0) {
      showToast(t("amountGtZero"));
      return;
    }
    const { recipe, target, mealType } = ctx;

    await saveRecipe(
      { ...recipe, useCount: (recipe.useCount || 0) + 1, lastUsedAt: Date.now() },
      { preserveUpdatedAt: true }
    );

    if (target === "log") {
      addItemsToLiveMeal([item], {
        titleHint: item.name,
        scaleSummary: `${getLocalizedRecipeField(recipe, "title")} (${amountLbl})`,
        confidence: t("confidenceHigh"),
        thumbUrl: recipe.imageUrl || "",
      });
      closeRecipeLogModal();
      renderLogRecipeStrip();
      showToast(t("addedPortionLogToast", { title: item.name }));
      return;
    }

    if (target === "review") {
      if (!state.reviewItems) state.reviewItems = [];
      state.reviewItems.push(...attachBase([item]));
      closeRecipeLogModal();
      renderReviewCard();
      showToast(t("addedItemToast", { name: item.name }));
      return;
    }

    const now = new Date();
    const meal = {
      id: uid(),
      dateKey: state.selectedDate,
      createdAt: Date.now(),
      timeStr: now.toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" }),
      mealType,
      title: item.name,
      items: [item],
      totals: mealTotals,
      thumbnails: recipe.imageUrl ? [recipe.imageUrl] : [],
    };

    await saveMeal(meal);
    closeRecipeLogModal();
    switchTab("today");
    showToast(t("loggedRecipeToast", { amt: amountLbl, title: recipe.title }));
  });

  document.getElementById("stageRecipeToLogBtn").addEventListener("click", async () => {
    const ctx = state.recipeLogContext;
    if (!ctx) return;
    const { frac, amountLbl, item } = buildPortionItemFromContext(ctx);
    if (frac <= 0) {
      showToast(t("amountGtZero"));
      return;
    }
    const { recipe, mealType } = ctx;
    await saveRecipe(
      { ...recipe, useCount: (recipe.useCount || 0) + 1, lastUsedAt: Date.now() },
      { preserveUpdatedAt: true }
    );
    state.mealType = mealType;
    addItemsToLiveMeal([item], {
      titleHint: item.name,
      scaleSummary: `${getLocalizedRecipeField(recipe, "title")} (${amountLbl})`,
      confidence: t("confidenceHigh"),
      thumbUrl: recipe.imageUrl || "",
    });
    closeRecipeLogModal();
    switchTab("log");
    showToast(t("addedRecipeStageToast"));
  });

  document.getElementById("reviewMealTitle")?.addEventListener("input", () => {
    state.mealTitleManuallyEdited = true;
    clearTimeout(aiTitleDebounceTimer);
  });

  document.getElementById("aiTitleBtn")?.addEventListener("click", async () => {
    if (!state.reviewItems || state.reviewItems.length === 0) {
      showToast(t("needIngredientToast"));
      return;
    }
    const settings = getSettings();
    if (!settings.apiKey) {
      switchTab("settings");
      showToast(t("addApiKeyToast"));
      return;
    }
    const btn = document.getElementById("aiTitleBtn");
    const ico = btn?.querySelector("svg");
    btn.disabled = true;
    ico?.classList.add("spin");
    state.mealTitleManuallyEdited = false;
    try {
      const cleanItems = state.reviewItems.map(({ _base, ...rest }) => rest);
      const shortTitle = await generateMealTitle({
        apiKey: settings.apiKey,
        model: settings.model,
        items: cleanItems,
        mealType: state.mealType,
        lang: getActiveLang(),
      });
      if (shortTitle) {
        document.getElementById("reviewMealTitle").value = shortTitle;
        state.aiTitleGeneratedForCurrentItems = true;
        showToast(t("aiTitleUpdatedToast"));
      }
    } catch (err) {
      logAppError("ai-title", err, { context: "aiTitleBtn" });
      showToast(err.message || t("aiFailed"));
    } finally {
      btn.disabled = false;
      ico?.classList.remove("spin");
    }
  });

  // Save meal
  document.getElementById("saveMealBtn").addEventListener("click", async () => {
    await flushPendingInlineDeletes();
    if (!state.reviewItems || state.reviewItems.length === 0) {
      showToast(t("needIngredientToast"));
      return;
    }
    const cleanItems = state.reviewItems.map(({ _base, ...rest }) => rest);
    const totals = computeTotalsFromItems(cleanItems);
    const title =
      document.getElementById("reviewMealTitle").value.trim() ||
      buildShortMealTitle(cleanItems) ||
      displayMealType(state.mealType);
    const shouldEnrichTitleBg =
      !state.mealTitleManuallyEdited &&
      !state.aiTitleGeneratedForCurrentItems &&
      Boolean(getSettings().apiKey) &&
      cleanItems.length >= 1;
    const now = new Date();
    const thumbs = getAllLogThumbnails();
    const timeInpVal = document.getElementById("mealTimeInput")?.value || "";
    const resolvedTime = state.mealTimeOverride || (state.editingMealId ? normalizeTimeStrToHHMM("", state.editingMealCreatedAt) : timeInpVal);
    const { createdAt, timeStr } = resolvedTime
      ? buildMealTimestamp(state.selectedDate, resolvedTime, state.editingMealCreatedAt)
      : {
          createdAt: state.editingMealCreatedAt || Date.now(),
          timeStr: now.toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" }),
        };

    const meal = {
      id: state.editingMealId || uid(),
      dateKey: state.selectedDate,
      createdAt,
      timeStr,
      mealType: state.mealType,
      title,
      items: cleanItems,
      totals: {
        kcal: Math.round(totals.kcal),
        protein: round1(totals.protein),
        carbs: round1(totals.carbs),
        fat: round1(totals.fat),
        fiber: round1(totals.fiber),
      },
      thumbnails: thumbs,
    };

    await saveMeal(meal);

    if (shouldEnrichTitleBg) {
      const bgSettings = getSettings();
      const bgLang = getActiveLang();
      generateMealTitle({
        apiKey: bgSettings.apiKey,
        model: bgSettings.model,
        items: cleanItems,
        mealType: meal.mealType,
        lang: bgLang,
      })
        .then(async (shortTitle) => {
          if (shortTitle && shortTitle !== meal.title) {
            await saveMeal({ ...meal, title: shortTitle });
            if (state.activeTab === "today") renderToday();
          }
        })
        .catch(() => {});
    }

    for (const b of state.buckets || []) {
      for (const p of b.scannedProducts || []) {
        recordRecentBarcode(p, {
          amountMode: p.amountMode || "pkt",
          amountValue: p.amountValue ?? "1",
          mealType: state.mealType,
        });
      }
    }

    if (document.getElementById("saveAsFavCheck").checked) {
      await saveFavorite({
        id: uid(),
        title,
        items: cleanItems,
        totals: meal.totals,
        thumbnails: thumbs,
        useCount: 1,
      });
    }

    resetLogDraft();
    switchTab("today");
    showToast(t("savedMealToast", { title }));
  });

  document.getElementById("copyEditingMealBtn").addEventListener("click", async () => {
    await flushPendingInlineDeletes();
    if (!state.reviewItems || state.reviewItems.length === 0) {
      showToast(t("needIngredientToast"));
      return;
    }
    const cleanItems = state.reviewItems.map(({ _base, ...rest }) => rest);
    const totals = computeTotalsFromItems(cleanItems);
    const title =
      document.getElementById("reviewMealTitle").value.trim() ||
      buildShortMealTitle(cleanItems) ||
      displayMealType(state.mealType);
    const now = new Date();
    const todayKey = toDateKey(now);
    const copy = {
      id: uid(),
      dateKey: todayKey,
      createdAt: Date.now(),
      timeStr: now.toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" }),
      mealType: state.mealType,
      title,
      items: cleanItems,
      totals: {
        kcal: Math.round(totals.kcal),
        protein: round1(totals.protein),
        carbs: round1(totals.carbs),
        fat: round1(totals.fat),
        fiber: round1(totals.fiber),
      },
      thumbnails: getAllLogThumbnails(),
    };
    await saveMeal(copy);
    state.selectedDate = todayKey;
    resetLogDraft();
    switchTab("today");
    showToast(t("copiedToTodayToast", { title }));
  });

  // Week Sync & Export
  const getLast7Keys = () => {
    const arr = [];
    for (let i = 6; i >= 0; i--) arr.push(addDays(state.selectedDate, -i));
    return arr;
  };

  document.getElementById("weekExportJumpBtn")?.addEventListener("click", () => {
    switchTab("settings");
    const acc = document.getElementById("accExportBackup");
    if (acc) {
      acc.open = true;
      setTimeout(() => acc.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
    }
  });

  document.getElementById("export7JsonBtn").addEventListener("click", async () => {
    const keys = getLast7Keys();
    const includePhotos = document.getElementById("exportPhotosCheck").checked;
    const payload = await exportPayload({ dateKeys: keys, includePhotos });
    const name = `macroscale_7d_${keys[0]}_to_${keys[6]}.json`;
    await shareOrDownloadFile(name, JSON.stringify(payload, null, 2), "application/json");
  });

  document.getElementById("export7CsvBtn").addEventListener("click", async () => {
    const keys = getLast7Keys();
    const [meals, dayModes] = await Promise.all([
      getMealsInRange(keys[0], keys[6]),
      getAllDayModes(),
    ]);
    const csv = buildCsv(meals, dayModes);
    const name = `macroscale_7d_${keys[0]}_to_${keys[6]}.csv`;
    await shareOrDownloadFile(name, csv, "text/csv;charset=utf-8");
  });

  document.getElementById("exportFullBackupBtn").addEventListener("click", async () => {
    const payload = await exportPayload({ includePhotos: true, fullBackup: true });
    const name = `macroscale_backup_${toDateKey(new Date())}.json`;
    await shareOrDownloadFile(name, JSON.stringify(payload, null, 2), "application/json");
  });

  document.getElementById("importBackupInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      await importBackup(JSON.parse(text));
      showToast(t("backupImportedToast"));
      renderWeekTab();
      renderToday();
    } catch (err) {
      logAppError("backup-import", err, { context: "importBackup" });
      showToast(err.message || t("importErr"));
    }
  });

  // Settings Theme, Accent Colors, Language Switch, Feedback & Error Log
  ["themeAutoBtn", "themeLightBtn", "themeDarkBtn"].forEach((id) => {
    document.getElementById(id).addEventListener("click", (e) => {
      const theme = e.currentTarget.dataset.themeChoice || "auto";
      const cur = getSettings();
      const updated = saveSettings({ ...cur, theme });
      applyTheme(theme, updated);
      renderSettingsTab();
    });
  });

  document.getElementById("toggleAccentPickerBtn")?.addEventListener("click", (e) => {
    const drawer = document.getElementById("accentPickerDrawer");
    if (!drawer) return;
    const isHidden = drawer.classList.toggle("hidden");
    e.currentTarget.setAttribute("aria-expanded", isHidden ? "false" : "true");
  });

  document.getElementById("debugSyncPhotosCheck")?.addEventListener("change", (e) => {
    const cur = getSettings();
    const enabled = Boolean(e.target.checked);
    saveSettings({ ...cur, debugSyncPhotos: enabled });
    showToast(enabled ? t("debugSyncPhotosOnToast") : t("debugSyncPhotosOffToast"));
  });

  document.getElementById("useHealthTargetCheck")?.addEventListener("change", (e) => {
    const cur = getSettings();
    saveSettings({ ...cur, useHealthTarget: Boolean(e.target.checked) });
    renderToday();
  });
  document.getElementById("healthDeltaInput")?.addEventListener("change", (e) => {
    const cur = getSettings();
    const val = Math.round(Number(e.target.value));
    saveSettings({ ...cur, healthDeltaKcal: Number.isFinite(val) ? val : -300 });
    renderToday();
  });
  document.getElementById("saveHealthWebhookBtn")?.addEventListener("click", async () => {
    const inp = document.getElementById("healthWebhookUrlInput");
    const url = (inp?.value || "").trim();
    const cur = getSettings();
    saveSettings({ ...cur, healthWebhookUrl: url });
    if (url) {
      await fetchHealthFromWebhook({ silent: false });
    } else {
      showToast(t("apiSavedToast"));
    }
  });
  document.getElementById("syncHealthNowBtn")?.addEventListener("click", async () => {
    const cur = getSettings();
    if (!(cur.healthWebhookUrl || "").trim()) {
      document.getElementById("healthWebhookUrlInput")?.focus();
      showToast(t("healthNoDataToast"));
      return;
    }
    await fetchHealthFromWebhook({ silent: false });
  });
  document.getElementById("copyHealthScriptBtn")?.addEventListener("click", async () => {
    try {
      const res = await fetch("./scripts/apple_health_bridge.gs", { cache: "no-store" });
      if (!res.ok) throw new Error("fetch failed");
      const code = await res.text();
      await navigator.clipboard.writeText(code);
      showToast(t("healthScriptCopiedToast"));
    } catch {
      showToast(t("healthFetchErrToast"));
    }
  });

  const handleAccentChange = (settingKey, hex) => {
    if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return;
    const cur = getSettings();
    const updated = saveSettings({ ...cur, [settingKey]: hex, accentUpdatedAt: Date.now() });
    applyTheme(updated.theme, updated);
    renderSettingsTab();
  };

  ["accentLightSwatches", "accentDarkSwatches"].forEach((id) => {
    document.getElementById(id)?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-accent-hex]");
      if (!btn) return;
      handleAccentChange(btn.dataset.accentKey, btn.dataset.accentHex);
    });
  });

  document.getElementById("accentLightCustom")?.addEventListener("input", (e) => {
    handleAccentChange("accentLight", e.target.value);
  });
  document.getElementById("accentDarkCustom")?.addEventListener("input", (e) => {
    handleAccentChange("accentDark", e.target.value);
  });

  ["fbKindIdeaBtn", "fbKindBugBtn"].forEach((id) => {
    document.getElementById(id).addEventListener("click", (e) => {
      state.feedbackKind = e.currentTarget.dataset.fbKind === "bug" ? "bug" : "idea";
      document.getElementById("fbKindIdeaBtn").classList.toggle("active", state.feedbackKind === "idea");
      document.getElementById("fbKindBugBtn").classList.toggle("active", state.feedbackKind === "bug");
    });
  });

  document.getElementById("saveFeedbackBtn").addEventListener("click", () => {
    const inp = document.getElementById("feedbackInput");
    const btn = document.getElementById("saveFeedbackBtn");
    const text = inp.value.trim();
    if (!text) {
      showToast(t("feedbackEmptyInputToast"));
      return;
    }
    if (state.editingFeedbackId) {
      updateFeedbackItem(state.editingFeedbackId, { kind: state.feedbackKind, text });
      state.editingFeedbackId = null;
      btn.textContent = t("saveFeedbackNoteBtn");
      inp.value = "";
      renderFeedbackList();
      showToast(t("feedbackUpdatedToast"));
      return;
    }
    saveFeedbackItem({ kind: state.feedbackKind, text });
    inp.value = "";
    renderFeedbackList();
    showToast(t("feedbackSavedToast"));
  });

  document.getElementById("userNameInput").addEventListener("change", (e) => {
    const cur = getSettings();
    saveSettings({
      ...cur,
      userName: e.target.value.trim(),
      userNameUpdatedAt: Date.now(),
    });
    renderToday();
    showToast(t("nameSavedToast"));
  });

  document.getElementById("userNameInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.currentTarget.blur();
    }
  });

  document.getElementById("topDriveSyncBtn").addEventListener("click", runDriveSync);

  const saveAiProfileFromInput = () => {
    const inp = document.getElementById("aiProfileInput");
    if (!inp) return;
    const cur = getSettings();
    const cleaned = inp.value.trim();
    inp.value = cleaned;
    saveSettings({
      ...cur,
      aiProfile: cleaned,
      aiProfileUpdatedAt: Date.now(),
    });
    showToast(t("aiProfileSavedToast"));
  };
  document.getElementById("saveAiProfileBtn").addEventListener("click", saveAiProfileFromInput);
  document.getElementById("aiProfileInput").addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      saveAiProfileFromInput();
    }
  });

  document.getElementById("feedbackInput").addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      document.getElementById("saveFeedbackBtn").click();
    }
  });

  document.getElementById("feedbackList").addEventListener("click", (e) => {
    const moreBtn = e.target.closest("[data-toggle-feedback-more]");
    if (moreBtn) {
      if (moreBtn.dataset.toggleFeedbackMore === "archived") {
        state.showAllArchivedFeedback = !state.showAllArchivedFeedback;
      } else {
        state.showAllOpenFeedback = !state.showAllOpenFeedback;
      }
      renderFeedbackList();
      return;
    }
    const editBtn = e.target.closest("[data-edit-feedback]");
    if (editBtn) {
      const id = editBtn.dataset.editFeedback;
      const item = getFeedbackItems().find((f) => f.id === id);
      if (!item) return;
      state.editingFeedbackId = item.id;
      state.feedbackKind = item.kind === "bug" ? "bug" : "idea";
      document.getElementById("fbKindIdeaBtn").classList.toggle("active", state.feedbackKind === "idea");
      document.getElementById("fbKindBugBtn").classList.toggle("active", state.feedbackKind === "bug");
      const inp = document.getElementById("feedbackInput");
      inp.value = item.text || "";
      document.getElementById("saveFeedbackBtn").textContent = t("saveChangesBtn");
      inp.focus();
      return;
    }
    const delBtn = e.target.closest("[data-del-feedback]");
    if (!delBtn) return;
    if (state.editingFeedbackId === delBtn.dataset.delFeedback) {
      state.editingFeedbackId = null;
      document.getElementById("feedbackInput").value = "";
      document.getElementById("saveFeedbackBtn").textContent = t("saveFeedbackNoteBtn");
    }
    deleteFeedbackItem(delBtn.dataset.delFeedback);
    renderFeedbackList();
  });

  document.getElementById("copyErrorLogBtn").addEventListener("click", async () => {
    const logs = getErrorLog();
    if (logs.length === 0) {
      showToast(t("noErrorsLogged"));
      return;
    }
    const text = logs
      .map((entry) => {
        const rawTs = entry.ts || entry.createdAt;
        const iso = entry.iso || (rawTs ? new Date(rawTs).toISOString() : "");
        const cat = entry.category || entry.source || "app";
        const code = entry.code ? ` ${entry.code}` : "";
        return `[${iso}] (${cat}${code}) ${entry.message}${entry.context ? ` | ${entry.context}` : ""}`;
      })
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      showToast(t("errorLogCopiedToast"));
    } catch {
      showToast(logs[0]?.message || t("noErrorsLogged"));
    }
  });

  document.getElementById("clearErrorLogBtn").addEventListener("click", () => {
    clearErrorLog();
    renderErrorLogList();
    showToast(t("errorLogClearedToast"));
  });

  ["langSvBtn", "langFiBtn"].forEach((id) => {
    document.getElementById(id).addEventListener("click", async (e) => {
      const lang = e.currentTarget.dataset.lang === "fi" ? "fi" : "sv";
      const cur = getSettings();
      saveSettings({ ...cur, language: lang });
      setActiveLang(lang);
      applyStaticTranslations();
      await renderSettingsTab();
      await renderToday();
      await renderLogTab();
      await renderRecipesTab();
      await renderWeekTab();
      showToast(t("langSwitchedToast"));
    });
  });

  document.getElementById("toggleKeyVisBtn").addEventListener("click", () => {
    const inp = document.getElementById("apiKeyInput");
    const btn = document.getElementById("toggleKeyVisBtn");
    const isPw = inp.type === "password";
    inp.type = isPw ? "text" : "password";
    btn.textContent = isPw ? t("hideBtn") : t("showBtn");
  });

  document.getElementById("saveApiBtn").addEventListener("click", () => {
    const cur = getSettings();
    saveSettings({
      ...cur,
      apiKey: document.getElementById("apiKeyInput").value.trim(),
      model: document.getElementById("modelSelect").value,
    });
    renderSettingsTab();
    showToast(t("apiSavedToast"));
  });

  document.getElementById("testApiBtn").addEventListener("click", async () => {
    const key = document.getElementById("apiKeyInput").value.trim();
    const model = document.getElementById("modelSelect").value;
    const st = document.getElementById("apiTestStatus");
    st.textContent = t("testingMsg");
    st.className = "status-msg";
    st.classList.remove("hidden");
    try {
      const res = await testApiKey(key, model);
      st.textContent = res.message;
      st.classList.add(res.ok ? "ok" : "err");
      if (res.ok) {
        const cur = getSettings();
        saveSettings({ ...cur, apiKey: key, model });
        document.getElementById("accAiStatus").textContent = t("accConnected");
      }
    } catch (err) {
      st.textContent = err.message || t("testNetErr");
      st.classList.add("err");
    }
  });

  ["rest", "train"].forEach((prefix) => {
    ["Protein", "Carbs", "Fat", "Fiber"].forEach((macro) => {
      document.getElementById(`${prefix}${macro}`)?.addEventListener("input", () => {
        const restK = syncTargetKcal("rest");
        const trainK = syncTargetKcal("train");
        document.getElementById("accTargetsStatus").textContent = `${restK} / ${trainK} kcal`;
      });
    });
  });

  document.getElementById("saveTargetsBtn").addEventListener("click", () => {
    const cur = getSettings();
    const readGroup = (p) => {
      const protein = Number(document.getElementById(`${p}Protein`).value) || 0;
      const carbs = Number(document.getElementById(`${p}Carbs`).value) || 0;
      const fat = Number(document.getElementById(`${p}Fat`).value) || 0;
      const fiber = Number(document.getElementById(`${p}Fiber`).value) || 0;
      return {
        kcal: computeKcalFromMacros({ protein, carbs, fat, fiber }),
        protein,
        carbs,
        fat,
        fiber,
      };
    };
    saveSettings({
      ...cur,
      restTargets: readGroup("rest"),
      trainingTargets: readGroup("train"),
    });
    showToast(t("targetsSavedToast"));
    renderToday();
    renderSettingsTab();
  });

  document.getElementById("resetTargetsBtn").addEventListener("click", () => {
    const cur = getSettings();
    saveSettings({
      ...cur,
      restTargets: DEFAULT_SETTINGS.restTargets,
      trainingTargets: DEFAULT_SETTINGS.trainingTargets,
    });
    renderSettingsTab();
    showToast(t("puhtiResetToast"));
  });

  document.getElementById("manageFavoritesList").addEventListener("click", async (e) => {
    const del = e.target.closest("[data-del-fav]");
    if (!del) return;
    await deleteFavorite(del.dataset.delFav);
    renderSettingsTab();
    showToast(t("favRemovedToast"));
  });

  document.getElementById("saveDriveConfigBtn").addEventListener("click", () => {
    const cur = getSettings();
    const updated = saveSettings({
      ...cur,
      googleClientId: document.getElementById("googleClientIdInput").value.trim(),
    });
    updateDriveStatusLabels(updated);
    renderSettingsTab();
    showToast(t("clientIdSavedToast"));
  });

  document.getElementById("forceUpdateAppBtn").addEventListener("click", async () => {
    showToast(t("fetchingLatestToast"));
    try {
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ("serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
    } catch {
      // ignore cache cleanup errors
    }
    setTimeout(() => {
      window.location.reload();
    }, 350);
  });

  document.getElementById("clearAllDataBtn").addEventListener("click", async () => {
    if (!confirm(t("clearConfirm"))) return;
    await clearAllData();
    renderToday();
    renderSettingsTab();
    showToast(t("clearedToast"));
  });
}

// ---------- Global Error Capture & iOS PWA Viewport Reset ----------
window.addEventListener("error", (event) => {
  logAppError("runtime", event?.error || event?.message || "Script error", {
    context: event?.filename ? `${event.filename.split("/").pop()}:${event.lineno || 0}` : "",
  });
});

window.addEventListener("unhandledrejection", (event) => {
  logAppError("promise", event?.reason || "Unhandled promise rejection", {
    context: "unhandledrejection",
  });
});

window.addEventListener("pageshow", () => {
  requestAnimationFrame(() => window.scrollTo(0, 0));
});

window.matchMedia?.("(prefers-color-scheme: dark)")?.addEventListener?.("change", () => {
  const s = getSettings();
  if ((s.theme || "auto") === "auto") applyTheme("auto", s);
});

window.addEventListener("orientationchange", updatePortraitLock);
window.screen?.orientation?.addEventListener?.("change", updatePortraitLock);
window.addEventListener("resize", updatePortraitLock);

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    state.lastHiddenAt = Date.now();
  } else {
    if (state.lastHiddenAt && Date.now() - state.lastHiddenAt > 15 * 60 * 1000) {
      state.greetingSeed = Math.floor(Math.random() * 10000);
      if (state.activeTab === "today") updateTodayHeader(state.selectedDate);
    }
    if (Date.now() - lastHealthFetchAt > 3 * 60 * 1000) {
      fetchHealthFromWebhook({ silent: true });
    }
  }
});

// ---------- Bootstrap ----------
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    window.scrollTo(0, 0);
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

(async () => {
  const settings = getSettings();
  applyTheme(settings.theme, settings);
  setActiveLang(settings.language);
  applyStaticTranslations();
  document.querySelectorAll(".version-pill").forEach((el) => {
    el.textContent = `v${APP_VERSION}`;
  });
  updatePortraitLock();
  try {
    window.screen?.orientation?.lock?.("portrait")?.catch?.(() => {});
  } catch {
    // ignore unsupported orientation lock
  }
  await ensureExampleRecipe();
  handleHealthUrlParams();
  initEvents();
  renderToday();
  fetchHealthFromWebhook({ silent: true });
  loadPicadeliCatalog().then(() => {
    if (state.activeTab === "today") renderToday();
  });
})();
