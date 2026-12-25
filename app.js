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
  getDayNote,
  saveDayNote,
  getEditTelemetry,
  logEditTelemetry,
  clearEditTelemetry,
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
  getTableware,
  saveTablewareItem,
  deleteTablewareItem,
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
  generateRecipeImage,
  generateMealTitle,
  generateDailyCoach,
  readBarcodeDigitsFromImage,
  analyzeTablewarePhoto,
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
  startVideoBarcodeLoop,
  stopVideoBarcodeLoop,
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

function isFutureDateKey(dateKey) {
  return Boolean(dateKey && String(dateKey) > toDateKey(new Date()));
}

function isPastDateKey(dateKey) {
  return Boolean(dateKey && String(dateKey) < toDateKey(new Date()));
}

function guardLogDateAllowed(dateKey = state.selectedDate) {
  if (isFutureDateKey(dateKey)) {
    showToast(t("cannotLogFutureToast"));
    state.selectedDate = toDateKey(new Date());
    if (state.activeTab === "today") renderToday();
    return false;
  }
  return true;
}

function confirmPastDayChange(dateKey, actionDesc) {
  if (!isPastDateKey(dateKey)) return true;
  return window.confirm(
    t("confirmPastDayAction", {
      date: formatDateLabel(dateKey),
      action: actionDesc,
    })
  );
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

function createScanSession() {
  return {
    plateTared: true,
    images: [], // { base64, mimeType, dataUrl, thumbUrl, capturedAt }
    scannedProducts: [], // { ean, name, defaultGrams, packageGrams, pieceGrams, amountMode, amountValue, per100g }
  };
}

// ---------- App State ----------
const state = {
  activeTab: "today",
  selectedDate: toDateKey(new Date()),
  calYear: new Date().getFullYear(),
  calMonth: new Date().getMonth(),
  dayMode: "rest",
  mealType: guessMealTypeByHour(),
  scanSession: createScanSession(),
  recipeQueuedImages: [],
  productAiImages: [],
  productAiContext: null,
  cameraTarget: "scan", // "scan" | "recipe" | "product-ai"
  camMode: "food", // "food" | "barcode"
  camOverlay: null, // null | "recipes" | "favorites"
  barcodeTarget: "scan", // "scan" | "review" | "recipe"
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
  heroCollapsed: (() => {
    try {
      return localStorage.getItem("macroscale_hero_collapsed_v1") === "1";
    } catch {
      return false;
    }
  })(),
  coachExpanded: false,
  coachLoadedSig: null,
  camBarcodeMode: "weight", // "weight" | "context"
  editingTablewareId: null,
  editingTablewarePhoto: "",
  aiBaselineSnapshot: null,
  smartEanCandidate: null,
  smartEanTimer: null,
  camPermErrorLogged: false,
};

const RELEASE_CHANGELOG = [
  {
    version: "5.0",
    date: "2026-12",
    sv: [
      "Hybridkamera (Foto + smart EAN-pill) & snabb WASM-streckkodsmotor med stabil, hoppfri kameravy",
      "Coachen alltid i Hero-kortet (även morgonsummering) + kompakta makro-chips tillbaka på måltidskorten",
      "Svep sidledes mellan dagar, kopiera hel måltidsgrupp till idag & diskret dagskommentar",
      "AI-genererade receptbilder, förbrännings-/intensitetslinje i Energiläge & ändringstelemetri",
      "Tydligare Inställningar, Release-changelog, noll hårdkodad personlig data & fix för synkade idéer",
    ],
    fi: [
      "Hybridikamera (Kuva + älykäs EAN-pilleri) & nopea WASM-viivakoodimoottori vakaalla kameranäkymällä",
      "Valmentaja aina Hero-kortissa (myös aamuyhteenveto) + selkeät makromerkit takaisin ateriakorteissa",
      "Päivien pyyhkäisy sivuun, koko ateriakokonaisuuden kopiointi tälle päivälle & tiivis päiväkommentti",
      "AI-luodut reseptikuvat, kulutus-/teholinja Energiatilassa & muokkaustelemetria",
      "Selkeämmät Asetukset, julkaisuhistoria, ei kovakoodattua henkilödataa & korjaus synkronoituihin ideoihin",
    ],
  },
  {
    version: "4.12",
    date: "2026-12",
    sv: [
      "Hybridmål med Apple Hälsa (automatiskt tillägg av aktiv energi över vardagsbasen)",
      "Förenklad startvy utan manuell vila/tränings-växlare",
    ],
    fi: [
      "Hybriditavoitteet Apple Terveyden kanssa (automaattinen aktiivisen energian lisäys)",
      "Yksinkertaistettu päänäkymä ilman manuaalista lepo-/treenivalintaa",
    ],
  },
  {
    version: "4.10–4.11",
    date: "2026-12",
    sv: [
      "Strikt Picadeli-igenkänning, blixtsnabb SWR-uppstart & grupperade måltidskort",
      "Veckovy med målband och förbättrad dag-för-dag-översikt",
    ],
    fi: [
      "Tarkka Picadeli-tunnistus, nopea käynnistys & ryhmitellyt ateriakortit",
      "Viikkonäkymä tavoitevyöhykkeellä ja parannetulla päivälistalla",
    ],
  },
  {
    version: "4.5–4.9",
    date: "2026-12",
    sv: [
      "Tyst Apple Health-brygga via Apps Script & iOS-genväg",
      "Anpassningsbar accentfärg, AI-minne, taravikt för egna tallrikar & integrerad Hero-coach",
    ],
    fi: [
      "Hiljainen Apple Health -silta Apps Scriptillä & iOS-pikakomennolla",
      "Mukautettava korostusväri, AI-muisti, omien astioiden taarapainot & Hero-valmentaja",
    ],
  },
  {
    version: "4.0–4.4",
    date: "2026-12",
    sv: [
      "Monokrom Studio-design med 4 makroringar, flytande navigering & Energiläge-kurva",
      "Enhetlig kamerastudio för foto, streckkod, recept & favoriter",
    ],
    fi: [
      "Studio-ulkoasu 4 makrorenkaalla, kelluva navigointi & Energiatila-käyrä",
      "Yhtenäinen kamerastudio kuville, viivakoodeille, resepteille & suosikeille",
    ],
  },
  {
    version: "3.0–3.8",
    date: "2026-12",
    sv: [
      "Google Drive-tvåvägssynk, storkoksrecept med Nutri-Score & tvåspråkighet (sv/fi)",
      "AI-analys av våg- och tallriksbilder med delning av sammansatta rätter",
    ],
    fi: [
      "Google Drive -synkronointi, reseptit Nutri-Scorella & kaksikielisyys (sv/fi)",
      "AI-analyysi vaaka- ja lautaskuvista sekä annosten jakaminen",
    ],
  },
];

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

function rgbToHex(r, g, b) {
  const toHex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return { h: (h * 60) % 360, s, l };
}

function hslToRgb(h, s, l) {
  const hn = ((h % 360) + 360) % 360 / 360;
  if (s === 0) {
    const v = Math.round(l * 255);
    return { r: v, g: v, b: v };
  }
  const hue2rgb = (p, q, t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return {
    r: Math.round(hue2rgb(p, q, hn + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, hn) * 255),
    b: Math.round(hue2rgb(p, q, hn - 1 / 3) * 255),
  };
}

function relativeLuminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  const f = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrastRatio(hexA, hexB) {
  const la = relativeLuminance(hexA);
  const lb = relativeLuminance(hexB);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function computeSecondaryAccent(accentHex, isDark) {
  const { r, g, b } = hexToRgb(accentHex);
  const chroma = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
  const { h, s } = rgbToHsl(r, g, b);
  if (chroma < 0.08 || s < 0.12) {
    return isDark ? "#38bdf8" : "#0369a1";
  }
  let h2;
  if (h >= 180 && h <= 240) h2 = (h + 62) % 360;
  else if (h > 240 && h <= 325) h2 = (h - 72 + 360) % 360;
  else if (h >= 90 && h < 180) h2 = (h + 52) % 360;
  else if (h < 90) h2 = (h + 165) % 360;
  else h2 = (h - 165 + 360) % 360;
  const s2 = isDark ? Math.min(0.92, Math.max(0.68, s)) : Math.min(0.88, Math.max(0.65, s));
  let l2 = isDark ? (h2 >= 225 && h2 <= 285 ? 0.70 : 0.62) : (h2 >= 220 && h2 <= 295 ? 0.44 : 0.32);
  const surface = isDark ? "#1a1a1d" : "#ffffff";
  let rgb2 = hslToRgb(h2, s2, l2);
  let hex2 = rgbToHex(rgb2.r, rgb2.g, rgb2.b);
  for (let i = 0; i < 10 && contrastRatio(hex2, surface) < 4.6; i++) {
    l2 = isDark ? Math.min(0.86, l2 + 0.03) : Math.max(0.18, l2 - 0.025);
    rgb2 = hslToRgb(h2, s2, l2);
    hex2 = rgbToHex(rgb2.r, rgb2.g, rgb2.b);
  }
  return hex2;
}

function computeHudAccent(accentHex, isDark) {
  const { r, g, b } = hexToRgb(accentHex);
  const chroma = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
  const { h, s, l } = rgbToHsl(r, g, b);
  if (chroma < 0.08 || s < 0.12) {
    return isDark && l >= 0.65 ? accentHex : "#f4f4f5";
  }
  if (isDark && l >= 0.56) return accentHex;
  const rgbHud = hslToRgb(h, Math.min(0.92, Math.max(0.65, s)), 0.70);
  return rgbToHex(rgbHud.r, rgbHud.g, rgbHud.b);
}

function contrastOnColor(hex) {
  const { r, g, b } = hexToRgb(hex);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.58 ? "#111113" : "#ffffff";
}

function isDarkThemeMode(theme = getSettings().theme) {
  const mode = ["auto", "light", "dark"].includes(theme) ? theme : "auto";
  return (
    mode === "dark" ||
    (mode === "auto" && Boolean(window.matchMedia?.("(prefers-color-scheme: dark)")?.matches))
  );
}

function adaptAccentForTheme(baseHex, targetDark) {
  const { r, g, b } = hexToRgb(baseHex);
  const chroma = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
  const { h, s, l } = rgbToHsl(r, g, b);
  if (chroma < 0.08 || s < 0.12) {
    if (l <= 0.22 || l >= 0.85) return targetDark ? "#f4f4f5" : "#18181b";
    return targetDark ? "#a1a1aa" : "#52525b";
  }
  const surface = targetDark ? "#1a1a1d" : "#ffffff";
  const minContrast = targetDark ? 4.6 : 4.5;
  if (contrastRatio(baseHex, surface) >= minContrast) {
    return baseHex.toLowerCase();
  }
  let curL = l;
  let hex = baseHex.toLowerCase();
  for (let i = 0; i < 36; i++) {
    curL = targetDark ? Math.min(0.88, curL + 0.025) : Math.max(0.16, curL - 0.025);
    const rgb = hslToRgb(h, s, curL);
    hex = rgbToHex(rgb.r, rgb.g, rgb.b);
    if (contrastRatio(hex, surface) >= minContrast) break;
  }
  return hex;
}

function applyTheme(theme = getSettings().theme, settings = getSettings()) {
  const mode = ["auto", "light", "dark"].includes(theme) ? theme : "auto";
  if (mode === "auto") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", mode);
  }
  const isDark = isDarkThemeMode(mode);
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
    m.setAttribute("content", isDark ? "#111113" : "#F4F4F6");
  });

  const accent = isDark
    ? (settings.accentDark || DEFAULT_SETTINGS.accentDark)
    : (settings.accentLight || DEFAULT_SETTINGS.accentLight);
  const { r, g, b } = hexToRgb(accent);
  const accent2 = computeSecondaryAccent(accent, isDark);
  const { r: r2, g: g2, b: b2 } = hexToRgb(accent2);
  const hudAccent = computeHudAccent(accent, isDark);
  const { r: hr, g: hg, b: hb } = hexToRgb(hudAccent);
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty("--emerald", accent);
  rootStyle.setProperty("--emerald-dim", `rgba(${r}, ${g}, ${b}, ${isDark ? 0.14 : 0.12})`);
  rootStyle.setProperty("--emerald-border", `rgba(${r}, ${g}, ${b}, ${isDark ? 0.36 : 0.26})`);
  rootStyle.setProperty("--emerald-glow", `rgba(${r}, ${g}, ${b}, ${isDark ? 0.14 : 0.16})`);
  rootStyle.setProperty("--on-emerald", contrastOnColor(accent));
  rootStyle.setProperty("--accent-2", accent2);
  rootStyle.setProperty("--accent-2-dim", `rgba(${r2}, ${g2}, ${b2}, ${isDark ? 0.15 : 0.12})`);
  rootStyle.setProperty("--accent-2-border", `rgba(${r2}, ${g2}, ${b2}, ${isDark ? 0.36 : 0.28})`);
  rootStyle.setProperty("--on-accent-2", contrastOnColor(accent2));
  rootStyle.setProperty("--emerald-hud", hudAccent);
  rootStyle.setProperty("--emerald-hud-dim", `rgba(${hr}, ${hg}, ${hb}, 0.22)`);
  rootStyle.setProperty("--emerald-hud-border", `rgba(${hr}, ${hg}, ${hb}, 0.48)`);
  rootStyle.setProperty("--emerald-hud-strong", `rgba(${hr}, ${hg}, ${hb}, 0.34)`);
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

function buildDateEyebrowText(dateKey) {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return dt
    .toLocaleDateString(getLocale(), { weekday: "long", day: "numeric", month: "short" })
    .replace(".", "")
    .toUpperCase();
}

function buildTodayGreetingText() {
  const h = new Date().getHours();
  let greeting = pickGreeting("greetingsNight");
  if (h >= 5 && h <= 9) greeting = pickGreeting("greetingsMorning");
  else if (h >= 10 && h <= 16) greeting = pickGreeting("greetingsDay");
  else if (h >= 17 && h <= 22) greeting = pickGreeting("greetingsEvening");
  const name = (getSettings().userName || "").trim();
  return name ? `${greeting} ${name}!` : `${greeting}!`;
}

function applyHeroCollapsedState() {
  const card = document.getElementById("todayHeroCard");
  const btn = document.getElementById("heroCollapseBtn");
  if (!card) return;
  card.classList.toggle("is-collapsed", Boolean(state.heroCollapsed));
  if (btn) btn.setAttribute("aria-expanded", String(!state.heroCollapsed));
}

function updateTodayHeader(dateKey) {
  const dateTextEl = document.getElementById("todayDateText");
  if (dateTextEl) {
    dateTextEl.textContent = formatDateLabel(dateKey);
  }
  const eyebrowEl = document.getElementById("todayEyebrow");
  const headingEl = document.getElementById("todayHeading");
  if (eyebrowEl) eyebrowEl.textContent = buildDateEyebrowText(dateKey);
  if (headingEl) {
    const todayKey = toDateKey(new Date());
    const yestKey = addDays(todayKey, -1);
    const [y, m, d] = dateKey.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    headingEl.textContent =
      dateKey === todayKey
        ? buildTodayGreetingText()
        : dateKey === yestKey
          ? t("yesterdayLabel")
          : capitalizeWord(dt.toLocaleDateString(getLocale(), { weekday: "long" }));
  }
}

// ---------- Navigation ----------
function getAppScroller() {
  return document.querySelector(".app-shell");
}

function syncStandaloneViewportHeight() {
  const isStandalone = Boolean(
    window.matchMedia?.("(display-mode: standalone)")?.matches ||
    window.matchMedia?.("(display-mode: fullscreen)")?.matches ||
    window.navigator?.standalone === true
  );
  document.documentElement.classList.toggle("is-standalone", isStandalone);
  if (!isStandalone) {
    document.documentElement.style.removeProperty("--app-vh");
    return;
  }
  const isPortrait = window.innerHeight >= window.innerWidth;
  const isPhone = Math.min(window.screen?.width || 0, window.screen?.height || 0) <= 500;
  const mainEl = document.querySelector(".main-content");
  const mainPadTop = mainEl ? parseFloat(getComputedStyle(mainEl).paddingTop) || 28 : 28;
  const safeTop = Math.max(0, mainPadTop - 28);
  if (isPortrait && isPhone && safeTop > 0 && window.screen?.height) {
    const fullH = Math.max(window.innerHeight, window.screen.height);
    document.documentElement.style.setProperty("--app-vh", `${fullH}px`);
  } else {
    document.documentElement.style.removeProperty("--app-vh");
  }
}

async function switchTab(tabName) {
  await flushPendingInlineDeletes();
  if (tabName === "log" && isFutureDateKey(state.selectedDate)) {
    state.selectedDate = toDateKey(new Date());
  }
  state.activeTab = tabName;
  document.querySelectorAll(".tab-panel").forEach((el) => {
    el.classList.toggle("active", el.dataset.tab === tabName);
  });
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.nav === tabName);
  });
  getAppScroller()?.scrollTo({ top: 0, behavior: "instant" });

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

function parseHHMMToHour(str) {
  const m = String(str || "").match(/^(\d{1,2}):(\d{2})/);
  if (!m) return NaN;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min)) return NaN;
  return h + min / 60;
}

function renderEnergyTimeline(meals, dateKey) {
  const svg = document.getElementById("energyTimelineSvg");
  const statusEl = document.getElementById("timelineStatusPill");
  const burnLegendEl = document.getElementById("timelineBurnLegend");
  if (!svg || !statusEl) return;

  const startH = 6;
  const endH = 23;
  const spanH = endH - startH;
  const w = 360;
  const padL = 12;
  const padR = 12;
  const padT = 20;
  const baseY = 66;
  const plotH = baseY - padT;
  const plotW = w - padL - padR;
  const toX = (h) => padL + ((Math.min(endH, Math.max(startH, h)) - startH) / spanH) * plotW;

  const isToday = dateKey === toDateKey(new Date());
  const now = new Date();
  const nowH = now.getHours() + now.getMinutes() / 60;
  const health = getDayHealth(dateKey);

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
      <stop offset="0%" stop-color="var(--emerald)" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="var(--emerald)" stop-opacity="0.02"/>
    </linearGradient>
    <linearGradient id="tlBurnGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.32"/>
      <stop offset="100%" stop-color="#f59e0b" stop-opacity="0.02"/>
    </linearGradient>
  </defs>`;
  out += `<line x1="${padL}" y1="${baseY}" x2="${w - padR}" y2="${baseY}" stroke="var(--border)" stroke-width="1"/>`;

  // Burn & Workout Intensity baseline curve along x-axis (when hourlyActive or workouts are available)
  const hourly = Array.isArray(health?.hourlyActive) && health.hourlyActive.length === 24 ? health.hourlyActive : null;
  const workouts = Array.isArray(health?.workouts) ? health.workouts : [];
  const hasHourly = Boolean(hourly && hourly.some((v) => v > 0));
  const hasWorkouts = workouts.length > 0;
  const burnMaxH = 22;

  if (hasHourly || hasWorkouts) {
    // Build smooth burn intensity samples across [startH, endH]
    const burnPts = [];
    const maxHourlyKcal = hasHourly ? Math.max(120, ...hourly.slice(startH, endH + 1)) : 300;
    const workoutPulses = workouts
      .map((wk) => {
        const sh = parseHHMMToHour(wk.start);
        if (!Number.isFinite(sh)) return null;
        let eh = parseHHMMToHour(wk.end);
        const durH = Number(wk.durationMin) > 0 ? Number(wk.durationMin) / 60 : (Number.isFinite(eh) && eh > sh ? eh - sh : 0.75);
        if (!Number.isFinite(eh) || eh <= sh) eh = sh + durH;
        const kcalPerHour = (Number(wk.kcal) || 250) / Math.max(0.25, durH);
        const intensity = Math.min(1, Math.max(0.32, kcalPerHour / 550));
        return { sh, eh, intensity, kcal: Number(wk.kcal) || 0, type: wk.type || "", start: wk.start };
      })
      .filter(Boolean);

    const steps = 68;
    for (let i = 0; i <= steps; i++) {
      const h = startH + (spanH * i) / steps;
      if (isToday && h > nowH + 0.15) break;
      let val = 0;
      if (hasHourly) {
        const hi = Math.min(23, Math.max(0, Math.floor(h)));
        const frac = h - hi;
        const v0 = Number(hourly[hi]) || 0;
        const v1 = Number(hourly[Math.min(23, hi + 1)]) || 0;
        const interp = v0 * (1 - frac) + v1 * frac;
        val = Math.max(val, Math.min(1, interp / maxHourlyKcal));
      }
      for (const wp of workoutPulses) {
        if (h >= wp.sh - 0.12 && h <= wp.eh + 0.12) {
          const mid = (wp.sh + wp.eh) / 2;
          const half = Math.max(0.18, (wp.eh - wp.sh) / 2 + 0.12);
          const bell = Math.cos(((h - mid) / half) * (Math.PI / 2));
          val = Math.max(val, wp.intensity * Math.max(0, bell));
        }
      }
      burnPts.push({ x: toX(h), y: baseY - val * burnMaxH });
    }

    if (burnPts.length >= 2) {
      const bLine = burnPts.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
      const bArea = `${bLine} L${burnPts[burnPts.length - 1].x.toFixed(1)},${baseY} L${burnPts[0].x.toFixed(1)},${baseY} Z`;
      out += `<path d="${bArea}" fill="url(#tlBurnGrad)"/>`;
      out += `<path d="${bLine}" fill="none" stroke="#f59e0b" stroke-width="1.5" stroke-dasharray="3.5 2.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.9"/>`;
    }

    // Workout segment highlight bars along the x-axis
    for (const wp of workoutPulses) {
      const x1 = toX(wp.sh);
      const x2 = Math.max(x1 + 4, toX(wp.eh));
      const barH = Math.max(3, Math.round(wp.intensity * 5));
      const titleTxt = `${wp.start}${wp.type ? ` ${wp.type}` : ""}${wp.kcal > 0 ? ` (${wp.kcal} kcal)` : ""}`;
      out += `<rect x="${x1.toFixed(1)}" y="${(baseY - barH).toFixed(1)}" width="${(x2 - x1).toFixed(1)}" height="${barH}" rx="2" fill="#f59e0b" opacity="0.95"><title>${escapeHtml(titleTxt)}</title></rect>`;
    }

    if (burnLegendEl) {
      const wkSummary = workoutPulses
        .slice(0, 2)
        .map((wp) => `${wp.start}${wp.type ? ` ${wp.type}` : ""}${wp.kcal > 0 ? ` · ${wp.kcal} kcal` : ""}`)
        .join(" · ");
      const lbl = wkSummary || `${t("timelineBurnLegend")}${health?.activeKcal > 0 ? ` (${health.activeKcal} kcal)` : ""}`;
      burnLegendEl.innerHTML = `<span class="tl-burn-dot" aria-hidden="true"></span><span>${escapeHtml(lbl)}</span>`;
      burnLegendEl.classList.remove("hidden");
    }
  } else if (burnLegendEl) {
    burnLegendEl.innerHTML = "";
    burnLegendEl.classList.add("hidden");
  }

  if (mealWaves.length > 0) {
    const pts = buildEnergyCurvePoints(startH, endH, mealWaves, 48, toX, baseY, plotH, isToday ? [nowH] : []);
    const lineD = pts.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    const areaD = `${lineD} L${pts[pts.length - 1].x.toFixed(1)},${baseY} L${pts[0].x.toFixed(1)},${baseY} Z`;
    out += `<path d="${areaD}" fill="url(#tlFillGrad)"/>`;
    out += `<path d="${lineD}" fill="none" stroke="var(--emerald)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;

    mealWaves.forEach((mw) => {
      const hClamped = Math.min(endH, Math.max(startH, mw.h));
      const cx = toX(hClamped);
      const cy = baseY - computeEnergyCurveAt(hClamped, mealWaves) * plotH;
      out += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.4" fill="var(--surface)" stroke="var(--emerald)" stroke-width="2"><title>${escapeHtml(mw.timeStr)}</title></circle>`;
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
    out += `<text class="tl-axis-lbl" x="${hx.toFixed(1)}" y="${baseY + 14}" text-anchor="${h === 6 ? "start" : h === 23 ? "end" : "middle"}">${String(h).padStart(2, "0")}</text>`;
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
  const collapsedEl = document.getElementById("coachCollapsedSummary");
  const tipsEl = document.getElementById("coachTipsList");
  if (collapsedEl && payload.headline) {
    collapsedEl.textContent = payload.headline;
  }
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
}

function getCachedCoachEntry(dateKey, sig) {
  try {
    const cached = JSON.parse(localStorage.getItem(`macroscale_coach_v1_${dateKey}`) || "null");
    if (cached && cached.sig === sig && cached.data) return cached.data;
  } catch {
    // ignore corrupt cache
  }
  return null;
}

async function renderCoachCard({ dateKey, meals, totals, targets, settings }) {
  const card = document.getElementById("coachCard");
  if (!card) return null;
  const todayKey = toDateKey(new Date());
  if (!settings.apiKey || dateKey !== todayKey) {
    card.classList.add("hidden");
    state.coachContext = null;
    state.coachLoadedSig = null;
    return null;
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
      yestTargets = getEffectiveDayTargets(yestKey, yMode, settings);
    }
  }

  if (meals.length === 0 && yestMeals.length === 0) {
    card.classList.add("hidden");
    state.coachContext = null;
    state.coachLoadedSig = null;
    return { yestMeals: [], yestTotals: null, yestTargets: null, cachedMorning: null };
  }

  const mode = meals.length === 0 ? "morning" : "today";
  const sig = `${mode}:${meals.length}:${Math.round(totals.kcal)}:${Math.round(totals.protein)}:${yestMeals.length}`;
  state.coachContext = { dateKey, mode, sig, totals, targets, meals, yestTotals, yestTargets, yestMeals };

  const cachedData = getCachedCoachEntry(dateKey, sig);
  state.coachLoadedSig = cachedData ? sig : null;

  // Coach ALWAYS lives inside Hero card (both morning summary of yesterday and active today mode)
  card.classList.remove("hidden");
  card.classList.toggle("is-collapsed", !state.coachExpanded);
  const toggleRow = document.getElementById("coachToggleRow");
  if (toggleRow) toggleRow.setAttribute("aria-expanded", String(Boolean(state.coachExpanded)));

  const badgeEl = document.getElementById("coachModeBadge");
  const titleEl = document.getElementById("coachTitle");
  const summaryEl = document.getElementById("coachSummary");
  const collapsedEl = document.getElementById("coachCollapsedSummary");
  const tipsEl = document.getElementById("coachTipsList");
  const yestStatsEl = document.getElementById("coachYestStats");

  if (mode === "morning" && yestTotals && yestTargets) {
    const yPct = Math.round((yestTotals.kcal / Math.max(1, yestTargets.kcal)) * 100);
    const yKcalR = Math.round(yestTotals.kcal);
    const yProtR = Math.round(yestTotals.protein);
    if (badgeEl) badgeEl.textContent = t("coachBadgeMorning");
    if (yestStatsEl) {
      yestStatsEl.innerHTML = `
        <span class="welcome-stat-pill">${escapeHtml(t("yesterdayLabel"))}: ${yKcalR} kcal (${yPct}%)</span>
        <span class="welcome-stat-pill">${macroBadge("protein", `${yProtR} g`)}</span>
        <span class="welcome-stat-pill">${yestMeals.length} ${escapeHtml(t("welcomeMealsLbl"))}</span>`;
      yestStatsEl.classList.remove("hidden");
    }
    if (cachedData) {
      renderCoachPayload(cachedData);
      return { yestMeals, yestTotals, yestTargets, cachedMorning: cachedData };
    }
    tipsEl?.classList.add("hidden");
    if (tipsEl) tipsEl.innerHTML = "";
    if (titleEl) titleEl.textContent = t("morningHeroDefaultTitle");
    if (summaryEl) {
      summaryEl.textContent = t("welcomeYesterdaySummary", {
        kcal: yKcalR,
        pct: yPct,
        prot: yProtR,
        meals: yestMeals.length,
      });
    }
    if (collapsedEl) {
      collapsedEl.textContent = `${t("yesterdayLabel")}: ${yKcalR} kcal (${yPct}%) · ${yProtR} g P`;
    }
    return { yestMeals, yestTotals, yestTargets, cachedMorning: null };
  }

  if (yestStatsEl) {
    yestStatsEl.innerHTML = "";
    yestStatsEl.classList.add("hidden");
  }
  if (badgeEl) badgeEl.textContent = t("coachBadgeToday");

  if (cachedData) {
    renderCoachPayload(cachedData);
    return { yestMeals, yestTotals, yestTargets, cachedMorning: cachedData };
  }

  tipsEl?.classList.add("hidden");
  if (tipsEl) tipsEl.innerHTML = "";
  const remKcal = Math.round(targets.kcal - totals.kcal);
  const remProt = Math.max(0, Math.round(targets.protein - totals.protein));
  const summaryHtml = remKcal >= 0
    ? formatCoachTextWithProteinBadge(t("coachTodayHint", { kcal: remKcal, prot: remProt }))
    : formatCoachTextWithProteinBadge(t("coachTodayOverHint", { over: Math.abs(remKcal) }));
  if (titleEl) titleEl.textContent = t("coachTodayPrompt");
  if (summaryEl) summaryEl.innerHTML = summaryHtml;
  if (collapsedEl) {
    collapsedEl.textContent = remKcal >= 0
      ? `${remKcal} kcal · ${remProt} g ${t("protein").toLowerCase()}`
      : `+${Math.abs(remKcal)} kcal`;
  }
  return { yestMeals, yestTotals, yestTargets, cachedMorning: null };
}

async function runDailyCoach() {
  const ctx = state.coachContext;
  if (!ctx) return;
  const btn = document.getElementById("coachRefreshBtn");
  const morningBtn = document.querySelector("[data-run-morning-coach]");
  const btnIco = document.getElementById("coachBtnIco");
  const refreshLabel = document.getElementById("coachRefreshLabel");
  const spinner = document.getElementById("coachSpinner");
  if (btn?.disabled || morningBtn?.disabled) return;
  const settings = getSettings();
  if (!settings.apiKey) return;

  if (btn) btn.disabled = true;
  if (refreshLabel) refreshLabel.textContent = t("coachLoadingBtn");
  if (morningBtn) {
    morningBtn.disabled = true;
    morningBtn.dataset.prevText = morningBtn.textContent;
    morningBtn.textContent = t("coachLoadingBtn");
  }
  btnIco?.classList.add("hidden");
  spinner?.classList.remove("hidden");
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
      dayNote: getDayNote(ctx.dateKey),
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
      state.coachLoadedSig = ctx.sig;
    } catch {
      // ignore quota error
    }
    renderCoachPayload(result);
  } catch (err) {
    logAppError("ai-coach", err, { context: ctx.mode });
    showToast(err.message || t("aiFailed"));
    if (morningBtn && morningBtn.dataset.prevText) {
      morningBtn.textContent = morningBtn.dataset.prevText;
    }
  } finally {
    if (btn) btn.disabled = false;
    if (refreshLabel) refreshLabel.textContent = t("coachRefreshBtn");
    if (morningBtn) morningBtn.disabled = false;
    spinner?.classList.add("hidden");
    btnIco?.classList.remove("hidden");
  }
}

function getEffectiveDayTargets(dateKey, _dayMode, settings = getSettings()) {
  const base = settings.restTargets || DEFAULT_SETTINGS.restTargets;
  const baseKcal = Math.round(Number(base.kcal) || 0);
  const baseCarbs = Math.round(Number(base.carbs) || 0);
  const health = getDayHealth(dateKey);
  const baseline = Math.max(
    0,
    Number.isFinite(Number(settings.healthActiveBaselineKcal))
      ? Math.round(Number(settings.healthActiveBaselineKcal))
      : 250
  );
  const activeKcal = Math.max(0, Math.round(Number(health?.activeKcal) || 0));
  const activeBonusKcal =
    settings.useHealthTarget !== false && activeKcal > baseline
      ? Math.round(activeKcal - baseline)
      : 0;
  const bonusCarbs = activeBonusKcal > 0 ? Math.round(activeBonusKcal / 4) : 0;
  return {
    ...base,
    kcal: Math.round(baseKcal + activeBonusKcal),
    carbs: Math.round(baseCarbs + bonusCarbs),
    _baseKcal: baseKcal,
    _activeBonusKcal: activeBonusKcal,
    _activeBaselineKcal: baseline,
    _health: health,
  };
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
    let latestActive = 0;
    const todayKey = toDateKey(new Date());
    for (const [dk, entry] of Object.entries(data.days || {})) {
      const act = Number(entry?.activeKcal) || 0;
      const tot = Number(entry?.totalBurn) || 0;
      if (!entry || (act <= 0 && tot <= 0)) continue;
      const existing = getDayHealth(dk);
      if (!existing || (Number(entry.updatedAt) || 0) > (Number(existing.updatedAt) || 0)) {
        saveDayHealth(dk, entry);
        changed = true;
      }
      if (dk === todayKey) {
        latestActive = Math.round(act);
        latestBurn = Math.round(tot);
      }
    }
    if (changed) {
      if (state.activeTab === "today") renderToday();
      if (state.activeTab === "week") renderWeekTab();
      if (state.activeTab === "settings") renderSettingsTab();
    }
    if (!silent) {
      const displayVal = latestActive > 0 ? latestActive : latestBurn;
      if (displayVal > 0) showToast(t("healthUpdatedToast", { kcal: displayVal }));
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

const SUGG_TOKEN_SYNONYMS = {
  kahvi: "kaffe",
  coffee: "kaffe",
  maito: "mjölk",
  kevytmaito: "mjölk",
  lättmjölk: "mjölk",
  cafemjölk: "mjölk",
  cafémaito: "mjölk",
  kauramaito: "mjölk",
  rahka: "kvarg",
  kesella: "kvarg",
  mansikkarahka: "kvarg",
  marjakeitto: "bärsoppa",
  boysenmarjakeitto: "bärsoppa",
  mustikkakeitto: "bärsoppa",
  mysli: "mysli",
  tee: "te",
  tea: "te",
  banaani: "banan",
  mandariini: "mandarin",
  kanakeitto: "kycklingsoppa",
  salaatti: "sallad",
  makaronilaatikko: "makaronilåda",
  voileipä: "smörgås",
  smörgås: "smörgås",
};

const SUGG_STOP_WORDS = new Set([
  "med", "ja", "och", "utan", "sekä", "tai", "av", "i", "på",
  "sokeroimaton", "osötad", "rasvaton", "fettfri", "kevyt", "lätt",
  "laktosfri", "laktoositon", "kotimaista", "valio", "arla", "fazer",
  "keiju", "pirkka", "rainbow", "elovena", "meira", "kuitu", "port",
  "annos", "high", "protein", "café", "cafe", "hedelmä", "karviais",
  "boysen", "kaura", "g", "kg", "ml", "dl",
]);

function getDismissedSuggestionIds(dateKey) {
  try {
    const raw = localStorage.getItem(`macroscale_dismissed_sugg_v1_${dateKey}`);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function dismissSuggestionForDate(dateKey, slotKey) {
  const set = getDismissedSuggestionIds(dateKey);
  set.add(slotKey);
  try {
    localStorage.setItem(`macroscale_dismissed_sugg_v1_${dateKey}`, JSON.stringify([...set]));
  } catch {
    // ignore storage quota error
  }
}

function normalizeFoodToken(tok) {
  const clean = String(tok || "").toLowerCase().trim();
  if (!clean || clean.length < 2 || /^\d+$/.test(clean) || SUGG_STOP_WORDS.has(clean)) return "";
  if (SUGG_TOKEN_SYNONYMS[clean]) return SUGG_TOKEN_SYNONYMS[clean];
  for (const [k, v] of Object.entries(SUGG_TOKEN_SYNONYMS)) {
    if (clean.includes(k)) return v;
  }
  return clean;
}

function buildMealTokenSet(meal) {
  const tokens = new Set();
  const sources = (meal?.items || []).length > 0
    ? meal.items.map((it) => it.name)
    : [meal?.title || ""];
  for (const raw of sources) {
    const words = String(raw || "")
      .toLowerCase()
      .replace(/caf[eé][-\s]*(mjölk|maito)/g, "mjölk")
      .split(/[^a-zåäö0-9]+/);
    for (const w of words) {
      const norm = normalizeFoodToken(w);
      if (norm) tokens.add(norm);
    }
  }
  if (tokens.size === 0 && meal?.title) {
    const fallback = String(meal.title).toLowerCase().trim();
    if (fallback) tokens.add(fallback);
  }
  return tokens;
}

function buildMealPatternSignature(meal) {
  return [...buildMealTokenSet(meal)].sort().join("+");
}

function formatAvgHourStr(avgHour) {
  const clamped = Math.max(0, Math.min(23.98, Number(avgHour) || 12));
  const h = Math.floor(clamped);
  const m = Math.round((clamped - h) * 60);
  const hh = m >= 60 ? (h + 1) % 24 : h;
  const mm = m >= 60 ? 0 : m;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function computeTimeAwareMealSuggestions(todayMeals, historyMeals, dateKey, now = new Date()) {
  if (!Array.isArray(historyMeals) || historyMeals.length === 0) return [];
  const nowHour = now.getHours() + now.getMinutes() / 60;
  const activeLang = getActiveLang();
  const dismissed = getDismissedSuggestionIds(dateKey);
  const clusters = new Map();

  for (const m of historyMeals) {
    if (!m || !m.dateKey || m.dateKey >= dateKey) continue;
    if (!(Number(m.totals?.kcal) > 0) || !Array.isArray(m.items) || m.items.length === 0) continue;
    const mHour = parseMealHourFloat(m);
    if (Math.abs(mHour - nowHour) > 2.0) continue;
    const sig = buildMealPatternSignature(m);
    if (!sig) continue;
    if (!clusters.has(sig)) clusters.set(sig, []);
    clusters.get(sig).push({ meal: m, hour: mHour });
  }

  const todayAnalyzed = (todayMeals || []).map((tm) => ({
    meal: tm,
    hour: parseMealHourFloat(tm),
    tokens: buildMealTokenSet(tm),
  }));

  const candidates = [];
  for (const [sig, occ] of clusters.entries()) {
    if (occ.length < 2) continue;
    const avgHour = occ.reduce((s, o) => s + o.hour, 0) / occ.length;
    const slotBucket = Math.floor(avgHour / 3);
    const slotKey = `${sig}@${slotBucket}`;
    if (dismissed.has(slotKey)) continue;

    // Pick best representative: most recent occurrence matching active language if possible
    const sorted = [...occ].sort((a, b) => (b.meal.createdAt || 0) - (a.meal.createdAt || 0));
    const langPick = sorted.find((o) => {
      const ttl = String(o.meal.title || "").toLowerCase();
      if (activeLang === "sv") return !/(kahvi|maito|rahka|keitt|myslillä)/.test(ttl);
      return !/(kaffe|mjölk|med |bärsoppa)/.test(ttl);
    });
    const rep = (langPick || sorted[0]).meal;
    const suggTokens = buildMealTokenSet(rep);

    const alreadyLoggedToday = todayAnalyzed.some((tm) => {
      const timeClose = Math.abs(tm.hour - avgHour) <= 2.5 || tm.meal.mealType === rep.mealType;
      if (!timeClose) return false;
      let shared = 0;
      for (const tok of suggTokens) {
        if (tm.tokens.has(tok)) shared += 1;
      }
      const denom = Math.max(1, Math.min(suggTokens.size, tm.tokens.size));
      return shared / denom >= 0.5;
    });
    if (alreadyLoggedToday) continue;

    const latestTs = sorted[0].meal.createdAt || 0;
    const daysAgo = Math.max(0, (Date.now() - latestTs) / 86400000);
    const score = occ.length * 2 - Math.abs(avgHour - nowHour) * 0.8 + Math.max(0, 1 - daysAgo / 14);
    candidates.push({
      id: `sugg_${slotKey}`,
      sig,
      slotKey,
      count: occ.length,
      avgHour,
      avgTimeStr: formatAvgHourStr(avgHour),
      mealType: rep.mealType || guessMealTypeByHour(),
      title: rep.title,
      items: structuredClone(rep.items || []),
      totals: structuredClone(rep.totals || computeTotalsFromItems(rep.items || [])),
      thumbnails: structuredClone(rep.thumbnails || []),
      score,
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, 2);
}

function renderTimelineGhostEntryHtml(s) {
  if (!s) return "";
  const plateIconSvg = `<svg class="svg-ico" style="width:17px;height:17px;color:var(--muted)" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/></svg>`;
  const checkSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
  const closeSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
  const thumbSrc = s.thumbnails?.[0] || "";
  const thumbEl = thumbSrc
    ? `<img src="${escapeHtml(thumbSrc)}" alt="" class="tl-scan-thumb" onerror="this.style.display='none'">`
    : `<div class="tl-scan-thumb tl-scan-thumb-ph">${plateIconSvg}</div>`;
  return `
  <div class="tl-entry is-ghost" data-sugg-id="${escapeHtml(s.id)}">
    <article class="tl-card is-ghost">
      <div class="tl-ghost-row">
        <button type="button" class="meal-sugg-main" data-sugg-edit="${escapeHtml(s.id)}" title="${escapeHtml(t("suggTapToEditHint"))}">
          ${thumbEl}
          <div class="meal-sugg-info">
            <div class="meal-sugg-title">${escapeHtml(s.title)}</div>
            <div class="meal-sugg-sub">
              <span>${escapeHtml(displayMealType(s.mealType))}</span>
              <span>·</span>
              <span>~${escapeHtml(s.avgTimeStr)}</span>
              <span>·</span>
              <span>${Math.round(s.totals?.kcal || 0)} kcal</span>
              <span>·</span>
              <span>${round1(s.totals?.protein || 0)} g P</span>
            </div>
          </div>
        </button>
        <div class="meal-sugg-actions">
          <button type="button" class="meal-sugg-confirm-btn" data-sugg-confirm="${escapeHtml(s.id)}" aria-label="${escapeHtml(t("suggQuickAddAria"))}" title="${escapeHtml(t("suggQuickAddAria"))}">${checkSvg}</button>
          <button type="button" class="meal-sugg-dismiss-btn" data-sugg-dismiss="${escapeHtml(s.id)}" aria-label="${escapeHtml(t("suggDismissAria"))}" title="${escapeHtml(t("suggDismissAria"))}">${closeSvg}</button>
        </div>
      </div>
    </article>
  </div>`;
}

// ---------- Today View ----------
async function renderToday() {
  const todayKey = toDateKey(new Date());
  if (isFutureDateKey(state.selectedDate)) {
    state.selectedDate = todayKey;
  }
  const settings = getSettings();
  state.dayMode = await getDayMode(state.selectedDate);
  const targets = getEffectiveDayTargets(state.selectedDate, state.dayMode, settings);
  const meals = await getMealsByDate(state.selectedDate);

  updateTodayHeader(state.selectedDate);
  updateTodaySyncButton(settings);
  applyHeroCollapsedState();
  const isNotToday = state.selectedDate !== todayKey;
  document.getElementById("backToTodayBtn")?.classList.toggle("hidden", !isNotToday);
  const nextBtn = document.getElementById("nextDayBtn");
  if (nextBtn) nextBtn.disabled = state.selectedDate >= todayKey;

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

  const restKcal = Math.round(targets._baseKcal || settings.restTargets?.kcal || 0);
  const extraActiveKcal = Math.max(0, Math.round(targets._activeBonusKcal || 0));

  const collapsedMeta = document.getElementById("heroCollapsedMeta");
  if (collapsedMeta) {
    const activeTag =
      extraActiveKcal > 0
        ? ` <span class="hero-collapsed-train-tag">${escapeHtml(t("activeBonusShort", { kcal: extraActiveKcal }))}</span>`
        : "";
    collapsedMeta.innerHTML = `${kcalDone.toLocaleString(loc)} / ${Math.round(targets.kcal).toLocaleString(loc)} kcal${activeTag}`;
    collapsedMeta.classList.remove("hidden");
  }

  const burnPill = document.getElementById("healthBurnPill");
  const burnTxt = document.getElementById("healthBurnText");
  if (burnPill && burnTxt) {
    const activeVal = Math.round(Number(targets._health?.activeKcal) || 0);
    const burnVal = Math.round(Number(targets._health?.totalBurn) || 0);
    if (activeVal > 0) {
      burnPill.classList.remove("hidden");
      burnTxt.textContent = t("healthActiveBadge", { kcal: activeVal });
    } else if (burnVal > 0) {
      burnPill.classList.remove("hidden");
      burnTxt.textContent = t("healthBurnBadge", { kcal: burnVal });
    } else {
      burnPill.classList.add("hidden");
    }
  }

  // SVG circle r = 52 -> circumference = 326.73 (with automatic Active Energy Bonus Zone)
  const circ = 326.73;
  const ratio = Math.min(1, Math.max(0, kcalDone / Math.max(1, targets.kcal)));
  const ring = document.getElementById("kcalRingFill");
  const trainZoneEl = document.getElementById("kcalRingTrainZone");
  const trainFillEl = document.getElementById("kcalRingTrainFill");
  const trainTickEl = document.getElementById("kcalRingTrainTick");
  const trainBadgeEl = document.getElementById("kcalTrainBonusBadge");

  if (extraActiveKcal > 0 && targets.kcal > 0 && trainZoneEl && trainFillEl) {
    const baseFrac = Math.min(0.92, Math.max(0.08, restKcal / targets.kcal));
    const baseLen = circ * baseFrac;
    const bonusLen = Math.max(4, circ - baseLen);
    const capInset = Math.min(11, bonusLen * 0.35);
    const zoneOffset = -(baseLen + capInset);
    const zoneLen = Math.max(1, bonusLen - capInset * 2);

    trainZoneEl.classList.remove("hidden");
    trainZoneEl.style.strokeDasharray = `${zoneLen.toFixed(2)} ${circ}`;
    trainZoneEl.style.strokeDashoffset = `${zoneOffset.toFixed(2)}`;
    trainZoneEl.style.opacity = "1";

    if (trainTickEl) trainTickEl.style.opacity = "0";

    const baseFillFrac = Math.min(baseFrac, ratio);
    ring.style.strokeDashoffset = String(circ * (1 - baseFillFrac));
    ring.style.stroke = isOver ? "var(--rose)" : "var(--emerald)";

    trainFillEl.classList.remove("hidden");
    if (ratio > baseFrac) {
      const fillFracInBonus = Math.min(1, (ratio - baseFrac) / Math.max(0.001, 1 - baseFrac));
      const consumedBonusLen = Math.max(0.5, zoneLen * fillFracInBonus);
      trainFillEl.style.strokeDasharray = `${consumedBonusLen.toFixed(2)} ${circ}`;
      trainFillEl.style.strokeDashoffset = `${zoneOffset.toFixed(2)}`;
      trainFillEl.style.stroke = isOver ? "var(--rose)" : "var(--accent-2)";
      trainFillEl.style.opacity = "1";
    } else {
      trainFillEl.style.strokeDasharray = `0 ${circ}`;
      trainFillEl.style.strokeDashoffset = `${zoneOffset.toFixed(2)}`;
      trainFillEl.style.opacity = "0";
    }

    if (trainBadgeEl) {
      trainBadgeEl.textContent = t("activeBonusRingBadge", { kcal: extraActiveKcal });
      trainBadgeEl.classList.remove("hidden");
    }
  } else {
    if (trainZoneEl) {
      trainZoneEl.classList.remove("hidden");
      trainZoneEl.style.strokeDasharray = `0 ${circ}`;
      trainZoneEl.style.strokeDashoffset = `${(-circ).toFixed(2)}`;
      trainZoneEl.style.opacity = "0";
    }
    if (trainFillEl) {
      trainFillEl.classList.remove("hidden");
      trainFillEl.style.strokeDasharray = `0 ${circ}`;
      trainFillEl.style.strokeDashoffset = `${(-circ).toFixed(2)}`;
      trainFillEl.style.opacity = "0";
    }
    if (trainTickEl) trainTickEl.style.opacity = "0";
    trainBadgeEl?.classList.add("hidden");
    ring.style.strokeDashoffset = String(circ * (1 - ratio));
    ring.style.stroke = isOver ? "var(--rose)" : "var(--emerald)";
  }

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
  renderDayNoteBar(state.selectedDate);

  // Quiet Expandable Meal Cards with restored Macro Chips & Copy-Group-To-Today
  const listEl = document.getElementById("todayMealsList");
  if (meals.length === 0) {
    if (state.selectedDate === todayKey) {
      const eyebrow = buildDateEyebrowText(todayKey);
      const greeting = buildTodayGreetingText();
      listEl.innerHTML = `
        <div class="card today-welcome-card is-compact">
          <span class="welcome-eyebrow">${escapeHtml(eyebrow)}</span>
          <h3 class="welcome-greeting">${escapeHtml(greeting)}</h3>
          <p class="welcome-yest-note">${t("emptyMeals")}</p>
        </div>`;
      return;
    }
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

  const renderMealIngListHtml = (items) =>
    (items || [])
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

  const renderMealActionBtns = (mealId) => `
    <button type="button" class="icon-action-btn" data-action="fav" data-id="${escapeHtml(mealId)}">${favSvg}<span>${escapeHtml(t("favBtn"))}</span></button>
    <button type="button" class="icon-action-btn" data-action="copy" data-id="${escapeHtml(mealId)}">${copySvg}<span>${escapeHtml(t("copyBtn"))}</span></button>
    <button type="button" class="icon-action-btn" data-action="edit" data-id="${escapeHtml(mealId)}">${editSvg}<span>${escapeHtml(t("editBtn"))}</span></button>
    <button type="button" class="icon-action-btn" style="color:var(--rose)" data-action="del" data-id="${escapeHtml(mealId)}">${trashSvg}<span>${escapeHtml(t("deleteBtn"))}</span></button>`;

  const mealGroups = groupMealsByProximity(meals, 45);
  const chevSvg = `<svg class="svg-ico-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`;
  const isViewingPastDay = state.selectedDate !== todayKey;

  listEl.innerHTML = mealGroups
    .map((grp) => {
      const primaryType = grp.primaryMeal.mealType || "";
      const typeIcon = mealTypeIcons[primaryType] || mealTypeIcons.Middag;
      const startTime = grp.startTimeStr || formatHHMM(grp.meals[0].createdAt);
      const firstHour = parseMealHourFloat(grp.meals[0]);
      const groupIds = grp.meals.map((m) => m.id).join(",");

      const scansHtml = grp.meals
        .map((m) => {
          const mItemsHtml = renderMealIngListHtml(m.items);
          const mTime = m.timeStr || formatHHMM(m.createdAt);
          const showSubTime = grp.meals.length > 1 && Math.abs(parseMealHourFloat(m) - firstHour) >= 1 / 60;
          const subThumb = m.thumbnails?.[0] || "";
          const subThumbEl = subThumb
            ? `<img src="${escapeHtml(subThumb)}" alt="" class="tl-scan-thumb" onerror="this.style.display='none'">`
            : `<div class="tl-scan-thumb tl-scan-thumb-ph">${plateIconSvg}</div>`;
          const scanInnerHtml = `
          <div class="tl-scan" data-meal-id="${escapeHtml(m.id)}">
            <div class="tl-scan-row" data-toggle-submeal="${escapeHtml(m.id)}">
              ${subThumbEl}
              <div class="tl-scan-info">
                <span class="tl-scan-title">${escapeHtml(m.title)}</span>
                ${showSubTime && mTime ? `<span class="tl-scan-time">${escapeHtml(mTime)}</span>` : ""}
              </div>
              <div class="tl-scan-nums">
                <span class="tl-scan-kcal">${Math.round(m.totals?.kcal || 0)} kcal</span>
                ${macroBadge("protein", `${round1(m.totals?.protein || 0)} g`)}
              </div>
            </div>
            <div class="tl-scan-drawer">
              ${mItemsHtml ? `<div class="meal-ing-list">${mItemsHtml}</div>` : ""}
              <div class="meal-items-preview macro-inline-row">${macroBadge("carbs", `${round1(m.totals?.carbs || 0)} g`)}${macroBadge("fat", `${round1(m.totals?.fat || 0)} g`)}${macroBadge("fiber", `${round1(m.totals?.fiber || 0)} g`)}</div>
              <div class="meal-subentry-actions">${renderMealActionBtns(m.id)}</div>
            </div>
          </div>`;
          return wrapSwipe(scanInnerHtml, `data-swipe-type="meal" data-swipe-id="${escapeHtml(m.id)}"`, true);
        })
        .join("");

      const favBtnHtml = grp.meals.length > 1
        ? `<button type="button" class="icon-action-btn" data-action="fav-group" data-group-ids="${escapeHtml(groupIds)}">${favSvg}<span>${escapeHtml(t("saveGroupFavBtn"))}</span></button>`
        : `<button type="button" class="icon-action-btn" data-action="fav" data-id="${escapeHtml(grp.meals[0].id)}">${favSvg}<span>${escapeHtml(t("favBtn"))}</span></button>`;
      const copyGroupBtnHtml = `<button type="button" class="icon-action-btn" data-action="copy-group" data-group-ids="${escapeHtml(groupIds)}">${copySvg}<span>${escapeHtml(t("copyGroupToTodayBtn"))}</span></button>`;
      const quickCopyHeadBtn = isViewingPastDay
        ? `<button type="button" class="tl-head-copy-btn" data-action="copy-group" data-group-ids="${escapeHtml(groupIds)}" title="${escapeHtml(t("copyGroupToTodayBtn"))}" aria-label="${escapeHtml(t("copyGroupToTodayBtn"))}">${copySvg}</button>`
        : "";

      return `
      <div class="tl-entry" data-group-id="${escapeHtml(grp.id)}">
        <article class="tl-card">
          <div class="tl-card-head" data-toggle-group-meta="${escapeHtml(grp.id)}">
            <span class="tl-head-left">
              <span class="tl-type-lbl" data-meal-type="${escapeHtml(primaryType)}">${typeIcon}<span>${escapeHtml(displayMealType(primaryType))}</span></span>
              <span class="tl-head-time">· ${escapeHtml(startTime)}</span>
            </span>
            <span class="tl-head-nums">
              <span>${Math.round(grp.totals.kcal)} kcal</span>
              ${macroBadge("protein", `${round1(grp.totals.protein)} g`)}
              ${quickCopyHeadBtn}
              <span class="tl-head-chev" aria-hidden="true">${chevSvg}</span>
            </span>
          </div>
          <div class="tl-card-macros-strip macro-inline-row">
            ${macroBadge("carbs", `${round1(grp.totals.carbs)} g`)}
            ${macroBadge("fat", `${round1(grp.totals.fat)} g`)}
            ${macroBadge("fiber", `${round1(grp.totals.fiber)} g`)}
          </div>
          <div class="tl-meta-drawer">
            <div class="meal-group-meta-bar">
              ${copyGroupBtnHtml}
              ${favBtnHtml}
            </div>
          </div>
          <div class="tl-scans">${scansHtml}</div>
        </article>
      </div>`;
    })
    .join("");
}

function renderDayNoteBar(dateKey) {
  const txtEl = document.getElementById("dayNoteText");
  const editorEl = document.getElementById("dayNoteEditor");
  const displayBtn = document.getElementById("dayNoteDisplayBtn");
  const inputEl = document.getElementById("dayNoteInput");
  const clearBtn = document.getElementById("dayNoteClearBtn");
  if (!txtEl) return;
  const note = getDayNote(dateKey);
  if (note) {
    txtEl.textContent = note;
    txtEl.classList.remove("is-empty");
  } else {
    txtEl.textContent = t("dayNoteAddPrompt");
    txtEl.classList.add("is-empty");
  }
  if (editorEl && !editorEl.classList.contains("hidden")) {
    editorEl.classList.add("hidden");
    displayBtn?.setAttribute("aria-expanded", "false");
  }
  if (inputEl) inputEl.value = note;
  if (clearBtn) clearBtn.classList.toggle("hidden", !note);
}

function groupMealsByProximity(meals, maxGapMinutes = 45) {
  const list = [...(meals || [])].sort((a, b) => {
    const dm = parseMealHourFloat(a) * 60 - parseMealHourFloat(b) * 60;
    if (Math.abs(dm) > 0.01) return dm;
    return (a.createdAt || 0) - (b.createdAt || 0);
  });
  const clusters = [];
  for (const m of list) {
    const mins = parseMealHourFloat(m) * 60;
    const last = clusters[clusters.length - 1];
    if (last && mins - last.lastMins <= maxGapMinutes) {
      last.meals.push(m);
      last.lastMins = mins;
    } else {
      clusters.push({ meals: [m], lastMins: mins });
    }
  }
  return clusters.map((c) => {
    const ms = c.meals;
    const primaryMeal = ms.reduce(
      (best, m) => ((Number(m.totals?.kcal) || 0) > (Number(best.totals?.kcal) || 0) ? m : best),
      ms[0]
    );
    const totals = ms.reduce(
      (acc, m) => {
        acc.kcal += Number(m.totals?.kcal) || 0;
        acc.protein += Number(m.totals?.protein) || 0;
        acc.carbs += Number(m.totals?.carbs) || 0;
        acc.fat += Number(m.totals?.fat) || 0;
        acc.fiber += Number(m.totals?.fiber) || 0;
        return acc;
      },
      { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 }
    );
    const titleParts = [];
    for (const m of ms) {
      const ttl = String(m.title || "").trim();
      if (ttl && !titleParts.includes(ttl)) titleParts.push(ttl);
    }
    const thumbs = [
      ...(primaryMeal.thumbnails || []),
      ...ms.flatMap((m) => m.thumbnails || []),
    ].filter(Boolean);
    return {
      id: ms.map((m) => m.id).join("_"),
      meals: ms,
      primaryMeal,
      totals,
      startTimeStr: ms[0].timeStr || formatHHMM(ms[0].createdAt),
      endTimeStr: ms[ms.length - 1].timeStr || formatHHMM(ms[ms.length - 1].createdAt),
      title: titleParts.join(" + ") || primaryMeal.title || displayMealType(primaryMeal.mealType),
      thumbnails: [...new Set(thumbs)].slice(0, 2),
    };
  });
}

function getScanSession() {
  if (!state.scanSession) state.scanSession = createScanSession();
  return state.scanSession;
}

function hasScanSessionContent() {
  const sess = state.scanSession;
  return Boolean(
    sess &&
      ((sess.images && sess.images.length > 0) ||
        (sess.scannedProducts && sess.scannedProducts.length > 0))
  );
}

function hasAnyLogInput() {
  return hasScanSessionContent() || Boolean(state.reviewItems?.length);
}

function getAllLogThumbnails() {
  const sess = state.scanSession;
  const candidates = [
    ...(state.mealThumbnails || []),
    ...(sess?.images || []).map((img) => img.thumbUrl || img.dataUrl),
    ...(sess?.scannedProducts || []).map((p) => p.imageUrl),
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
  if (m === "ai-context" || (m === "g" && (val === "" || val === undefined || val === null))) {
    return "AI";
  }
  const v = val !== undefined && val !== "" ? val : (m === "g" ? "100" : "1");
  if (m === "pkt") return `${v} ${t("unitPkgShort")}`;
  if (m === "port") return `${v} ${t("unitPortShort")}`;
  if (m === "st") return `${v} ${t("unitPieceShort")}`;
  return `${v} ${t("unitGramShort")}`;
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

  syncLogBuilderCompactState();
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

function syncLogBuilderCompactState() {
  const builder = document.getElementById("logBuilder");
  const compactBar = document.getElementById("logCompactAddBar");
  const hasMeal = Boolean(state.reviewItems && state.reviewItems.length > 0);
  if (builder) builder.classList.toggle("is-compact", hasMeal);
  if (compactBar) compactBar.classList.toggle("hidden", !hasMeal);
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

async function handleImageFiles(fileList, target = "scan") {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;

  const sess = getScanSession();
  const queue = target === "recipe" ? state.recipeQueuedImages : sess.images;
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
}

async function runAiAnalysis(isRecalc = false) {
  if (state.isAnalyzing) return;
  const settings = getSettings();
  const errBox = document.getElementById("analyzeErrorBox");
  errBox?.classList.add("hidden");

  await flushPendingInlineDeletes();
  const sess = getScanSession();
  const hasScan = hasScanSessionContent();

  if (!isRecalc && !hasScan) {
    showToast(t("needMealInputToast"));
    return;
  }

  const recalcText = isRecalc ? (document.getElementById("recalcInput")?.value || "").trim() : "";
  if (isRecalc && !recalcText) {
    showToast(t("needRecalcNoteToast"));
    return;
  }

  if (!settings.apiKey) {
    switchTab("settings");
    showToast(t("addApiKeyToast"));
    return;
  }

  const recalcBtn = document.getElementById("recalcBtn");
  const statusBar = document.getElementById("aiStatusBar");
  const statusText = document.getElementById("aiStatusText");
  const recalcSpin = document.getElementById("recalcSpinner");
  activeAiAbortController = new AbortController();
  state.isAnalyzing = true;
  if (recalcBtn) recalcBtn.disabled = true;
  if (isRecalc) recalcSpin?.classList.remove("hidden");
  const waitText = isRecalc ? t("analyzingWait") : t("analyzingSingle");
  if (statusBar && statusText) {
    statusText.textContent = waitText;
    statusBar.classList.remove("hidden");
  }

  try {
    const correctionNote = isRecalc ? recalcText : "";
    const previousItems =
      (isRecalc || state.editingMealId) && state.reviewItems
        ? state.reviewItems.map(({ _base, ...rest }) => rest)
        : null;

    const picadeliCatalog = await loadPicadeliCatalog();
    const scanBucket = hasScan
      ? [{ label: "Skanning", plateTared: sess.plateTared, images: sess.images, scannedProducts: sess.scannedProducts, weighedItems: [] }]
      : null;

    const result = await analyzeMealImages({
      apiKey: settings.apiKey,
      model: settings.model,
      buckets: scanBucket,
      stagedRecipeNames: (isRecalc || state.editingMealId) ? [] : (state.reviewItems || []).map((r) => r.name),
      picadeliCatalog,
      tableware: getTableware(),
      aiProfile: settings.aiProfile || "",
      lang: getActiveLang(),
      mealType: state.mealType,
      previousItems: isRecalc ? previousItems : null,
      correctionNote,
      signal: activeAiAbortController.signal,
    });

    const returnedItems = result.items || [];
    if (isRecalc) {
      logEditTelemetry("ai_recalc", {
        mealType: state.mealType,
        correctionNote: String(correctionNote || "").slice(0, 180),
        beforeTotals: computeTotalsFromItems(previousItems || []),
        afterTotals: computeTotalsFromItems(returnedItems),
        beforeCount: (previousItems || []).length,
        afterCount: returnedItems.length,
      });
      if (!state.mealTitleManuallyEdited) {
        document.getElementById("reviewMealTitle").value =
          result.mealTitle || document.getElementById("reviewMealTitle").value || buildShortMealTitle(returnedItems);
        state.aiTitleGeneratedForCurrentItems = Boolean(result.mealTitle);
      }
      state.reviewScaleSummary = result.scaleSummary || state.reviewScaleSummary;
      state.reviewConfidence = result.confidence || "medel";
      state.reviewItems = attachBase(returnedItems);
      state.aiBaselineSnapshot = {
        mealType: state.mealType,
        items: returnedItems.map((it) => ({
          name: it.name,
          grams: Math.round(Number(it.grams) || 0),
          kcal: Math.round(Number(it.kcal) || 0),
          protein: round1(it.protein),
        })),
        totals: computeTotalsFromItems(returnedItems),
      };
      document.getElementById("recalcInput").value = "";
      renderReviewCard();
    } else {
      const scanThumbs = [
        ...(sess.images || []).map((img) => img.thumbUrl || img.dataUrl),
        ...(sess.scannedProducts || []).map((p) => p.imageUrl),
      ].filter(Boolean);
      scanThumbs.forEach((th) => {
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
      const snapshotItems = (state.reviewItems || []).map((it) => ({
        name: it.name,
        grams: Math.round(Number(it.grams) || 0),
        kcal: Math.round(Number(it.kcal) || 0),
        protein: round1(it.protein),
      }));
      state.aiBaselineSnapshot = {
        mealType: state.mealType,
        items: snapshotItems,
        totals: computeTotalsFromItems(snapshotItems),
      };

      state.scanSession = createScanSession();
      showToast(t("aiAddedItemsToast", { n: returnedItems.length }));
    }

    document.getElementById("reviewCard").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    if (!isRecalc) state.scanSession = createScanSession();
    if (err?.name === "AbortError") {
      showToast(t("aiCancelledToast"));
    } else {
      logAppError("ai", err, { context: isRecalc ? "recalc" : "analyzeMealImages" });
      if (errBox) {
        errBox.textContent = err.message || "Okänt fel vid AI-analys.";
        errBox.classList.remove("hidden");
      }
    }
  } finally {
    activeAiAbortController = null;
    state.isAnalyzing = false;
    if (recalcBtn) recalcBtn.disabled = false;
    document.getElementById("recalcSpinner")?.classList.add("hidden");
    statusBar?.classList.add("hidden");
    syncLogBuilderCompactState();
  }
}

function resetLogDraft() {
  clearTimeout(aiTitleDebounceTimer);
  state.scanSession = createScanSession();
  state.mealThumbnails = [];
  state.editingMealId = null;
  state.editingMealCreatedAt = null;
  state.aiBaselineSnapshot = null;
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
  document.getElementById("aiStatusBar")?.classList.add("hidden");
  document.getElementById("analyzeErrorBox")?.classList.add("hidden");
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
    dots += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.2" fill="var(--surface-2)" stroke="var(--emerald)" stroke-width="1.5"/>`;
  });

  return `<svg viewBox="0 0 ${w} 30" class="wdc-mini-svg" aria-hidden="true">
    <line x1="${padL}" y1="${baseY}" x2="${w - padR}" y2="${baseY}" stroke="var(--border)" stroke-width="0.8"/>
    <path d="${areaD}" fill="var(--emerald)" opacity="0.16"/>
    <path d="${lineD}" fill="none" stroke="var(--emerald)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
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

  drawWeekBarChart("weekKcalChart", daily, (d) => d.kcal, settings.restTargets.kcal, "var(--accent-2)", 142, "kcal");
  drawWeekBarChart("weekProteinChart", daily, (d) => d.protein, settings.restTargets.protein, "var(--emerald)", 124, "g");

  const weekCoachEl = document.getElementById("weekCoachCard");
  if (weekCoachEl) {
    if (logged.length === 0) {
      weekCoachEl.classList.add("hidden");
    } else {
      const protHitDays = logged.filter((d) => d.protein >= (d.tgt?.protein || DEFAULT_SETTINGS.restTargets.protein) * 0.9).length;
      const kcalBalancedDays = logged.filter((d) => {
        const tgtK = d.tgt?.kcal || DEFAULT_SETTINGS.restTargets.kcal;
        return d.kcal >= tgtK * 0.8 && d.kcal <= tgtK * 1.1;
      }).length;
      const avgTgtKcal = Math.round(logged.reduce((s, d) => s + (d.tgt?.kcal || DEFAULT_SETTINGS.restTargets.kcal), 0) / div);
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
      const bonusK = Math.max(0, Math.round(d.tgt?._activeBonusKcal || 0));
      const bonusHtml = bonusK > 0
        ? `<span class="wdr-mode is-train">+${bonusK} ${escapeHtml(t("activeShortWord"))}</span>`
        : "";
      const noteText = getDayNote(d.dk);
      const noteHtml = noteText
        ? `<div class="wdr-day-note">${escapeHtml(noteText)}</div>`
        : "";
      return `
      <div class="week-day-card${d.count === 0 ? " is-empty" : ""}">
        <div class="wdc-top">
          <div class="wdc-left">
            <span class="wdr-date">${escapeHtml(dateStr)}</span>
            ${bonusHtml}
          </div>
          <div class="wdc-right">
            <span class="wdr-kcal">${Math.round(d.kcal)} <small>kcal</small></span>
            <span class="wdr-prot">${macroBadge("protein", `${round1(d.protein)} g`)}</span>
          </div>
        </div>
        ${noteHtml}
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
  const bandHi = targetVal > 0 ? targetVal * 1.05 : 0;
  const bandLo = targetVal > 0 ? targetVal * 0.95 : 0;
  const maxVal = Math.max(bandHi * 1.12, ...daily.map(valueFn), 10);
  const slotW = (w - padL - padR) / 7;
  const barW = Math.min(26, slotW * 0.54);

  let out = "";
  let bandTopY = padT;
  if (targetVal > 0) {
    bandTopY = padT + plotH * (1 - bandHi / maxVal);
    const bandBotY = padT + plotH * (1 - bandLo / maxVal);
    const bandH = Math.max(4, bandBotY - bandTopY);
    out += `<rect class="chart-target-band" x="${padL}" y="${bandTopY.toFixed(1)}" width="${w - padL - padR}" height="${bandH.toFixed(1)}" rx="4" fill="${color}" stroke="${color}"/>`;
  }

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
    const bandText = t("chartBandLbl", { v: `${Math.round(targetVal)}${unit ? ` ${unit}` : ""}` });
    const lblY = Math.max(10, bandTopY - 3);
    out += `<text class="chart-target-band-lbl" x="${(w - padR - 2).toFixed(1)}" y="${lblY.toFixed(1)}" text-anchor="end">${escapeHtml(bandText)}</text>`;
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

function renderAccentPicker(settings = getSettings()) {
  const isDark = isDarkThemeMode(settings.theme);
  const presets = isDark ? ACCENT_PRESETS_DARK : ACCENT_PRESETS_LIGHT;
  const activeHex = String(
    (isDark ? settings.accentDark : settings.accentLight) ||
      (isDark ? DEFAULT_SETTINGS.accentDark : DEFAULT_SETTINGS.accentLight)
  ).toLowerCase();
  const el = document.getElementById("accentSwatches");
  if (el) {
    el.innerHTML = presets
      .map(
        (hex, idx) =>
          `<button type="button" class="accent-swatch${hex.toLowerCase() === activeHex ? " active" : ""}" data-accent-index="${idx}" data-accent-hex="${hex}" style="background:${hex}" aria-label="${hex}"></button>`
      )
      .join("");
  }
  const customBtn = document.getElementById("accentCustomBtn");
  if (customBtn) {
    const isPreset = presets.some((hex) => hex.toLowerCase() === activeHex);
    customBtn.classList.toggle("active", !isPreset);
  }
}

function syncCustomColorModalUi(hex, { updateHexInput = true } = {}) {
  const { r, g, b } = hexToRgb(hex);
  const { h, s, l } = rgbToHsl(r, g, b);
  const hue = Math.round(h);
  const sat = Math.round(s * 100);
  const light = Math.round(Math.min(80, Math.max(15, l * 100)));

  const hueEl = document.getElementById("ccHueSlider");
  const satEl = document.getElementById("ccSatSlider");
  const lightEl = document.getElementById("ccLightSlider");
  if (hueEl) hueEl.value = hue;
  if (satEl) {
    satEl.value = sat;
    satEl.style.background = `linear-gradient(90deg, hsl(${hue}, 0%, ${light}%), hsl(${hue}, 100%, ${light}%))`;
  }
  if (lightEl) {
    lightEl.value = light;
    lightEl.style.background = `linear-gradient(90deg, hsl(${hue}, ${sat}%, 15%), hsl(${hue}, ${sat}%, 50%), hsl(${hue}, ${sat}%, 80%))`;
  }

  const hueVal = document.getElementById("ccHueVal");
  const satVal = document.getElementById("ccSatVal");
  const lightVal = document.getElementById("ccLightVal");
  if (hueVal) hueVal.textContent = `${hue}°`;
  if (satVal) satVal.textContent = `${sat}%`;
  if (lightVal) lightVal.textContent = `${light}%`;

  const lightHex = adaptAccentForTheme(hex, false);
  const darkHex = adaptAccentForTheme(hex, true);
  const lBadge = document.getElementById("ccPreviewLightBadge");
  const lHexEl = document.getElementById("ccPreviewLightHex");
  const dBadge = document.getElementById("ccPreviewDarkBadge");
  const dHexEl = document.getElementById("ccPreviewDarkHex");
  if (lBadge) {
    lBadge.style.background = lightHex;
    lBadge.style.color = contrastOnColor(lightHex);
  }
  if (lHexEl) lHexEl.textContent = lightHex.toUpperCase();
  if (dBadge) {
    dBadge.style.background = darkHex;
    dBadge.style.color = contrastOnColor(darkHex);
  }
  if (dHexEl) dHexEl.textContent = darkHex.toUpperCase();

  const hexInput = document.getElementById("ccHexInput");
  if (hexInput && updateHexInput) hexInput.value = hex.toUpperCase();

  return { lightHex, darkHex };
}

function openCustomColorModal() {
  const s = getSettings();
  const isDark = isDarkThemeMode(s.theme);
  const activeHex = String(
    (isDark ? s.accentDark : s.accentLight) ||
      (isDark ? DEFAULT_SETTINGS.accentDark : DEFAULT_SETTINGS.accentLight)
  ).toLowerCase();
  syncCustomColorModalUi(activeHex);
  document.getElementById("customColorModal")?.classList.remove("hidden");
}

function closeCustomColorModal() {
  document.getElementById("customColorModal")?.classList.add("hidden");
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

  renderAccentPicker(s);

  document.getElementById("apiKeyInput").value = s.apiKey || "";
  document.getElementById("userNameInput").value = s.userName || "";
  const aiProfEl = document.getElementById("aiProfileInput");
  if (aiProfEl) aiProfEl.value = s.aiProfile || "";
  const aiProfStatus = document.getElementById("accAiProfileStatus");
  if (aiProfStatus) aiProfStatus.textContent = s.aiProfile ? t("accAiProfileSet") : t("accAiProfileEmpty");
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
    const actV = Math.round(Number(todayHealth?.activeKcal) || 0);
    const totV = Math.round(Number(todayHealth?.totalBurn) || 0);
    healthStatusEl.textContent = actV > 0
      ? `${actV} kcal`
      : (totV > 0 ? `${totV} kcal` : t("healthAccNotSet"));
  }
  const useHealthEl = document.getElementById("useHealthTargetCheck");
  if (useHealthEl) useHealthEl.checked = s.useHealthTarget !== false;
  const baseHealthEl = document.getElementById("healthActiveBaselineInput");
  if (baseHealthEl) {
    baseHealthEl.value = Number.isFinite(Number(s.healthActiveBaselineKcal))
      ? Math.max(0, Math.round(Number(s.healthActiveBaselineKcal)))
      : 250;
  }
  const webhookEl = document.getElementById("healthWebhookUrlInput");
  if (webhookEl) webhookEl.value = s.healthWebhookUrl || "";

  updateDriveStatusLabels(s);

  document.getElementById("restProtein").value = s.restTargets.protein;
  document.getElementById("restCarbs").value = s.restTargets.carbs;
  document.getElementById("restFat").value = s.restTargets.fat;
  document.getElementById("restFiber").value = s.restTargets.fiber;
  const restAutoKcal = syncTargetKcal("rest");

  document.getElementById("accTargetsStatus").textContent = `${restAutoKcal} kcal`;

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
  renderChangelogList();
  renderTelemetryList();
  renderTablewareSection();
  renderErrorLogList();
}

function openTablewareForm(item = null) {
  const wrap = document.getElementById("tablewareFormWrap");
  const prev = document.getElementById("twPhotoPreview");
  const nameInp = document.getElementById("twNameInput");
  const gramsInp = document.getElementById("twGramsInput");
  const noteInp = document.getElementById("twNoteInput");
  if (!wrap) return;
  state.editingTablewareId = item?.id || null;
  state.editingTablewarePhoto = item?.imageDataUrl || "";
  if (prev) {
    if (state.editingTablewarePhoto) {
      prev.src = state.editingTablewarePhoto;
      prev.classList.remove("hidden");
    } else {
      prev.src = "";
      prev.classList.add("hidden");
    }
  }
  if (nameInp) nameInp.value = item?.name || "";
  if (gramsInp) gramsInp.value = item?.tareGrams ? String(item.tareGrams) : "";
  if (noteInp) noteInp.value = item?.note || "";
  wrap.classList.remove("hidden");
  document.getElementById("accTableware")?.setAttribute("open", "");
}

function renderTablewareSection() {
  const list = getTableware();
  const statusEl = document.getElementById("accTablewareStatus");
  const container = document.getElementById("tablewareList");
  if (statusEl) statusEl.textContent = t("tablewareCount", { n: list.length });
  if (!container) return;
  if (list.length === 0) {
    container.innerHTML = `<p class="helper-text" style="margin-top:8px">${escapeHtml(t("twEmpty"))}</p>`;
    return;
  }
  const editSvg = `<svg class="svg-ico-sm" style="opacity:1" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`;
  const trashSvg = `<svg class="svg-ico-sm" style="opacity:1" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`;
  container.innerHTML = list
    .map(
      (tw) => `
      <div class="tw-row">
        <div class="tw-row-left">
          ${tw.imageDataUrl
            ? `<img class="tw-row-thumb" src="${escapeHtml(tw.imageDataUrl)}" alt="${escapeHtml(tw.name)}">`
            : `<span class="tw-row-ph" aria-hidden="true">🍽️</span>`}
          <div class="tw-row-info">
            <strong>${escapeHtml(tw.name)}</strong>
            <span>${Math.round(tw.tareGrams)} g${tw.note ? ` · ${escapeHtml(tw.note)}` : ""}</span>
          </div>
        </div>
        <div class="tw-row-actions">
          <button type="button" class="icon-action-btn" data-edit-tw="${escapeHtml(tw.id)}" aria-label="${escapeHtml(t("editBtn"))}">${editSvg}</button>
          <button type="button" class="icon-action-btn" style="color:var(--rose)" data-del-tw="${escapeHtml(tw.id)}" aria-label="${escapeHtml(t("deleteBtn"))}">${trashSvg}</button>
        </div>
      </div>`
    )
    .join("");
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

  if (openItems.length === 0) {
    listEl.innerHTML = `<p class="helper-text">${escapeHtml(t("feedbackEmpty"))}</p>`;
    return;
  }

  const visibleOpen = state.showAllOpenFeedback ? openItems : openItems.slice(0, 5);
  let html = visibleOpen.map((it) => renderFeedbackRowHtml(it, false)).join("");
  if (openItems.length > 5) {
    const moreLbl = state.showAllOpenFeedback
      ? t("showLessIdeasBtn")
      : t("showMoreIdeasBtn", { n: openItems.length - 5 });
    html += `<button type="button" class="btn btn-ghost btn-sm btn-full feedback-more-btn" data-toggle-feedback-more="open">${escapeHtml(moreLbl)}</button>`;
  }
  listEl.innerHTML = html;
}

function renderChangelogList() {
  const el = document.getElementById("changelogList");
  if (!el) return;
  const lang = getActiveLang() === "fi" ? "fi" : "sv";
  el.innerHTML = RELEASE_CHANGELOG.map((rel) => {
    const bullets = (rel[lang] || rel.sv || [])
      .map((line) => `<li>${escapeHtml(line)}</li>`)
      .join("");
    return `
      <div class="changelog-entry">
        <div class="changelog-head">
          <span class="changelog-ver">v${escapeHtml(rel.version)}</span>
          <span class="changelog-date">${escapeHtml(rel.date)}</span>
        </div>
        <ul class="changelog-bullets">${bullets}</ul>
      </div>`;
  }).join("");
}

function renderTelemetryList() {
  const listEl = document.getElementById("telemetryList");
  const statusEl = document.getElementById("accTelemetryStatus");
  const rows = getEditTelemetry();
  if (statusEl) statusEl.textContent = `${rows.length} st`;
  if (!listEl) return;
  if (rows.length === 0) {
    listEl.innerHTML = `<p class="helper-text">${escapeHtml(t("telemetryEmpty"))}</p>`;
    return;
  }
  const loc = getLocale();
  listEl.innerHTML = rows
    .slice(0, 25)
    .map((entry) => {
      const dt = entry.ts
        ? new Date(entry.ts).toLocaleString(loc, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
        : "";
      let summary = "";
      if (entry.kind === "barcode_amount") {
        summary = `${entry.name || entry.ean || "EAN"}: ${entry.chosenVal} ${entry.chosenMode} (${entry.grams} g)${entry.changedFromDefault ? " *" : ""}`;
      } else if (entry.kind === "ai_recalc") {
        const dk = Math.round((entry.afterTotals?.kcal || 0) - (entry.beforeTotals?.kcal || 0));
        summary = `${entry.correctionNote || "AI recalc"} (${dk >= 0 ? "+" : ""}${dk} kcal)`;
      } else {
        const dk = Math.round(entry.kcalDiff || 0);
        summary = `${entry.mealType || "AI"}: ${dk >= 0 ? "+" : ""}${dk} kcal (${entry.changedItems?.length || 0} ändr.)`;
      }
      return `
        <div class="error-log-row">
          <div class="error-log-top">
            <span class="error-log-cat">${escapeHtml(entry.kind)}</span>
            <span class="error-log-ts">${escapeHtml(dt)}</span>
          </div>
          <div class="error-log-msg">${escapeHtml(summary)}</div>
        </div>`;
    })
    .join("");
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
              ${!r.imageUrl ? `<button type="button" class="icon-action-btn recipe-ai-img-btn" data-recipe-action="gen-img" data-id="${escapeHtml(r.id)}">${escapeHtml(t("recipeGenAiImgShort"))}</button>` : ""}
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
          ${!r.imageUrl ? `<button type="button" class="icon-action-btn recipe-ai-img-btn" data-recipe-action="gen-img" data-id="${escapeHtml(r.id)}">${escapeHtml(t("recipeGenAiImgShort"))}</button>` : ""}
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

async function openBarcodeModal(target = "scan") {
  const norm = target === "bucket" ? "scan" : target;
  if (norm === "scan") {
    await openCameraModal("scan", { initialMode: "barcode" });
    return;
  }
  await closeCameraModal(false);
  state.barcodeTarget = norm;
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
  if (mode === "port") {
    const portG = prod.servingGrams || prod.pieceGrams || 0;
    return portG > 0 ? Math.round(val * portG) : null;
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
  } else if (mode === "port" && (prod.servingGrams || prod.servingLabel)) {
    hintEl.textContent = prod.servingGrams
      ? t("servingSizeHint", { g: prod.servingGrams })
      : String(prod.servingLabel);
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
  const { prod, mode, amount, target, editContextIdx } = ctx;
  const isEditingCtx = Number.isInteger(editContextIdx) && editContextIdx >= 0;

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
  const portInfo = prod.servingGrams
    ? ` · ${t("servingSizeHint", { g: prod.servingGrams })}`
    : prod.servingLabel
      ? ` · ${prod.servingLabel}`
      : "";
  const pieceInfo =
    prod.pieceGrams && prod.pieceGrams !== prod.servingGrams
      ? ` · ${t("pieceSizeHint", { g: prod.pieceGrams })}`
      : "";
  document.getElementById("baProductMeta").innerHTML =
    `<span class="macro-inline-row"><span>${Math.round(prod.per100g.kcal)} kcal/100 g</span>${macroBadge("protein", `${round1(prod.per100g.protein)} g`)}${pkgInfo ? `<span>${escapeHtml(pkgInfo)}</span>` : ""}${portInfo ? `<span>${escapeHtml(portInfo)}</span>` : ""}${pieceInfo ? `<span>${escapeHtml(pieceInfo)}</span>` : ""}</span>`;

  const hasPort = Boolean(prod.servingGrams > 0 || prod.servingLabel);
  document.getElementById("baModePortBtn")?.classList.toggle("hidden", !hasPort);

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
  } else if (mode === "port") {
    const unit = t("unitPortShort");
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
    if (prod.servingGrams >= 10 && prod.servingGrams <= 2000) set.add(prod.servingGrams);
    if (savedNum >= 5 && savedNum <= 2000) set.add(savedNum);
    presets = [...set].sort((a, b) => a - b).slice(0, 6);
    presetsEl.innerHTML = presets
      .map((v) => `<button type="button" class="preset-chip" data-bapreset="${v}">${v} g</button>`)
      .join("");
  }

  const isScanTarget = target === "scan" || target === "bucket";
  document.getElementById("confirmBarcodeAddLabel").textContent = isEditingCtx
    ? t("updateContextItemBtn")
    : isScanTarget
      ? t("addToMealBtn")
      : t("addToListBtn");
  document.getElementById("confirmBarcodeScanMoreBtn")?.classList.toggle("hidden", isEditingCtx);
  document.getElementById("confirmBarcodeLogNowBtn").classList.toggle("hidden", !isScanTarget || isEditingCtx);
  const aiBtn = document.getElementById("confirmBarcodeWeighAiBtn");
  if (aiBtn) {
    aiBtn.classList.toggle("hidden", !isScanTarget);
    aiBtn.textContent = isEditingCtx ? t("resetToAiContextBtn") : t("addAsAiContextBtn");
  }

  updateBarcodeAmountPreview();
}

function openBarcodeAmountModal(prod, { editContextIdx = null } = {}) {
  const saved = getRememberedProductMeta(prod.ean);
  const hasPort = Boolean(prod.servingGrams > 0 || prod.servingLabel);
  let mode = saved?.lastAmountMode || "g";
  if (mode === "ai-context" || (mode === "port" && !hasPort)) mode = "g";
  if (Number.isInteger(editContextIdx) && editContextIdx >= 0) {
    if (prod.amountMode && prod.amountMode !== "ai-context") {
      mode = prod.amountMode;
    } else if (hasPort) {
      mode = "port";
    } else if (prod.pieceGrams > 0) {
      mode = "st";
    }
  }
  const initialAmount =
    Number.isInteger(editContextIdx) && editContextIdx >= 0 && prod.amountMode !== "ai-context"
      ? String(prod.amountValue || "")
      : "";
  const suggestedAmount = saved?.lastAmountValue && saved.lastAmountMode !== "ai-context"
    ? saved.lastAmountValue
    : (mode === "g" ? String(prod.defaultGrams || 100) : "1");
  state.barcodeAmountContext = {
    prod,
    target: state.barcodeTarget || "scan",
    editContextIdx: Number.isInteger(editContextIdx) && editContextIdx >= 0 ? editContextIdx : null,
    mode,
    initialMode: mode,
    amount: initialAmount,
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

function isCameraModalOpen() {
  const modal = document.getElementById("cameraModal");
  return Boolean(modal && !modal.classList.contains("hidden"));
}

function closeBarcodeAmountModal({ resumeLoop = true } = {}) {
  state.barcodeAmountContext = null;
  document.getElementById("barcodeAmountModal").classList.add("hidden");
  if (resumeLoop && isCameraModalOpen()) {
    syncBarcodeLoopForCamera();
  }
}

async function commitBarcodeAmount(actionMode = "add") {
  const ctx = state.barcodeAmountContext;
  if (!ctx) return;
  const { prod, target, mode, editContextIdx } = ctx;
  const isScanTarget = target === "scan" || target === "bucket";
  const isEditingCtx = Number.isInteger(editContextIdx) && editContextIdx >= 0;
  const camOpen = isCameraModalOpen();
  if (actionMode === "weigh-ai") {
    addProductToAiContext(prod, { amountMode: "ai-context", amountValue: "", editIndex: editContextIdx });
    closeBarcodeAmountModal({ resumeLoop: false });
    showToast(t("addedToAiContextToast", { name: prod.name }));
    if (camOpen) {
      state.cameraTarget = "scan";
      state.camOverlay = null;
      applyCameraModeUi();
    } else {
      await openCameraModal("scan");
    }
    return;
  }
  const valNum = Number(ctx.amount);
  if (!(valNum > 0)) {
    showToast(t("amountGtZero"));
    return;
  }

  const valStr = String(ctx.amount).trim() || "1";
  if (isEditingCtx) {
    addProductToAiContext(prod, { amountMode: mode, amountValue: valStr, editIndex: editContextIdx });
    closeBarcodeAmountModal({ resumeLoop: true });
    showToast(t("addedItemToast", { name: prod.name }));
    return;
  }

  const grams = computeBarcodeAmountGrams(ctx) || prod.defaultGrams;
  const defaultMode = ctx.initialMode || mode;
  const defaultVal = ctx.suggestedAmount !== undefined ? String(ctx.suggestedAmount) : valStr;
  const changedFromDefault = mode !== defaultMode || String(valStr) !== String(defaultVal);
  logEditTelemetry("barcode_amount", {
    ean: prod.ean || "",
    name: String(prod.name || "").slice(0, 60),
    defaultMode,
    defaultVal,
    chosenMode: mode,
    chosenVal: valStr,
    grams: Math.round(grams),
    changedFromDefault,
    mealType: isScanTarget ? state.mealType : target,
  });
  recordRecentBarcode(prod, {
    amountMode: mode,
    amountValue: valStr,
    mealType: isScanTarget ? state.mealType : undefined,
  });

  if (actionMode === "log-now" && isScanTarget) {
    if (!guardLogDateAllowed(state.selectedDate)) return;
    if (!confirmPastDayChange(state.selectedDate, t("pastActionLogMeal"))) return;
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
    closeBarcodeAmountModal({ resumeLoop: false });
    if (isCameraModalOpen()) await closeCameraModal(false);
    switchTab("today");
    showToast(t("loggedItem", { title }));
    return;
  }

  if (target === "review") {
    if (!state.reviewItems) state.reviewItems = [];
    state.reviewItems.push(...attachBase([productToItem(prod, grams)]));
    renderReviewCard();
    closeBarcodeAmountModal({ resumeLoop: false });
    if (isCameraModalOpen()) await closeCameraModal(false);
    showToast(t("addedItemToast", { name: prod.name }));
  } else if (target === "recipe") {
    if (!state.recipeDraft) openRecipeEditor();
    state.recipeDraft.items.push(...attachBase([productToItem(prod, grams)]));
    persistRecipeDraft();
    renderRecipeItemsList();
    closeBarcodeAmountModal({ resumeLoop: false });
    showToast(t("addedItemToast", { name: prod.name }));
  } else {
    const item = productToItem(prod, grams);
    addItemsToLiveMeal([item], {
      titleHint: prod.name,
      scaleSummary: t("barcodeComputed"),
      confidence: t("confidenceHigh"),
      thumbUrl: prod.imageUrl || "",
    });
    if (actionMode === "scan-more") {
      renderCamRecentBarcodes();
      closeBarcodeAmountModal({ resumeLoop: false });
      showToast(t("addedItemToast", { name: prod.name }));
      if (!isCameraModalOpen()) {
        await openCameraModal("scan", { initialMode: "barcode" });
      } else {
        state.cameraTarget = "scan";
        state.camMode = "barcode";
        state.camOverlay = null;
        applyCameraModeUi();
      }
      return;
    }
    closeBarcodeAmountModal({ resumeLoop: false });
    if (isCameraModalOpen()) {
      await closeCameraModal(false);
      await switchTab("log");
    }
    showToast(t("addedItemToast", { name: prod.name }));
  }

  if (actionMode === "scan-more") {
    openBarcodeModal(target);
  }
}

async function openProductAiCamera({ ean = "", returnTarget = "scan" } = {}) {
  const s = getSettings();
  if (!s.apiKey) {
    showToast(t("addApiKeySettings"));
    return;
  }
  state.productAiImages = [];
  state.productAiContext = {
    ean: String(ean || "").replace(/\D/g, ""),
    returnTarget: returnTarget === "bucket" ? "scan" : (returnTarget || "scan"),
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
    if (err?.code !== "NOT_FOUND") {
      logAppError("barcode", err, { context: rawCode });
    }
    if (err?.code === "NOT_FOUND" && getSettings().apiKey) {
      showToast(t("barcodeNotFoundOpenCamToast"));
      await openProductAiCamera({
        ean: rawCode,
        returnTarget: state.barcodeTarget || "scan",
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
let camBarcodeLoopDesired = false;

function getCameraQueue() {
  if (state.cameraTarget === "recipe") return state.recipeQueuedImages;
  if (state.cameraTarget === "product-ai") return state.productAiImages;
  return getScanSession().images;
}

function renderCamRecentBarcodes() {
  const strip = document.getElementById("camRecentBarcodesStrip");
  if (!strip) return false;
  const { items } = getRecentBarcodesForMealType(state.mealType, getActiveLang(), 8);
  if (items.length === 0) {
    strip.innerHTML = "";
    strip.classList.add("hidden");
    return false;
  }
  strip.innerHTML = items
    .map((p) => {
      const thumbHtml = p.imageUrl
        ? `<img class="scanned-quick-thumb" src="${escapeHtml(p.imageUrl)}" alt="" loading="lazy" onerror="this.style.display='none'">`
        : "";
      const amtLbl = formatAmountShort(p.lastAmountMode || "pkt", p.lastAmountValue || "1");
      return `
      <button type="button" class="cam-recent-chip" data-cam-recent-ean="${escapeHtml(p.ean)}">
        ${thumbHtml}
        <span class="scanned-quick-name">${escapeHtml(p.name)}</span>
        <span class="scanned-quick-amt">${escapeHtml(amtLbl)}</span>
      </button>`;
    })
    .join("");
  return true;
}

async function renderCameraQuickOverlay(kind) {
  const listEl = document.getElementById("camQuickOverlayList");
  const titleEl = document.getElementById("camQuickOverlayTitle");
  if (!listEl) return;
  if (kind === "recipes") {
    if (titleEl) titleEl.textContent = t("camRecipesTitle");
    const recipes = sortRecipesRecent(await getRecipes());
    if (recipes.length === 0) {
      listEl.innerHTML = `<p class="helper-text" style="color:rgba(255,255,255,0.75);text-align:center;margin:20px 10px">${escapeHtml(t("camRecipesEmpty"))}</p>`;
      return;
    }
    const bookSvg = `<svg class="svg-ico-sm" style="color:var(--emerald);flex-shrink:0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`;
    listEl.innerHTML = recipes
      .map((r) => {
        const totals = r.totals || computeTotalsFromItems(r.items || []);
        const serv = Math.max(0.5, Number(r.servings) || 1);
        const pKcal = Math.round((totals.kcal || 0) / serv);
        const pProt = round1((totals.protein || 0) / serv);
        const thumb = r.imageUrl
          ? `<img class="cam-recipe-thumb" src="${escapeHtml(r.imageUrl)}" alt="" onerror="this.style.display='none'">`
          : `<span class="cam-recipe-ico">${bookSvg}</span>`;
        return `
        <button type="button" class="cam-recipe-row" data-cam-recipe-pick="${escapeHtml(r.id)}">
          ${thumb}
          <span class="cam-fav-pick">
            <strong>${escapeHtml(getLocalizedRecipeField(r, "title"))}</strong>
            <span class="cam-fav-meta"><span>${pKcal} kcal/${escapeHtml(t("unitPortShort"))}</span> ${macroBadge("protein", `${pProt} g`)} ${renderNutriscoreBadge(r.nutriscore, true)}</span>
          </span>
          <svg class="svg-ico-sm" style="opacity:0.7;flex-shrink:0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
        </button>`;
      })
      .join("");
    return;
  }

  if (titleEl) titleEl.textContent = t("camFavsTitle");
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

function clearSmartEanPill() {
  if (state.smartEanTimer) {
    clearTimeout(state.smartEanTimer);
    state.smartEanTimer = null;
  }
  state.smartEanCandidate = null;
  const pill = document.getElementById("camSmartEanPill");
  if (pill) {
    pill.innerHTML = "";
    pill.classList.add("hidden");
  }
}

function renderSmartEanPill(prod) {
  const pill = document.getElementById("camSmartEanPill");
  if (!pill || !prod) return;
  if (state.camMode !== "food" || state.camOverlay || !isCameraModalOpen()) {
    clearSmartEanPill();
    return;
  }
  state.smartEanCandidate = prod;
  const thumbHtml = prod.imageUrl
    ? `<img class="cam-smart-ean-thumb" src="${escapeHtml(prod.imageUrl)}" alt="" onerror="this.style.display='none'">`
    : `<span class="cam-smart-ean-ico" aria-hidden="true">▤</span>`;
  const kcal100 = Math.round(Number(prod.per100g?.kcal) || 0);
  pill.innerHTML = `
    ${thumbHtml}
    <div class="cam-smart-ean-copy">
      <span class="cam-smart-ean-eyebrow">${escapeHtml(t("camSmartEanLabel"))}</span>
      <strong class="cam-smart-ean-name">${escapeHtml(prod.name)}${kcal100 > 0 ? ` · ${kcal100} kcal/100 g` : ""}</strong>
    </div>
    <button type="button" class="cam-smart-ean-add" data-smart-ean-add="1">${escapeHtml(t("camSmartEanAddBtn"))}</button>
    <button type="button" class="cam-smart-ean-dismiss" data-smart-ean-dismiss="1" aria-label="×">×</button>`;
  pill.classList.remove("hidden");
  if (state.smartEanTimer) clearTimeout(state.smartEanTimer);
  state.smartEanTimer = setTimeout(() => {
    clearSmartEanPill();
  }, 9000);
}

let hybridEanLookupInFlight = null;
async function handleHybridBarcodeSpotted(rawCode) {
  if (!isCameraModalOpen() || state.camMode !== "food" || state.camOverlay || state.barcodeAmountContext) return;
  if (hybridEanLookupInFlight === rawCode) return;
  if (state.smartEanCandidate?.ean === rawCode) return;
  hybridEanLookupInFlight = rawCode;
  try {
    const prod = await lookupBarcode(rawCode, getActiveLang());
    if (!isCameraModalOpen() || state.camMode !== "food" || state.camOverlay) return;
    playScanBlip();
    renderSmartEanPill(prod);
  } catch {
    // Silent in passive food camera mode — never interrupt food photography
  } finally {
    if (hybridEanLookupInFlight === rawCode) hybridEanLookupInFlight = null;
  }
}

let camBarcodeLoopMode = null;

function syncBarcodeLoopForCamera() {
  const isScan = state.cameraTarget === "scan" || state.cameraTarget === "bucket";
  const amountOpen = Boolean(state.barcodeAmountContext);
  const recipeOpen = !document.getElementById("recipeLogModal")?.classList.contains("hidden");
  const canScan =
    isCameraModalOpen() &&
    isScan &&
    !state.camOverlay &&
    !amountOpen &&
    !recipeOpen &&
    Boolean(camStream);

  const desiredMode = !canScan ? null : (state.camMode === "barcode" ? "active" : (state.camMode === "food" ? "passive" : null));

  if (desiredMode !== "passive") {
    clearSmartEanPill();
  }

  if (desiredMode && (!camBarcodeLoopDesired || camBarcodeLoopMode !== desiredMode)) {
    stopVideoBarcodeLoop();
    camBarcodeLoopDesired = true;
    camBarcodeLoopMode = desiredMode;
    const vid = document.getElementById("cameraVideo");
    if (desiredMode === "active") {
      startVideoBarcodeLoop(
        vid,
        (code) => handleCameraBarcodeDetected(code),
        (msg) => {
          const el = document.getElementById("camStatusText");
          if (el && state.camMode === "barcode" && !state.camOverlay) {
            el.textContent = msg;
          }
        },
        { passive: false }
      );
    } else {
      startVideoBarcodeLoop(
        vid,
        (code) => handleHybridBarcodeSpotted(code),
        null,
        { passive: true, ignoreStoreWeight: true, cooldownMs: 8000 }
      );
    }
  } else if (!desiredMode && camBarcodeLoopDesired) {
    camBarcodeLoopDesired = false;
    camBarcodeLoopMode = null;
    stopVideoBarcodeLoop();
  }
}

function addProductToAiContext(prod, { amountMode = "ai-context", amountValue = "", editIndex = null } = {}) {
  const sess = getScanSession();
  if (!Array.isArray(sess.scannedProducts)) sess.scannedProducts = [];
  const entry = {
    ...prod,
    amountMode: amountMode || "ai-context",
    amountValue: amountValue !== undefined && amountValue !== null ? String(amountValue) : "",
  };
  if (Number.isInteger(editIndex) && editIndex >= 0 && editIndex < sess.scannedProducts.length) {
    sess.scannedProducts[editIndex] = entry;
  } else {
    const existingIdx = prod?.ean ? sess.scannedProducts.findIndex((p) => p.ean === prod.ean) : -1;
    if (existingIdx >= 0) {
      sess.scannedProducts[existingIdx] = entry;
    } else {
      sess.scannedProducts.push(entry);
    }
  }
  recordRecentBarcode(prod, {
    amountMode: entry.amountMode,
    amountValue: entry.amountValue,
    mealType: state.mealType,
  });
  renderCamContextChips();
  renderCamStrip();
}

function renderCamContextChips() {
  const chipsEl = document.getElementById("camContextChips");
  if (!chipsEl) return;
  const isScan = state.cameraTarget === "scan" || state.cameraTarget === "bucket";
  const hasOverlay = isScan && Boolean(state.camOverlay);
  const prods = isScan && !hasOverlay ? (getScanSession().scannedProducts || []) : [];
  if (prods.length === 0) {
    chipsEl.innerHTML = "";
    chipsEl.classList.add("hidden");
    return;
  }
  chipsEl.classList.remove("hidden");
  chipsEl.innerHTML = prods
    .map((p, i) => {
      const hasExplicitAmt =
        p.amountMode &&
        p.amountMode !== "ai-context" &&
        Number(p.amountValue) > 0;
      const amtSuffix = hasExplicitAmt
        ? ` · ${formatAmountShort(p.amountMode, p.amountValue)}`
        : "";
      return `
      <span class="cam-ctx-chip">
        <button type="button" class="cam-ctx-edit-btn" data-edit-ctx-idx="${i}">✦ ${escapeHtml(p.name)}${escapeHtml(amtSuffix)} ▾</button>
        <button type="button" class="cam-ctx-rm-btn" data-remove-ctx-idx="${i}" aria-label="×">×</button>
      </span>`;
    })
    .join("");
}

async function handleCameraBarcodeDetected(rawCode) {
  camBarcodeLoopDesired = false;
  stopVideoBarcodeLoop();
  const statusEl = document.getElementById("camStatusText");
  if (statusEl) statusEl.textContent = t("searchingProduct", { code: rawCode });
  playScanBlip();

  try {
    const prod = await lookupBarcode(rawCode, getActiveLang());
    state.barcodeTarget = "scan";
    if (state.camBarcodeMode === "context") {
      addProductToAiContext(prod);
      showToast(t("addedToAiContextToast", { name: prod.name }));
      applyCameraModeUi();
      setTimeout(() => {
        if (isCameraModalOpen() && state.camMode === "barcode" && !state.barcodeAmountContext) {
          syncBarcodeLoopForCamera();
        }
      }, 1200);
      return;
    }
    openBarcodeAmountModal(prod);
  } catch (err) {
    if (err?.code !== "NOT_FOUND") {
      logAppError("barcode", err, { context: rawCode });
    }
    if (err?.code === "NOT_FOUND" && getSettings().apiKey) {
      showToast(t("barcodeNotFoundOpenCamToast"));
      state.cameraTarget = "product-ai";
      state.camMode = "food";
      state.camOverlay = null;
      state.productAiImages = [];
      state.productAiContext = {
        ean: String(rawCode || "").replace(/\D/g, ""),
        returnTarget: "scan",
      };
      applyCameraModeUi();
      renderCamStrip();
      return;
    }
    const msg = err?.message || t("barcodeNotFound");
    if (statusEl) statusEl.textContent = msg;
    showToast(msg);
    setTimeout(() => {
      if (isCameraModalOpen() && state.camMode === "barcode" && !state.barcodeAmountContext) {
        syncBarcodeLoopForCamera();
      }
    }, 1500);
  }
}

async function snapBarcodeDigitsInCamera() {
  const vid = document.getElementById("cameraVideo");
  if (!vid || !vid.videoWidth) {
    showToast(t("noActiveScanner"));
    return;
  }
  const s = getSettings();
  if (!s.apiKey) {
    showToast(t("addApiKeySettings"));
    return;
  }
  const statusEl = document.getElementById("camStatusText");
  const shutterBtn = document.getElementById("camShutterBtn");
  if (statusEl) statusEl.textContent = t("readingDigitsAi");
  if (shutterBtn) shutterBtn.disabled = true;
  try {
    const frame = captureVideoFrame(vid, 1280, 0.88);
    const ean = await readBarcodeDigitsFromImage({
      apiKey: s.apiKey,
      model: s.model,
      image: frame,
    });
    if (!ean || ean.length < 7) {
      if (statusEl) statusEl.textContent = t("digitsUnreadable");
      showToast(t("digitsUnreadable"));
      return;
    }
    await handleCameraBarcodeDetected(ean);
  } catch (err) {
    logAppError("barcode-ai", err, { context: "snapBarcodeDigitsInCamera" });
    if (statusEl) statusEl.textContent = err.message || t("aiFailed");
  } finally {
    if (shutterBtn) shutterBtn.disabled = false;
  }
}

function updateCameraTitleBadge() {
  const titleEl = document.getElementById("cameraModalTitle");
  if (!titleEl) return;
  const isScan = state.cameraTarget === "scan" || state.cameraTarget === "bucket";
  const isBarcode = isScan && state.camMode === "barcode";
  const queue = getCameraQueue();
  if (state.cameraTarget === "product-ai") {
    titleEl.textContent = `${t("camProductTitle")} (${queue.length}/${MAX_BUCKET_PHOTOS})`;
  } else if (isBarcode) {
    titleEl.textContent = t("camBarcodeTitle");
  } else {
    titleEl.textContent = `${t("cameraTitle")} (${queue.length}/${MAX_BUCKET_PHOTOS})`;
  }
}

function applyCameraModeUi() {
  const dock = document.getElementById("camModeDock");
  const laserEl = document.getElementById("camLaserLine");
  const overlayEl = document.getElementById("camQuickOverlay");
  const recentEl = document.getElementById("camRecentBarcodesStrip");
  const bmodeSwitch = document.getElementById("camBarcodeModeSwitch");
  const eanBar = document.getElementById("camManualEanBar");
  const tareBtn = document.getElementById("camTareToggleBtn");
  const tareLbl = document.getElementById("camTareToggleLabel");
  const tablewarePill = document.getElementById("camTablewarePill");
  const nativeBtn = document.getElementById("camNativeFallbackBtn");
  const eanToggleBtn = document.getElementById("camManualEanToggleBtn");
  const shutterBtn = document.getElementById("camShutterBtn");
  const galleryBtn = document.getElementById("camGalleryBtn");
  const doneBtn = document.getElementById("camDoneBtn");
  const prodAiBtn = document.getElementById("camProductAiBtn");
  const stripEl = document.getElementById("camStrip");

  const isScan = state.cameraTarget === "scan" || state.cameraTarget === "bucket";
  const isBarcode = isScan && state.camMode === "barcode";
  const hasOverlay = isScan && Boolean(state.camOverlay);
  const queue = getCameraQueue();
  const sess = getScanSession();

  updateCameraTitleBadge();
  if (laserEl) laserEl.classList.toggle("hidden", !(isBarcode && !hasOverlay));
  if (overlayEl) overlayEl.classList.toggle("hidden", !hasOverlay);
  if (eanBar && (!isBarcode || hasOverlay)) eanBar.classList.add("hidden");

  if (bmodeSwitch) {
    bmodeSwitch.classList.toggle("hidden", !(isBarcode && !hasOverlay));
    bmodeSwitch.querySelectorAll("[data-cam-bmode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.camBmode === state.camBarcodeMode);
    });
  }

  renderCamContextChips();

  if (recentEl) {
    const hasRecent = isBarcode && !hasOverlay ? renderCamRecentBarcodes() : false;
    recentEl.classList.toggle("hidden", !hasRecent);
  }
  if (stripEl && isBarcode) {
    stripEl.classList.add("hidden");
  } else if (stripEl && queue.length > 0) {
    stripEl.classList.remove("hidden");
  }

  if (tareBtn) {
    tareBtn.classList.toggle("hidden", !(isScan && !isBarcode));
    tareBtn.classList.toggle("is-tared", Boolean(sess.plateTared));
    tareBtn.classList.toggle("is-untared", !sess.plateTared);
  }
  if (tareLbl) {
    tareLbl.textContent = sess.plateTared ? t("camTareOn") : t("camTareOff");
  }
  if (tablewarePill) {
    const twCount = getTableware().length;
    const showTw = isScan && !isBarcode && !hasOverlay && !sess.plateTared && twCount > 0;
    tablewarePill.classList.toggle("hidden", !showTw);
    if (showTw) {
      tablewarePill.textContent = t("camTablewarePill", { n: twCount });
    }
  }

  if (dock) {
    dock.classList.toggle("hidden", !isScan);
    if (isScan) {
      dock.querySelectorAll("[data-cam-mode]").forEach((btn) => {
        const m = btn.dataset.camMode;
        btn.classList.toggle("active", hasOverlay ? m === state.camOverlay : m === state.camMode);
      });
    }
  }

  if (nativeBtn) nativeBtn.classList.toggle("hidden", isBarcode);
  if (eanToggleBtn) eanToggleBtn.classList.toggle("hidden", !isBarcode);
  if (shutterBtn) shutterBtn.classList.toggle("is-barcode-mode", isBarcode);
  if (prodAiBtn) prodAiBtn.classList.toggle("hidden", !isBarcode);

  const showGalleryRight = isScan && !isBarcode && queue.length === 0;
  if (galleryBtn) galleryBtn.classList.toggle("hidden", !showGalleryRight);
  if (doneBtn) doneBtn.classList.toggle("hidden", isBarcode || showGalleryRight);

  const statusEl = document.getElementById("camStatusText");
  if (statusEl && camStream && !hasOverlay) {
    const ctxCount = (sess.scannedProducts || []).length;
    statusEl.textContent =
      state.cameraTarget === "product-ai"
        ? t("camProductHint")
        : isBarcode
          ? (state.camBarcodeMode === "context" ? t("camBarcodeContextHint") : t("camBarcodeHint"))
          : ctxCount > 0
            ? t("camContextChipsHint", { n: ctxCount })
            : t("camReady");
  }

  syncBarcodeLoopForCamera();
}

function renderCamStrip() {
  const strip = document.getElementById("camStrip");
  const doneBtn = document.getElementById("camDoneBtn");
  const queue = getCameraQueue();
  const isScan = state.cameraTarget === "scan" || state.cameraTarget === "bucket";
  const isBarcode = isScan && state.camMode === "barcode";
  const ctxCount = isScan ? (getScanSession().scannedProducts || []).length : 0;
  updateCameraTitleBadge();
  doneBtn.textContent =
    isScan && queue.length > 0 && ctxCount > 0
      ? t("camAnalyzeWithCtxBtn", { n: queue.length, m: ctxCount })
      : state.cameraTarget === "product-ai" || (isScan && queue.length > 0)
        ? t("camAnalyzeCountBtn", { n: queue.length })
        : t("doneCountBtn", { n: queue.length });
  if (queue.length === 0 || isBarcode) {
    strip.classList.add("hidden");
    if (queue.length === 0) strip.innerHTML = "";
  } else {
    strip.classList.remove("hidden");
    strip.innerHTML = queue
      .map(
        (img, i) => `
      <div class="cam-strip-item">
        <img src="${img.thumbUrl || img.dataUrl}" alt="${i + 1}">
        <button type="button" class="cam-strip-del" data-cam-remove-img="${i}" aria-label="×">×</button>
      </div>`
      )
      .join("");
    strip.scrollLeft = strip.scrollWidth;
  }
  const galleryBtn = document.getElementById("camGalleryBtn");
  const showGalleryRight = isScan && !isBarcode && queue.length === 0;
  if (galleryBtn) galleryBtn.classList.toggle("hidden", !showGalleryRight);
  if (doneBtn) doneBtn.classList.toggle("hidden", isBarcode || showGalleryRight);
}

async function openCameraModal(target = "scan", { initialMode = "food" } = {}) {
  unlockScanAudio();
  state.cameraTarget = target === "bucket" ? "scan" : target;
  state.camMode = state.cameraTarget === "scan" && initialMode === "barcode" ? "barcode" : "food";
  state.camOverlay = null;
  if (state.cameraTarget === "recipe") {
    state.recipeQueuedImages = [];
  } else if (state.cameraTarget === "product-ai") {
    if (!Array.isArray(state.productAiImages)) state.productAiImages = [];
  }
  const queue = getCameraQueue();
  if (queue.length >= MAX_BUCKET_PHOTOS) {
    showToast(t("maxPhotosToast"));
    return;
  }
  await stopLiveScanner();

  const modal = document.getElementById("cameraModal");
  const stage = document.getElementById("cameraStage");
  const statusEl = document.getElementById("camStatusText");
  const fallbackBtn = document.getElementById("camNativeFallbackBtn");
  const shutterBtn = document.getElementById("camShutterBtn");
  const torchBtn = document.getElementById("camTorchBtn");

  camTorchOn = false;
  camBarcodeLoopDesired = false;
  stopVideoBarcodeLoop();
  torchBtn?.classList.add("hidden");
  torchBtn?.classList.remove("is-on");
  document.getElementById("camManualEanBar")?.classList.add("hidden");
  const manualEanInp = document.getElementById("camManualEanInput");
  if (manualEanInp) manualEanInp.value = "";

  stage.classList.remove("is-error");
  fallbackBtn.className = "cam-glass-pill";
  shutterBtn.classList.remove("hidden");
  modal.classList.remove("hidden");
  renderCamStrip();
  applyCameraModeUi();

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
    applyCameraModeUi();
  } catch (err) {
    const isPermErr = ["NotAllowedError", "PermissionDeniedError", "AbortError"].includes(err?.name);
    if (!isPermErr || !state.camPermErrorLogged) {
      logAppError("camera", err, { context: "openCameraModal" });
      if (isPermErr) state.camPermErrorLogged = true;
    }
    stage.classList.add("is-error");
    shutterBtn.classList.add("hidden");
    fallbackBtn.classList.add("is-emphasized");
    const errName = err?.name || t("errorWord");
    statusEl.textContent = t("camBlocked", { err: errName });
  }
}

async function closeCameraModal(commit = false) {
  camBarcodeLoopDesired = false;
  camBarcodeLoopMode = null;
  clearSmartEanPill();
  stopVideoBarcodeLoop();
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
  state.camOverlay = null;
  state.camMode = "food";
  document.getElementById("camQuickOverlay")?.classList.add("hidden");
  document.getElementById("camManualEanBar")?.classList.add("hidden");
  document.getElementById("camLaserLine")?.classList.add("hidden");
  document.getElementById("camRecentBarcodesStrip")?.classList.add("hidden");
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
        state.barcodeTarget = ctx?.returnTarget || "scan";
        showToast(t("productAiAddedToast", { name: prod.name }));
        openBarcodeAmountModal(prod);
      } catch (err) {
        logAppError("product-ai", err, { context: ctx?.ean || "camera" });
        showToast(err.message || t("aiFailed"));
      }
    }
  } else {
    const sess = getScanSession();
    if (commit && sess.images.length > 0) {
      if (state.activeTab !== "log") await switchTab("log");
      runAiAnalysis(false);
    } else if (!commit) {
      state.scanSession = createScanSession();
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
    const rawMsg = String(err?.message || "");
    const friendly = /popup/i.test(rawMsg)
      ? "Google-fönstret blockerades – tryck igen för att synka."
      : /load failed|failed to fetch/i.test(rawMsg)
        ? "Nätverksavbrott vid Drive-synk – försök igen."
        : (rawMsg || t("syncFailed"));
    showToast(friendly);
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

  const now = new Date();
  const nextMonthBtn = document.getElementById("calNextMonthBtn");
  if (nextMonthBtn) {
    nextMonthBtn.disabled =
      state.calYear > now.getFullYear() ||
      (state.calYear === now.getFullYear() && state.calMonth >= now.getMonth());
  }

  const startOffset = (firstOfMonth.getDay() + 6) % 7;
  const gridStart = new Date(state.calYear, state.calMonth, 1 - startOffset);
  const daysInMonth = new Date(state.calYear, state.calMonth + 1, 0).getDate();
  const totalCells = startOffset + daysInMonth > 35 ? 42 : 35;

  const todayKey = toDateKey(now);
  let html = "";
  for (let i = 0; i < totalCells; i++) {
    const dt = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    const dk = toDateKey(dt);
    const isOther = dt.getMonth() !== state.calMonth;
    const isFuture = dk > todayKey;
    const isToday = dk === todayKey;
    const isSelected = dk === state.selectedDate;
    const hasLog = loggedDays.has(dk);
    const hasActiveBonus = getEffectiveDayTargets(dk, "rest", getSettings())._activeBonusKcal > 0;

    const cls = [
      "cal-day",
      isOther ? "is-other-month" : "",
      isFuture ? "is-future" : "",
      isToday ? "is-today" : "",
      isSelected ? "is-selected" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const dots =
      !isFuture && (hasLog || hasActiveBonus)
        ? `<span class="cal-day-dots">${hasLog ? '<i class="dot dot-logged"></i>' : ""}${hasActiveBonus ? '<i class="dot dot-train"></i>' : ""}</span>`
        : `<span class="cal-day-dots"></span>`;

    html += `<button type="button" class="${cls}" data-cal-date="${dk}"${isFuture ? " disabled" : ""}><span>${dt.getDate()}</span>${dots}</button>`;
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
    if (!confirmPastDayChange(meal.dateKey || state.selectedDate, t("pastActionDeleteMeal"))) {
      return null;
    }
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
      },
    };
  }

  const idx = Number(wrapEl.dataset.swipeIdx);
  if (Number.isNaN(idx)) return null;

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
          (Array.isArray(state.reviewItems) && state.reviewItems.length > 0);
        await switchTab("log");
        if (alreadyLog || !hasDraft) {
          openCameraModal("scan");
        }
        return;
      }
      switchTab(targetTab);
    });
  });

  document.getElementById("todayQuickSyncBtn")?.addEventListener("click", runDriveSync);

  const toggleHeroCollapsed = () => {
    state.heroCollapsed = !state.heroCollapsed;
    try {
      localStorage.setItem("macroscale_hero_collapsed_v1", state.heroCollapsed ? "1" : "0");
    } catch {
      // ignore storage error
    }
    applyHeroCollapsedState();
  };
  document.getElementById("heroCollapseBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleHeroCollapsed();
  });
  document.querySelector("#todayHeroCard .hero-kcal-main")?.addEventListener("click", (e) => {
    if (e.target.closest("#healthBurnPill")) return;
    if (state.heroCollapsed) toggleHeroCollapsed();
  });

  const handleCoachToggle = () => {
    const card = document.getElementById("coachCard");
    if (!card) return;
    state.coachExpanded = !state.coachExpanded;
    card.classList.toggle("is-collapsed", !state.coachExpanded);
    document.getElementById("coachToggleRow")?.setAttribute("aria-expanded", String(state.coachExpanded));
    if (state.coachExpanded && state.coachContext && state.coachLoadedSig !== state.coachContext.sig) {
      runDailyCoach();
    }
  };
  document.getElementById("coachToggleRow")?.addEventListener("click", (e) => {
    if (e.target.closest("#coachRefreshBtn")) return;
    handleCoachToggle();
  });
  document.getElementById("coachToggleRow")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      handleCoachToggle();
    }
  });
  document.getElementById("coachRefreshBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    state.coachExpanded = true;
    document.getElementById("coachCard")?.classList.remove("is-collapsed");
    document.getElementById("coachToggleRow")?.setAttribute("aria-expanded", "true");
    runDailyCoach();
  });

  const dismissPrivateNotice = () => {
    try {
      localStorage.setItem("macroscale_notice_ack_v1", "1");
    } catch {}
    document.getElementById("privateUseNoticeModal")?.classList.add("hidden");
  };
  document.getElementById("ackPrivateNoticeBtn")?.addEventListener("click", dismissPrivateNotice);
  document.getElementById("privateUseNoticeModal")?.addEventListener("click", (e) => {
    if (e.target.id === "privateUseNoticeModal") dismissPrivateNotice();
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
    const next = addDays(state.selectedDate, 1);
    if (isFutureDateKey(next)) return;
    state.selectedDate = next;
    renderToday();
  });
  document.getElementById("todayDateLabel").addEventListener("click", openCalendar);
  document.getElementById("energyInfoBtn")?.addEventListener("click", () => {
    document.getElementById("energyInfoModal")?.classList.remove("hidden");
  });

  // Compact Day Comment / Journal Bar
  const openDayNoteEditor = () => {
    const editorEl = document.getElementById("dayNoteEditor");
    const inputEl = document.getElementById("dayNoteInput");
    const displayBtn = document.getElementById("dayNoteDisplayBtn");
    const clearBtn = document.getElementById("dayNoteClearBtn");
    if (!editorEl || !inputEl) return;
    const isOpen = !editorEl.classList.contains("hidden");
    if (isOpen) {
      editorEl.classList.add("hidden");
      displayBtn?.setAttribute("aria-expanded", "false");
      return;
    }
    const existing = getDayNote(state.selectedDate);
    inputEl.value = existing;
    if (clearBtn) clearBtn.classList.toggle("hidden", !existing);
    editorEl.classList.remove("hidden");
    displayBtn?.setAttribute("aria-expanded", "true");
    inputEl.focus();
  };
  document.getElementById("dayNoteDisplayBtn")?.addEventListener("click", openDayNoteEditor);
  document.getElementById("dayNoteCancelBtn")?.addEventListener("click", () => {
    document.getElementById("dayNoteEditor")?.classList.add("hidden");
    document.getElementById("dayNoteDisplayBtn")?.setAttribute("aria-expanded", "false");
  });
  document.getElementById("dayNoteSaveBtn")?.addEventListener("click", () => {
    const val = document.getElementById("dayNoteInput")?.value || "";
    saveDayNote(state.selectedDate, val);
    renderDayNoteBar(state.selectedDate);
    showToast(val.trim() ? t("dayNoteSavedToast") : t("dayNoteClearedToast"));
  });
  document.getElementById("dayNoteClearBtn")?.addEventListener("click", () => {
    saveDayNote(state.selectedDate, "");
    renderDayNoteBar(state.selectedDate);
    showToast(t("dayNoteClearedToast"));
  });

  // Swipe horizontally on Today view to navigate between days
  (() => {
    const todayTab = document.getElementById("tabToday");
    if (!todayTab) return;
    let sx = 0;
    let sy = 0;
    let tracking = false;
    todayTab.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length !== 1) return;
        const tgt = e.target;
        if (tgt.closest(".swipe-wrap, input, textarea, select, button, .chips-scroll")) return;
        sx = e.touches[0].clientX;
        sy = e.touches[0].clientY;
        tracking = true;
      },
      { passive: true }
    );
    todayTab.addEventListener(
      "touchend",
      (e) => {
        if (!tracking || e.changedTouches.length !== 1) return;
        tracking = false;
        const dx = e.changedTouches[0].clientX - sx;
        const dy = e.changedTouches[0].clientY - sy;
        if (Math.abs(dx) < 68 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
        if (dx > 0) {
          state.selectedDate = addDays(state.selectedDate, -1);
          renderToday();
        } else {
          const next = addDays(state.selectedDate, 1);
          if (!isFutureDateKey(next)) {
            state.selectedDate = next;
            renderToday();
          }
        }
      },
      { passive: true }
    );
  })();

  // Smart Hybrid EAN Pill actions inside Food camera
  document.getElementById("camSmartEanPill")?.addEventListener("click", (e) => {
    if (e.target.closest("[data-smart-ean-dismiss]")) {
      clearSmartEanPill();
      return;
    }
    if (e.target.closest("[data-smart-ean-add]")) {
      const prod = state.smartEanCandidate;
      clearSmartEanPill();
      if (!prod) return;
      state.barcodeTarget = "scan";
      openBarcodeAmountModal(prod);
    }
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
    const now = new Date();
    const nextY = state.calMonth === 11 ? state.calYear + 1 : state.calYear;
    const nextM = state.calMonth === 11 ? 0 : state.calMonth + 1;
    if (nextY > now.getFullYear() || (nextY === now.getFullYear() && nextM > now.getMonth())) {
      return;
    }
    state.calYear = nextY;
    state.calMonth = nextM;
    renderCalendar();
  });
  document.getElementById("calJumpTodayBtn").addEventListener("click", () => {
    state.selectedDate = toDateKey(new Date());
    closeCalendar();
    renderToday();
  });
  document.getElementById("calGrid").addEventListener("click", (e) => {
    const cell = e.target.closest("[data-cal-date]");
    if (!cell || cell.disabled) return;
    if (isFutureDateKey(cell.dataset.calDate)) return;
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

  // Expandable quiet meal cards, grouped hierarchy & actions
  document.getElementById("todayMealsList").addEventListener("click", async (e) => {
    const actionBtn = e.target.closest("[data-action]");
    if (actionBtn) {
      e.stopPropagation();
      const action = actionBtn.dataset.action;
      const meals = await getMealsByDate(state.selectedDate);

      if (action === "copy-group") {
        const ids = new Set(String(actionBtn.dataset.groupIds || "").split(",").filter(Boolean));
        const groupMeals = meals.filter((m) => ids.has(m.id));
        if (groupMeals.length === 0) return;
        const now = new Date();
        const todayKey = toDateKey(now);
        const nowTimeStr = now.toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" });
        const baseTs = now.getTime();
        const copiedIds = [];
        for (let idx = 0; idx < groupMeals.length; idx++) {
          const src = groupMeals[idx];
          const copy = {
            id: uid(),
            dateKey: todayKey,
            createdAt: baseTs + idx * 1000,
            timeStr: nowTimeStr,
            mealType: src.mealType,
            title: src.title,
            items: structuredClone(src.items || []),
            totals: structuredClone(src.totals || computeTotalsFromItems(src.items || [])),
            thumbnails: structuredClone(src.thumbnails || []),
          };
          await saveMeal(copy);
          copiedIds.push(copy.id);
        }
        const firstTitle = groupMeals.length > 1
          ? `${displayMealType(groupMeals[0].mealType || "")} (${groupMeals.length})`
          : groupMeals[0].title;
        state.selectedDate = todayKey;
        await renderToday();
        showToast(t("copiedGroupToTodayToast", { title: firstTitle }), {
          duration: 5000,
          onUndo: async () => {
            for (const cid of copiedIds) await deleteMeal(cid);
            await renderToday();
          },
        });
        return;
      }

      if (action === "fav-group") {
        const ids = new Set(String(actionBtn.dataset.groupIds || "").split(",").filter(Boolean));
        const groupMeals = meals.filter((m) => ids.has(m.id));
        if (groupMeals.length === 0) return;
        const combinedItems = groupMeals.flatMap((m) => structuredClone(m.items || []));
        const totals = computeTotalsFromItems(combinedItems);
        const titleParts = [];
        for (const m of groupMeals) {
          const ttl = String(m.title || "").trim();
          if (ttl && !titleParts.includes(ttl)) titleParts.push(ttl);
        }
        const thumbs = groupMeals.flatMap((m) => m.thumbnails || []).filter(Boolean);
        await saveFavorite({
          id: uid(),
          title: titleParts.join(" + ") || groupMeals[0].title,
          items: combinedItems,
          totals: {
            kcal: Math.round(totals.kcal),
            protein: round1(totals.protein),
            carbs: round1(totals.carbs),
            fat: round1(totals.fat),
            fiber: round1(totals.fiber),
          },
          thumbnails: [...new Set(thumbs)].slice(0, 2),
          useCount: 1,
        });
        renderToday();
        showToast(t("mealGroupFavSaved"));
        return;
      }

      const id = actionBtn.dataset.id;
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
        state.scanSession = createScanSession();
        state.reviewItems = attachBase(structuredClone(meal.items || []));
        state.reviewScaleSummary = t("editingSavedMeal");
        state.reviewConfidence = "sparad";
        document.getElementById("reviewMealTitle").value = meal.title;
        switchTab("log");
      }
      return;
    }

    const scrollItemIntoView = (el) => {
      requestAnimationFrame(() => {
        const rect = el.getBoundingClientRect();
        const navH = document.querySelector(".bottom-nav")?.offsetHeight || 64;
        const maxBottom = window.innerHeight - navH - 14;
        if (rect.bottom > maxBottom) {
          const shift = Math.min(rect.bottom - maxBottom, Math.max(0, rect.top - 16));
          if (shift > 0) getAppScroller()?.scrollBy({ top: shift, behavior: "smooth" });
        } else if (rect.top < 14) {
          getAppScroller()?.scrollBy({ top: rect.top - 14, behavior: "smooth" });
        }
      });
    };

    const groupHead = e.target.closest("[data-toggle-group-meta]");
    if (groupHead) {
      const grpCard = groupHead.closest(".tl-card, .meal-group-card");
      if (!grpCard) return;
      grpCard.classList.toggle("is-group-open");
      return;
    }

    const subRow = e.target.closest("[data-toggle-submeal]");
    if (subRow) {
      const subItem = subRow.closest(".tl-scan, .meal-subitem");
      if (!subItem) return;
      const willOpen = !subItem.classList.contains("is-expanded");
      document.querySelectorAll("#todayMealsList .meal-card.is-expanded, #todayMealsList .tl-scan.is-expanded, #todayMealsList .meal-subitem.is-expanded").forEach((el) => {
        if (el !== subItem) el.classList.remove("is-expanded");
      });
      subItem.classList.toggle("is-expanded", willOpen);
      if (willOpen) scrollItemIntoView(subItem);
      return;
    }

    const summaryRow = e.target.closest("[data-toggle-meal]");
    if (summaryRow) {
      const clickedCard = summaryRow.closest(".meal-card");
      if (!clickedCard) return;
      const willOpen = !clickedCard.classList.contains("is-expanded");
      document.querySelectorAll("#todayMealsList .meal-card.is-expanded, #todayMealsList .tl-scan.is-expanded, #todayMealsList .meal-subitem.is-expanded").forEach((el) => {
        if (el !== clickedCard) el.classList.remove("is-expanded");
      });
      clickedCard.classList.toggle("is-expanded", willOpen);
      if (willOpen) scrollItemIntoView(clickedCard);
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

  // Compact Add Pill + Recipe Picker Modal
  document.getElementById("logCompactAddBtn")?.addEventListener("click", () => openCameraModal("scan"));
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

  // Top primary quick action in Logga
  document.getElementById("logCameraBtn").addEventListener("click", () => {
    openCameraModal("scan");
  });

  async function handleQuickAiText() {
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

  document.getElementById("aiQuickTextBtn").addEventListener("click", handleQuickAiText);
  document.getElementById("aiInstructionInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleQuickAiText();
    }
  });

  document.getElementById("camCloseBtn").addEventListener("click", () => closeCameraModal(false));
  document.getElementById("camDoneBtn").addEventListener("click", () => closeCameraModal(true));
  document.getElementById("camShutterBtn").addEventListener("click", () => {
    if ((state.cameraTarget === "scan" || state.cameraTarget === "bucket") && state.camMode === "barcode") {
      snapBarcodeDigitsInCamera();
    } else {
      takeCameraShot();
    }
  });
  document.getElementById("camTareToggleBtn")?.addEventListener("click", () => {
    const sess = getScanSession();
    sess.plateTared = !sess.plateTared;
    applyCameraModeUi();
  });
  document.getElementById("camBarcodeModeSwitch")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-cam-bmode]");
    if (!btn) return;
    state.camBarcodeMode = btn.dataset.camBmode === "context" ? "context" : "weight";
    applyCameraModeUi();
  });
  document.getElementById("camContextChips")?.addEventListener("click", (e) => {
    const rmBtn = e.target.closest("[data-remove-ctx-idx]");
    if (rmBtn) {
      const idx = Number(rmBtn.dataset.removeCtxIdx);
      const sess = getScanSession();
      if (!Number.isNaN(idx) && idx >= 0 && idx < (sess.scannedProducts || []).length) {
        sess.scannedProducts.splice(idx, 1);
        applyCameraModeUi();
        renderCamStrip();
      }
      return;
    }
    const editBtn = e.target.closest("[data-edit-ctx-idx]");
    if (editBtn) {
      const idx = Number(editBtn.dataset.editCtxIdx);
      const prod = getScanSession().scannedProducts?.[idx];
      if (!prod) return;
      camBarcodeLoopDesired = false;
      stopVideoBarcodeLoop();
      state.barcodeTarget = "scan";
      openBarcodeAmountModal(prod, { editContextIdx: idx });
    }
  });
  document.getElementById("camGalleryBtn")?.addEventListener("click", async () => {
    const keepWeigh = [...(getScanSession().scannedProducts || [])];
    const keepTare = getScanSession().plateTared;
    document.getElementById("logGalleryInput").click();
    await closeCameraModal(false);
    state.scanSession.scannedProducts = keepWeigh;
    state.scanSession.plateTared = keepTare;
  });
  document.getElementById("camManualEanToggleBtn")?.addEventListener("click", () => {
    const bar = document.getElementById("camManualEanBar");
    if (!bar) return;
    const willOpen = bar.classList.contains("hidden");
    bar.classList.toggle("hidden", !willOpen);
    if (willOpen) document.getElementById("camManualEanInput")?.focus();
  });
  document.getElementById("camManualEanGoBtn")?.addEventListener("click", () => {
    const code = document.getElementById("camManualEanInput")?.value.trim() || "";
    if (!code) {
      showToast(t("enterEanFirst"));
      return;
    }
    document.getElementById("camManualEanBar")?.classList.add("hidden");
    handleCameraBarcodeDetected(code);
  });
  document.getElementById("camManualEanInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      document.getElementById("camManualEanGoBtn")?.click();
    }
  });
  document.getElementById("camProductAiBtn")?.addEventListener("click", () => {
    const s = getSettings();
    if (!s.apiKey) {
      showToast(t("addApiKeySettings"));
      return;
    }
    const typedEan = document.getElementById("camManualEanInput")?.value.trim() || "";
    state.cameraTarget = "product-ai";
    state.camMode = "food";
    state.camOverlay = null;
    state.productAiImages = [];
    state.productAiContext = {
      ean: typedEan.replace(/\D/g, ""),
      returnTarget: "scan",
    };
    applyCameraModeUi();
    renderCamStrip();
  });
  document.getElementById("camRecentBarcodesStrip")?.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-cam-recent-ean]");
    if (!chip) return;
    const prod = getRecentBarcodes(getActiveLang()).find((p) => p.ean === chip.dataset.camRecentEan);
    if (!prod) return;
    if (state.camBarcodeMode === "context") {
      addProductToAiContext(prod);
      showToast(t("addedToAiContextToast", { name: prod.name }));
      applyCameraModeUi();
      return;
    }
    camBarcodeLoopDesired = false;
    stopVideoBarcodeLoop();
    state.barcodeTarget = "scan";
    openBarcodeAmountModal(prod);
  });
  document.getElementById("camStrip")?.addEventListener("click", (e) => {
    const delBtn = e.target.closest("[data-cam-remove-img]");
    if (!delBtn) return;
    const idx = Number(delBtn.dataset.camRemoveImg);
    const queue = getCameraQueue();
    if (!Number.isNaN(idx) && idx >= 0 && idx < queue.length) {
      queue.splice(idx, 1);
      renderCamStrip();
    }
  });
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
    if (mode === "favorites" || mode === "recipes") {
      state.camOverlay = state.camOverlay === mode ? null : mode;
      if (state.camOverlay) {
        await renderCameraQuickOverlay(state.camOverlay);
      }
      applyCameraModeUi();
      return;
    }
    state.camOverlay = null;
    if (mode === "food" || mode === "barcode") {
      state.camMode = mode;
      applyCameraModeUi();
    }
  });
  document.getElementById("camQuickOverlayCloseBtn")?.addEventListener("click", () => {
    state.camOverlay = null;
    applyCameraModeUi();
  });
  document.getElementById("camQuickOverlayList")?.addEventListener("click", async (e) => {
    const recBtn = e.target.closest("[data-cam-recipe-pick]");
    if (recBtn) {
      const recipes = await getRecipes();
      const rec = recipes.find((r) => r.id === recBtn.dataset.camRecipePick);
      if (rec) {
        state.camOverlay = null;
        applyCameraModeUi();
        openRecipeLogModal(rec, "log");
      }
      return;
    }
    const logBtn = e.target.closest("[data-cam-fav-log]");
    if (logBtn) {
      if (!guardLogDateAllowed(state.selectedDate)) return;
      if (!confirmPastDayChange(state.selectedDate, t("pastActionLogMeal"))) return;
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
    const target = state.cameraTarget || "scan";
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
    await handleImageFiles(files, target);
    await closeCameraModal(true);
  });
  document.getElementById("logGalleryInput").addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length === 0) return;
    await handleImageFiles(files, "scan");
    if (getScanSession().images.length > 0) {
      if (state.activeTab !== "log") await switchTab("log");
      runAiAnalysis(false);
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
      returnTarget: state.barcodeTarget || "scan",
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
    } else if (newMode === "port") {
      const pg = ctx.prod.servingGrams || ctx.prod.pieceGrams;
      ctx.amount = pg > 0 ? String(Math.max(0.5, Math.round((prevGrams / pg) * 2) / 2)) : "1";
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

  document.getElementById("recipeGenAiImgBtn")?.addEventListener("click", async () => {
    const d = state.recipeDraft;
    if (!d) return;
    const s = getSettings();
    if (!s.apiKey) {
      switchTab("settings");
      showToast(t("addApiKeyToast"));
      return;
    }
    const btn = document.getElementById("recipeGenAiImgBtn");
    const prevTxt = btn.textContent;
    btn.disabled = true;
    btn.textContent = t("recipeGenAiImgLoading");
    try {
      const dataUrl = await generateRecipeImage({
        apiKey: s.apiKey,
        title: document.getElementById("recipeTitleInput")?.value.trim() || d.title || "",
        description: document.getElementById("recipeDescInput")?.value.trim() || d.description || "",
        items: d.items || [],
        lang: getActiveLang(),
      });
      d.imageUrl = dataUrl;
      renderRecipePhotoPreview(dataUrl);
      persistRecipeDraft();
      showToast(t("recipeGenAiImgDoneToast"));
    } catch (err) {
      logAppError("recipe-ai-img", err, { context: "generateRecipeImage" });
      showToast(err.message || t("aiFailed"));
    } finally {
      btn.disabled = false;
      btn.textContent = prevTxt;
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
      } else if (action === "gen-img") {
        const s = getSettings();
        if (!s.apiKey) {
          switchTab("settings");
          showToast(t("addApiKeyToast"));
          return;
        }
        const prevTxt = btn.textContent;
        btn.disabled = true;
        btn.textContent = t("recipeGenAiImgLoading");
        try {
          const dataUrl = await generateRecipeImage({
            apiKey: s.apiKey,
            title: getLocalizedRecipeField(rec, "title"),
            description: getLocalizedRecipeField(rec, "description"),
            items: rec.items || [],
            lang: getActiveLang(),
          });
          await saveRecipe({ ...rec, imageUrl: dataUrl });
          await renderRecipesTab();
          showToast(t("recipeGenAiImgDoneToast"));
        } catch (err) {
          logAppError("recipe-ai-img", err, { context: "recipeListGenImg" });
          showToast(err.message || t("aiFailed"));
          btn.disabled = false;
          btn.textContent = prevTxt;
        }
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
            if (shift > 0) getAppScroller()?.scrollBy({ top: shift, behavior: "smooth" });
          } else if (rect.top < 14) {
            getAppScroller()?.scrollBy({ top: rect.top - 14, behavior: "smooth" });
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
      if (isCameraModalOpen()) {
        await closeCameraModal(false);
        await switchTab("log");
      }
      showToast(t("addedPortionLogToast", { title: item.name }));
      return;
    }

    if (target === "review") {
      if (!state.reviewItems) state.reviewItems = [];
      state.reviewItems.push(...attachBase([item]));
      closeRecipeLogModal();
      if (isCameraModalOpen()) {
        await closeCameraModal(false);
        await switchTab("log");
      }
      renderReviewCard();
      showToast(t("addedItemToast", { name: item.name }));
      return;
    }

    const now = new Date();
    if (!guardLogDateAllowed(state.selectedDate)) return;
    if (!confirmPastDayChange(state.selectedDate, t("pastActionLogMeal"))) return;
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
    if (!guardLogDateAllowed(state.selectedDate)) return;
    if (!confirmPastDayChange(state.selectedDate, t("pastActionSaveMeal"))) return;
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

    if (state.aiBaselineSnapshot) {
      const base = state.aiBaselineSnapshot;
      const beforeKcal = Math.round(base.totals?.kcal || 0);
      const afterKcal = Math.round(meal.totals?.kcal || 0);
      const beforeProt = round1(base.totals?.protein || 0);
      const afterProt = round1(meal.totals?.protein || 0);
      const changedItems = [];
      const maxLen = Math.max(base.items.length, cleanItems.length);
      for (let i = 0; i < maxLen; i++) {
        const b = base.items[i];
        const a = cleanItems[i];
        if (!b && a) {
          changedItems.push({ op: "add", name: a.name, grams: Math.round(a.grams || 0) });
        } else if (b && !a) {
          changedItems.push({ op: "del", name: b.name, grams: b.grams });
        } else if (b && a) {
          const ag = Math.round(Number(a.grams) || 0);
          if (b.name !== a.name || Math.abs(ag - b.grams) >= 3 || Math.abs(Math.round(a.kcal || 0) - b.kcal) >= 8) {
            changedItems.push({
              op: "mod",
              beforeName: b.name,
              afterName: a.name,
              beforeGrams: b.grams,
              afterGrams: ag,
            });
          }
        }
      }
      if (changedItems.length > 0 || Math.abs(afterKcal - beforeKcal) >= 10) {
        logEditTelemetry("ai_edit", {
          mealType: meal.mealType,
          beforeTotals: { kcal: beforeKcal, protein: beforeProt },
          afterTotals: { kcal: afterKcal, protein: afterProt },
          kcalDiff: afterKcal - beforeKcal,
          proteinDiff: round1(afterProt - beforeProt),
          beforeCount: base.items.length,
          afterCount: cleanItems.length,
          changedItems: changedItems.slice(0, 8),
        });
      }
      state.aiBaselineSnapshot = null;
    }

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

    for (const p of state.scanSession?.scannedProducts || []) {
      recordRecentBarcode(p, {
        amountMode: p.amountMode || "pkt",
        amountValue: p.amountValue ?? "1",
        mealType: state.mealType,
      });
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

  const setAccentPickerOpen = (open) => {
    const row = document.getElementById("themeRow");
    const toggleBtn = document.getElementById("toggleAccentPickerBtn");
    const tray = document.getElementById("accentPickerDrawer");
    if (!row) return;
    row.classList.toggle("is-accent-open", Boolean(open));
    toggleBtn?.setAttribute("aria-expanded", open ? "true" : "false");
    tray?.setAttribute("aria-hidden", open ? "false" : "true");
  };

  document.getElementById("toggleAccentPickerBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const row = document.getElementById("themeRow");
    const isOpen = Boolean(row?.classList.contains("is-accent-open"));
    setAccentPickerOpen(!isOpen);
  });

  document.getElementById("closeAccentPickerBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    setAccentPickerOpen(false);
  });

  document.addEventListener("click", (e) => {
    const row = document.getElementById("themeRow");
    if (!row?.classList.contains("is-accent-open")) return;
    const modal = document.getElementById("customColorModal");
    const path = typeof e.composedPath === "function" ? e.composedPath() : [];
    const inside = path.length > 0
      ? (path.includes(row) || (modal && path.includes(modal)))
      : (e.target.isConnected && (row.contains(e.target) || Boolean(modal?.contains(e.target))));
    if (!inside) {
      setAccentPickerOpen(false);
    }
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
  document.getElementById("healthActiveBaselineInput")?.addEventListener("change", (e) => {
    const cur = getSettings();
    const val = Math.max(0, Math.round(Number(e.target.value)));
    saveSettings({ ...cur, healthActiveBaselineKcal: Number.isFinite(val) ? val : 250 });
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

  const applySyncedAccentPair = (accentLight, accentDark) => {
    const cur = getSettings();
    const updated = saveSettings({
      ...cur,
      accentLight,
      accentDark,
      accentUpdatedAt: Date.now(),
    });
    applyTheme(updated.theme, updated);
    renderSettingsTab();
  };

  document.getElementById("accentSwatches")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-accent-index]");
    if (!btn) return;
    const idx = Number(btn.dataset.accentIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx >= ACCENT_PRESETS_LIGHT.length) return;
    applySyncedAccentPair(ACCENT_PRESETS_LIGHT[idx], ACCENT_PRESETS_DARK[idx]);
  });

  document.getElementById("accentCustomBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    openCustomColorModal();
  });

  document.getElementById("customColorCloseBtn")?.addEventListener("click", closeCustomColorModal);
  document.getElementById("customColorDoneBtn")?.addEventListener("click", closeCustomColorModal);
  document.getElementById("customColorModal")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closeCustomColorModal();
  });

  const handleCustomSlidersInput = () => {
    const h = Number(document.getElementById("ccHueSlider")?.value || 0);
    const s = Number(document.getElementById("ccSatSlider")?.value || 0) / 100;
    const l = Number(document.getElementById("ccLightSlider")?.value || 50) / 100;
    const rgb = hslToRgb(h, s, l);
    const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
    const { lightHex, darkHex } = syncCustomColorModalUi(hex);
    applySyncedAccentPair(lightHex, darkHex);
  };

  ["ccHueSlider", "ccSatSlider", "ccLightSlider"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", handleCustomSlidersInput);
  });

  document.getElementById("ccHexInput")?.addEventListener("input", (e) => {
    const raw = String(e.target.value || "").trim();
    const hex = raw.startsWith("#") ? raw : `#${raw}`;
    if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return;
    const { lightHex, darkHex } = syncCustomColorModalUi(hex, { updateHexInput: false });
    applySyncedAccentPair(lightHex, darkHex);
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
    const aiProfStatus = document.getElementById("accAiProfileStatus");
    if (aiProfStatus) aiProfStatus.textContent = cleaned ? t("accAiProfileSet") : t("accAiProfileEmpty");
    showToast(t("aiProfileSavedToast"));
  };
  document.getElementById("saveAiProfileBtn").addEventListener("click", saveAiProfileFromInput);
  document.getElementById("aiProfileInput").addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      saveAiProfileFromInput();
    }
  });

  // Saved Tableware (Plates, Bowls & Glasses)
  document.getElementById("scanTablewareBtn")?.addEventListener("click", () => {
    if (!state.editingTablewareId && getTableware().length >= 12) {
      showToast(t("twLimitToast"));
      return;
    }
    document.getElementById("tablewarePhotoInput")?.click();
  });
  document.getElementById("twChangePhotoBtn")?.addEventListener("click", () => {
    document.getElementById("tablewarePhotoInput")?.click();
  });
  document.getElementById("addTablewareManualBtn")?.addEventListener("click", () => {
    if (getTableware().length >= 12) {
      showToast(t("twLimitToast"));
      return;
    }
    openTablewareForm(null);
    document.getElementById("twNameInput")?.focus();
  });
  document.getElementById("twCancelBtn")?.addEventListener("click", () => {
    document.getElementById("tablewareFormWrap")?.classList.add("hidden");
    state.editingTablewareId = null;
    state.editingTablewarePhoto = "";
  });
  document.getElementById("tablewarePhotoInput")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const [thumbDataUrl, compressed] = await Promise.all([
        createThumbnail(file, 260, 0.68),
        compressImage(file, 1024, 0.8),
      ]);
      if (document.getElementById("tablewareFormWrap")?.classList.contains("hidden")) {
        openTablewareForm(null);
      }
      state.editingTablewarePhoto = thumbDataUrl;
      const prev = document.getElementById("twPhotoPreview");
      if (prev) {
        prev.src = thumbDataUrl;
        prev.classList.remove("hidden");
      }
      const s = getSettings();
      if (s.apiKey) {
        showToast(t("twReadingScaleToast"), { duration: 4000 });
        try {
          const res = await analyzeTablewarePhoto({
            apiKey: s.apiKey,
            model: s.model,
            image: compressed,
            lang: getActiveLang(),
          });
          const nameInp = document.getElementById("twNameInput");
          const gramsInp = document.getElementById("twGramsInput");
          const noteInp = document.getElementById("twNoteInput");
          if (nameInp && !nameInp.value.trim() && res.name) nameInp.value = res.name;
          if (gramsInp && res.tareGrams > 0) gramsInp.value = String(res.tareGrams);
          if (noteInp && !noteInp.value.trim() && res.note) noteInp.value = res.note;
          showToast(t("twReadOkToast", { name: res.name || t("twNameLabel"), g: res.tareGrams || 0 }));
        } catch (aiErr) {
          logAppError("tableware-ai", aiErr, { context: "scanTableware" });
          showToast(aiErr.message || t("aiFailed"));
        }
      }
    } catch {
      showToast(t("errorWord"));
    }
  });
  document.getElementById("twSaveBtn")?.addEventListener("click", () => {
    const name = document.getElementById("twNameInput")?.value.trim() || "";
    const tareGrams = Math.round(Number(document.getElementById("twGramsInput")?.value) || 0);
    const note = document.getElementById("twNoteInput")?.value.trim() || "";
    if (!name || tareGrams <= 0) {
      showToast(t("twValidationToast"));
      return;
    }
    const existing = state.editingTablewareId
      ? getTableware().find((x) => x.id === state.editingTablewareId)
      : null;
    if (!existing && getTableware().length >= 12) {
      showToast(t("twLimitToast"));
      return;
    }
    saveTablewareItem({
      id: existing?.id,
      createdAt: existing?.createdAt,
      name,
      tareGrams,
      note,
      imageDataUrl: state.editingTablewarePhoto || existing?.imageDataUrl || "",
    });
    document.getElementById("tablewareFormWrap")?.classList.add("hidden");
    state.editingTablewareId = null;
    state.editingTablewarePhoto = "";
    renderTablewareSection();
    showToast(t("twSavedToast", { name }));
  });
  document.getElementById("tablewareList")?.addEventListener("click", (e) => {
    const editBtn = e.target.closest("[data-edit-tw]");
    if (editBtn) {
      const item = getTableware().find((x) => x.id === editBtn.dataset.editTw);
      if (item) openTablewareForm(item);
      return;
    }
    const delBtn = e.target.closest("[data-del-tw]");
    if (delBtn) {
      deleteTablewareItem(delBtn.dataset.delTw);
      renderTablewareSection();
      showToast(t("twDeletedToast"));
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

  document.getElementById("clearTelemetryBtn")?.addEventListener("click", () => {
    clearEditTelemetry();
    renderTelemetryList();
    showToast(t("telemetryClearedToast"));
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

  ["Protein", "Carbs", "Fat", "Fiber"].forEach((macro) => {
    document.getElementById(`rest${macro}`)?.addEventListener("input", () => {
      const restK = syncTargetKcal("rest");
      document.getElementById("accTargetsStatus").textContent = `${restK} kcal`;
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
    const nextTargets = readGroup("rest");
    saveSettings({
      ...cur,
      restTargets: nextTargets,
      trainingTargets: nextTargets,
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
      trainingTargets: DEFAULT_SETTINGS.restTargets,
    });
    renderSettingsTab();
    renderToday();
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
  requestAnimationFrame(() => {
    syncStandaloneViewportHeight();
    getAppScroller()?.scrollTo(0, 0);
    window.scrollTo(0, 0);
  });
});

window.matchMedia?.("(prefers-color-scheme: dark)")?.addEventListener?.("change", () => {
  const s = getSettings();
  if ((s.theme || "auto") === "auto") applyTheme("auto", s);
});

const handleViewportChange = () => {
  updatePortraitLock();
  syncStandaloneViewportHeight();
};
window.addEventListener("orientationchange", handleViewportChange);
window.screen?.orientation?.addEventListener?.("change", handleViewportChange);
window.addEventListener("resize", handleViewportChange);

document.addEventListener("focusout", () => {
  setTimeout(() => {
    window.scrollTo(0, 0);
    syncStandaloneViewportHeight();
  }, 60);
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    state.lastHiddenAt = Date.now();
  } else {
    syncStandaloneViewportHeight();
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
    syncStandaloneViewportHeight();
    getAppScroller()?.scrollTo(0, 0);
    window.scrollTo(0, 0);
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

(async () => {
  const settings = getSettings();
  applyTheme(settings.theme, settings);
  syncStandaloneViewportHeight();
  setActiveLang(settings.language);
  applyStaticTranslations();
  try {
    if (!localStorage.getItem("macroscale_notice_ack_v1")) {
      document.getElementById("privateUseNoticeModal")?.classList.remove("hidden");
    }
  } catch {}
  document.querySelectorAll(".version-pill").forEach((el) => {
    el.textContent = `v${APP_VERSION}`;
  });
  updatePortraitLock();
  try {
    window.screen?.orientation?.lock?.("portrait")?.catch?.(() => {});
  } catch {
    // ignore unsupported orientation lock
  }
  ensureExampleRecipe().catch(() => {});
  handleHealthUrlParams();
  initEvents();
  renderToday();
  fetchHealthFromWebhook({ silent: true });
  loadPicadeliCatalog().then(() => {
    if (state.activeTab === "today") renderToday();
  });
})();
