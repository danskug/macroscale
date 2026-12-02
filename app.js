import {
  DEFAULT_SETTINGS,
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
  clearAllData,
  exportPayload,
  importBackup,
  getSyncSnapshot,
  applySyncedState,
} from "./db.js";
import {
  compressImage,
  createThumbnail,
  captureVideoFrame,
  extractPhotoTimestamp,
  analyzeMealImages,
  analyzeRecipeIngredients,
  readBarcodeDigitsFromImage,
  testApiKey,
} from "./gemini.js";
import {
  lookupBarcode,
  getBarcodeVideoEl,
  startLiveScanner,
  stopLiveScanner,
} from "./barcode.js";
import { syncWithGoogleDrive } from "./driveSync.js";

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
  const short = dt.toLocaleDateString("sv-SE", { day: "numeric", month: "short" });
  if (dateKey === todayKey) return `Idag, ${short}`;
  if (dateKey === yestKey) return `Igår, ${short}`;
  return dt.toLocaleDateString("sv-SE", { weekday: "short", day: "numeric", month: "short" });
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

function createBucket(index = 1) {
  return {
    id: uid(),
    label: `Omgång ${index}`,
    plateTared: true,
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
  cameraTarget: "bucket", // "bucket" | "recipe"
  barcodeTarget: "bucket", // "bucket" | "review" | "recipe"
  editingMealId: null,
  editingMealCreatedAt: null,
  stagedRecipeItems: [], // { id, recipeId, name, grams, kcal, protein, carbs, fat, fiber, basis }
  recipePickerTarget: "log", // "log" | "review"
  reviewItems: null,
  reviewScaleSummary: "",
  reviewConfidence: "medel",
  recipeView: "list", // "list" | "editor"
  recipeDraft: null,
  recipeLogContext: null,
  isAnalyzing: false,
};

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
  return `<div class="swipe-wrap${small ? " swipe-wrap-sm" : ""}" ${attrs}><div class="swipe-bg" aria-hidden="true">Ta bort</div><div class="swipe-fg">${innerHtml}</div></div>`;
}

function capitalizeWord(str) {
  const s = String(str || "");
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
}

function updateTodayHeader(dateKey) {
  const todayKey = toDateKey(new Date());
  const yestKey = addDays(todayKey, -1);
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  const eyebrow = dt
    .toLocaleDateString("sv-SE", { weekday: "long", day: "numeric", month: "short" })
    .replace(".", "")
    .toUpperCase();
  document.getElementById("todayEyebrow").textContent = eyebrow;

  let heading = capitalizeWord(dt.toLocaleDateString("sv-SE", { weekday: "long" }));
  if (dateKey === todayKey) {
    const h = new Date().getHours();
    if (h >= 5 && h <= 9) heading = "Godmorgon Daniel";
    else if (h >= 10 && h <= 16) heading = "Hej Daniel";
    else if (h >= 17 && h <= 22) heading = "Godkväll Daniel";
    else heading = "Godnatt Daniel";
  } else if (dateKey === yestKey) {
    heading = "Igår";
  }
  document.getElementById("todayHeading").textContent = heading;
}

// ---------- Navigation ----------
function switchTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll(".tab-panel").forEach((el) => {
    el.classList.toggle("active", el.dataset.tab === tabName);
  });
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.nav === tabName);
  });

  if (tabName === "today") renderToday();
  if (tabName === "log") renderLogTab();
  if (tabName === "recipes") renderRecipesTab();
  if (tabName === "week") renderWeekTab();
  if (tabName === "settings") renderSettingsTab();
}

// ---------- Today View ----------
async function renderToday() {
  const settings = getSettings();
  state.dayMode = await getDayMode(state.selectedDate);
  const targets = state.dayMode === "training" ? settings.trainingTargets : settings.restTargets;
  const meals = await getMealsByDate(state.selectedDate);

  updateTodayHeader(state.selectedDate);
  document.getElementById("todayDateText").textContent = formatDateLabel(state.selectedDate);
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
  document.getElementById("kcalConsumed").textContent = String(kcalDone);
  document.getElementById("kcalTarget").textContent = String(targets.kcal);
  document.getElementById("kcalRemaining").textContent =
    rem >= 0 ? `${rem} kcal` : `+${Math.abs(rem)} kcal`;

  // SVG circle r = 52 -> circumference = 326.73
  const circ = 326.73;
  const ratio = Math.min(1, Math.max(0, kcalDone / Math.max(1, targets.kcal)));
  const ring = document.getElementById("kcalRingFill");
  ring.style.strokeDashoffset = String(circ * (1 - ratio));
  ring.style.stroke = kcalDone > targets.kcal * 1.08 ? "var(--amber)" : "var(--emerald)";

  // Protein Hero
  const pDone = round1(totals.protein);
  const pRem = round1(targets.protein - pDone);
  document.getElementById("proteinVal").textContent = `${pDone} / ${targets.protein} g`;
  document.getElementById("proteinRem").textContent =
    pRem > 0 ? `${pRem} g kvar till mål` : `Mål uppnått (+${Math.abs(pRem)} g)`;
  const pPct = Math.min(100, Math.round((pDone / Math.max(1, targets.protein)) * 100));
  document.getElementById("proteinBar").style.width = `${pPct}%`;

  // Mini bars (Carbs, Fat, Fiber)
  const setMiniBar = (valId, barId, cur, tgt) => {
    const c = Math.round(cur);
    document.getElementById(valId).textContent = `${c}/${tgt}g`;
    const pct = Math.min(100, Math.round((cur / Math.max(1, tgt)) * 100));
    document.getElementById(barId).style.width = `${pct}%`;
  };
  setMiniBar("carbsVal", "carbsBar", totals.carbs, targets.carbs);
  setMiniBar("fatVal", "fatBar", totals.fat, targets.fat);
  setMiniBar("fiberVal", "fiberBar", totals.fiber, targets.fiber);

  // Favorites quick strip
  const favs = await getFavorites();
  const favBlock = document.getElementById("favoritesStripBlock");
  const favStrip = document.getElementById("favoritesStrip");
  if (favs.length === 0) {
    favBlock.classList.add("hidden");
  } else {
    favBlock.classList.remove("hidden");
    favStrip.innerHTML = favs
      .map(
        (f) => `
      <button type="button" class="fav-chip" data-fav-id="${escapeHtml(f.id)}">
        <span class="fav-chip-title">+ ${escapeHtml(f.title)}</span>
        <span class="fav-chip-meta">${Math.round(f.totals.kcal)} kcal</span>
      </button>`
      )
      .join("");
  }

  // Quiet Expandable 1-Row Meal Cards
  const listEl = document.getElementById("todayMealsList");
  if (meals.length === 0) {
    listEl.innerHTML = `<div class="empty-state">Inga måltider loggade ännu.<br>Tryck på <strong>Logga</strong> nedan för att börja.</div>`;
    return;
  }

  const plateIconSvg = `<svg class="svg-ico" style="width:20px;height:20px;color:var(--muted)" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/></svg>`;
  const starSvg = `<svg class="svg-ico-sm" style="opacity:1" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
  const editSvg = `<svg class="svg-ico-sm" style="opacity:1" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`;
  const trashSvg = `<svg class="svg-ico-sm" style="opacity:1" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`;

  listEl.innerHTML = meals
    .map((m) => {
      const thumbHtml =
        m.thumbnails && m.thumbnails.length > 0
          ? `<img src="${m.thumbnails[0]}" alt="${escapeHtml(m.title)}" class="meal-thumb">`
          : `<div class="meal-thumb-placeholder">${plateIconSvg}</div>`;
      const timeStr = m.timeStr || "";
      const itemsText = (m.items || [])
        .map((it) => `${escapeHtml(it.name)} (${Math.round(it.grams)} g · ${Math.round(it.kcal)} kcal)`)
        .join(" · ");

      const cardHtml = `
      <article class="meal-card" data-meal-id="${escapeHtml(m.id)}">
        <div class="meal-summary-row" data-toggle-meal="${escapeHtml(m.id)}">
          ${thumbHtml}
          <div class="meal-info">
            <h3 class="meal-title">${escapeHtml(m.title)}</h3>
            <div class="meal-meta">${escapeHtml(m.mealType)}${timeStr ? ` · ${escapeHtml(timeStr)}` : ""}</div>
          </div>
          <div class="meal-right-nums">
            <span class="meal-kcal-num">${Math.round(m.totals.kcal)} kcal</span>
            <span class="meal-prot-num">${round1(m.totals.protein)} g P</span>
          </div>
        </div>
        <div class="meal-drawer">
          ${itemsText ? `<div class="meal-items-preview">${itemsText}</div>` : ""}
          <div class="meal-items-preview">K ${round1(m.totals.carbs)}g · F ${round1(m.totals.fat)}g · Fib ${round1(m.totals.fiber)}g</div>
          <div class="meal-actions-row">
            <button type="button" class="icon-action-btn" data-action="fav" data-id="${escapeHtml(m.id)}">${starSvg}<span>Favorit</span></button>
            <button type="button" class="icon-action-btn" data-action="edit" data-id="${escapeHtml(m.id)}">${editSvg}<span>Redigera</span></button>
            <button type="button" class="icon-action-btn" style="color:var(--rose)" data-action="del" data-id="${escapeHtml(m.id)}">${trashSvg}<span>Ta bort</span></button>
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
  return hasAnyBucketContent() || (state.stagedRecipeItems && state.stagedRecipeItems.length > 0);
}

function getAllLogThumbnails() {
  return (state.buckets || [])
    .flatMap((b) => b.images || [])
    .map((img) => img.thumbUrl || img.dataUrl)
    .filter(Boolean)
    .slice(0, 2);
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
        `<button type="button" class="recipe-quick-chip" data-quick-recipe="${escapeHtml(r.id)}">${bookIco}<span>${escapeHtml(r.title)}</span></button>`
    )
    .join("");
}

function renderStagedRecipes() {
  const wrap = document.getElementById("stagedRecipesWrap");
  const list = document.getElementById("stagedRecipesList");
  const items = state.stagedRecipeItems || [];
  if (items.length === 0) {
    wrap.classList.add("hidden");
    list.innerHTML = "";
    return;
  }
  wrap.classList.remove("hidden");
  list.innerHTML = items
    .map((it, idx) => {
      const rowHtml = `
      <div class="staged-recipe-row">
        <div class="staged-recipe-info">
          <div class="staged-recipe-name">${escapeHtml(it.name)} (${Math.round(it.grams)} g)</div>
          <div class="staged-recipe-meta">${Math.round(it.kcal)} kcal · ${round1(it.protein)} g P · recept</div>
        </div>
        <button type="button" class="text-btn" style="color:var(--rose)" data-remove-staged="${idx}" aria-label="Ta bort">×</button>
      </div>`;
      return wrapSwipe(rowHtml, `data-swipe-type="staged" data-swipe-idx="${idx}"`, true);
    })
    .join("");
}

// ---------- Log & Review View ----------
function renderLogTab() {
  const settings = getSettings();
  document.getElementById("missingKeyBanner").classList.toggle("hidden", Boolean(settings.apiKey));

  document.querySelectorAll(".type-pill").forEach((b) => {
    b.classList.toggle("active", b.dataset.type === state.mealType);
  });

  const isEditing = Boolean(state.editingMealId);
  document.getElementById("logFormHeading").textContent = isEditing ? "Redigera" : "Logga";
  document.getElementById("cancelEditBtn").classList.toggle("hidden", !isEditing);
  document.getElementById("manualEntryBtn").classList.toggle("hidden", isEditing);

  renderLogRecipeStrip();
  renderStagedRecipes();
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
  const baseStr = `Per 100g: ${sp.per100g.kcal} kcal · ${sp.per100g.protein}g P`;
  if (resolved) return `${baseStr} · = ${resolved} g`;
  if (mode === "pkt") return `${baseStr} · helt paket`;
  if (mode === "st") return `${baseStr} · AI räknar styckvikt`;
  return `${baseStr} · läs från våg`;
}

function updateLogActionsVisibility() {
  const wrap = document.getElementById("analyzeActionsWrap");
  const label = document.getElementById("analyzeBtnLabel");
  const directBtn = document.getElementById("useScannedDirectBtn");
  const nonEmpty = (state.buckets || []).filter((b) => isBucketNonEmpty(b));
  const stagedCount = (state.stagedRecipeItems || []).length;

  if (nonEmpty.length === 0 && stagedCount === 0) {
    wrap.classList.add("hidden");
    directBtn.classList.add("hidden");
    return;
  }

  wrap.classList.remove("hidden");
  const totalScans = nonEmpty.reduce((s, b) => s + (b.scannedProducts?.length || 0), 0);
  const totalImgs = nonEmpty.reduce((s, b) => s + (b.images?.length || 0), 0);
  const totalWeighed = nonEmpty.reduce(
    (s, b) => s + (b.weighedItems?.length || 0) + (b.draftName?.trim() ? 1 : 0),
    0
  );
  const allScansResolved = nonEmpty
    .flatMap((b) => b.scannedProducts || [])
    .every((p) => resolveScannedGrams(p) > 0);
  const needsAi = totalImgs > 0 || totalWeighed > 0 || (totalScans > 0 && !allScansResolved);

  if (!state.isAnalyzing) {
    if (!needsAi) {
      label.textContent = "Granska & spara";
    } else {
      label.textContent = nonEmpty.length > 1 ? `Analysera ${nonEmpty.length} omgångar med AI` : "Analysera med AI";
    }
  }

  const allScansFallbackOk = nonEmpty
    .flatMap((b) => b.scannedProducts || [])
    .every((p) => resolveScannedGrams(p) > 0 || p.defaultGrams > 0);
  directBtn.classList.toggle(
    "hidden",
    !(totalScans > 0 && totalImgs === 0 && totalWeighed === 0 && stagedCount === 0 && allScansFallbackOk && needsAi)
  );
}

function renderBuckets() {
  const container = document.getElementById("logBucketsList");
  const multi = state.buckets.length > 1;

  container.innerHTML = state.buckets
    .map((b, idx) => {
      b.label = `Omgång ${idx + 1}`;
      const counts = [];
      if (b.images.length) counts.push(`${b.images.length} foto`);
      if (b.scannedProducts.length) counts.push(`${b.scannedProducts.length} kod`);
      if (b.weighedItems.length) counts.push(`${b.weighedItems.length} vara`);

      const queueHtml = b.images.length
        ? `<div class="photo-queue">${b.images
            .map((img, i) => {
              const tStr = img.capturedAt
                ? new Date(img.capturedAt).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" })
                : "";
              return `
                <div class="queue-item">
                  <img src="${img.thumbUrl || img.dataUrl}" alt="Bild ${i + 1}">
                  <span class="queue-num">${i + 1}</span>
                  ${tStr ? `<span class="queue-time">${tStr}</span>` : ""}
                  <button type="button" class="queue-del" data-bucket-id="${b.id}" data-remove-img="${i}" aria-label="Ta bort bild">×</button>
                </div>`;
            })
            .join("")}</div>`
        : "";

      const scannedHtml = b.scannedProducts.length
        ? `<div class="scanned-list">${b.scannedProducts
            .map((p, i) => {
              const mode = p.amountMode || "pkt";
              const valStr = p.amountValue !== undefined ? p.amountValue : (p.userGrams || "1");
              const rowHtml = `
              <div class="scanned-item scanned-item-stack">
                <div class="scanned-top-row">
                  <div class="scanned-name">${escapeHtml(p.name)}</div>
                  <button type="button" class="text-btn" style="color:var(--rose)" data-bucket-id="${b.id}" data-remove-scan="${i}" aria-label="Ta bort">×</button>
                </div>
                <div class="scanned-bottom-row">
                  <div class="scanned-sub" data-scan-hint="${b.id}:${i}">${escapeHtml(formatScannedHint(p))}</div>
                  <div class="unit-controls">
                    <input type="number" inputmode="decimal" step="any" class="unit-num-input" data-bucket-id="${b.id}" data-scan-val="${i}" value="${escapeHtml(valStr)}" placeholder="${mode === "g" ? "Våg/g" : "Antal"}" aria-label="Mängd">
                    <select class="unit-select" data-bucket-id="${b.id}" data-scan-unit="${i}" aria-label="Enhet">
                      <option value="pkt"${mode === "pkt" ? " selected" : ""}>pkt</option>
                      <option value="st"${mode === "st" ? " selected" : ""}>st</option>
                      <option value="g"${mode === "g" ? " selected" : ""}>g</option>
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
                <input type="number" inputmode="decimal" step="any" class="unit-num-input" data-bucket-id="${b.id}" data-weighed-val="${i}" value="${amt ? escapeHtml(amt) : ""}" placeholder="0" aria-label="Mängd">
                <select class="unit-select" data-bucket-id="${b.id}" data-weighed-unit="${i}" aria-label="Enhet">
                  <option value="pkt"${unit === "pkt" ? " selected" : ""}>pkt</option>
                  <option value="st"${unit === "st" ? " selected" : ""}>st</option>
                  <option value="g"${unit === "g" ? " selected" : ""}>g</option>
                </select>
                <button type="button" class="text-btn" style="color:var(--rose)" data-bucket-id="${b.id}" data-remove-weighed="${i}" aria-label="Ta bort">×</button>
              </div>`;
              return wrapSwipe(rowHtml, `data-swipe-type="weighed" data-swipe-bucket="${b.id}" data-swipe-idx="${i}"`, true);
            })
            .join("")}</div>`
        : "";

      const clearOrDelBtn = multi
        ? `<button type="button" class="text-btn" style="color:var(--rose)" data-bucket-action="remove-bucket" data-bucket-id="${b.id}">Ta bort</button>`
        : isBucketNonEmpty(b)
          ? `<button type="button" class="text-btn" style="color:var(--muted)" data-bucket-action="clear-bucket" data-bucket-id="${b.id}">Rensa</button>`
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
            <span>Tarat tallrik/skål före</span>
          </span>
          <span class="tare-hint">${b.plateTared ? "Ren matvikt" : "Ej tarad (räknar bort tallrik)"}</span>
        </label>

        <div class="photo-actions bucket-photo-actions">
          <button type="button" class="photo-btn photo-btn-primary" data-bucket-action="camera" data-bucket-id="${b.id}">
            <svg class="svg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
            <span>Ta foto</span>
          </button>
          <button type="button" class="photo-btn photo-btn-laser" data-bucket-action="barcode" data-bucket-id="${b.id}">
            <svg class="svg-ico" viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5v14M7 5v14M11 5v14M16 5v14M21 5v14" stroke="currentColor"/><line x1="1" y1="12" x2="23" y2="12" stroke="#ff453a" stroke-width="2.4"/></svg>
            <span>Skanna kod</span>
          </button>
          <button type="button" class="photo-btn photo-btn-secondary" data-bucket-action="gallery" data-bucket-id="${b.id}">
            <svg class="svg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
            <span>Välj bilder</span>
          </button>
        </div>

        <div class="native-cam-row">
          <button type="button" class="text-btn native-cam-link" data-bucket-action="native-cam" data-bucket-id="${b.id}">eller öppna systemkameran</button>
        </div>

        ${queueHtml}
        ${scannedHtml}
        ${weighedHtml}

        <div class="weighed-add-box">
          <input type="text" class="input-field input-compact" data-draft-name="${b.id}" value="${escapeHtml(b.draftName)}" placeholder="Lägg till vara (t.ex. Ägg, Buljongtärning, Ris)">
          <div class="weighed-add-row">
            <input type="number" inputmode="decimal" step="any" class="input-field input-compact" data-draft-amount="${b.id}" value="${escapeHtml(b.draftAmount)}" placeholder="${draftUnit === "g" ? "g" : "Antal"}">
            <select class="unit-select" data-draft-unit="${b.id}" aria-label="Enhet">
              <option value="pkt"${draftUnit === "pkt" ? " selected" : ""}>Helt pkt</option>
              <option value="st"${draftUnit === "st" ? " selected" : ""}>Styck</option>
              <option value="g"${draftUnit === "g" ? " selected" : ""}>Gram</option>
            </select>
            <button type="button" class="btn btn-secondary btn-sm" data-bucket-action="add-weighed" data-bucket-id="${b.id}">+ Lägg till</button>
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
  const t = computeTotalsFromItems(state.reviewItems);
  document.getElementById("revKcal").textContent = String(Math.round(t.kcal));
  document.getElementById("revProtein").textContent = `${round1(t.protein)}g`;
  document.getElementById("revCarbs").textContent = `${round1(t.carbs)}g`;
  document.getElementById("revFat").textContent = `${round1(t.fat)}g`;
  document.getElementById("revFiber").textContent = `${round1(t.fiber)}g`;
}

function renderItemEditorRow(it, idx) {
  return `
    <div class="item-editor" data-item-idx="${idx}">
      <div class="item-compact-row">
        <input type="text" class="item-name-input" data-field="name" data-idx="${idx}" value="${escapeHtml(it.name)}">
        <div class="item-grams-wrap">
          <input type="number" step="1" class="item-grams-input" data-field="grams" data-idx="${idx}" value="${round1(it.grams)}">
          <span>g</span>
        </div>
      </div>
      <div class="item-inline-meta">
        <span class="item-inline-summary" data-summary-idx="${idx}">${Math.round(it.kcal)} kcal · ${round1(it.protein)} g P</span>
        <button type="button" class="text-btn" data-toggle-adv="${idx}">Redigera makron</button>
      </div>
      <div class="item-adv-drawer">
        <div class="item-macros-grid">
          <div class="mini-macro-box"><label>Kcal</label><input type="number" class="mini-macro-input" data-field="kcal" data-idx="${idx}" value="${Math.round(it.kcal)}"></div>
          <div class="mini-macro-box"><label>P (g)</label><input type="number" step="0.1" class="mini-macro-input" data-field="protein" data-idx="${idx}" value="${round1(it.protein)}"></div>
          <div class="mini-macro-box"><label>K (g)</label><input type="number" step="0.1" class="mini-macro-input" data-field="carbs" data-idx="${idx}" value="${round1(it.carbs)}"></div>
          <div class="mini-macro-box"><label>F (g)</label><input type="number" step="0.1" class="mini-macro-input" data-field="fat" data-idx="${idx}" value="${round1(it.fat)}"></div>
          <div class="mini-macro-box"><label>Fib (g)</label><input type="number" step="0.1" class="mini-macro-input" data-field="fiber" data-idx="${idx}" value="${round1(it.fiber)}"></div>
        </div>
        <div class="item-foot-row">
          <span>Källa: ${escapeHtml(it.basis || "uppskattning")}</span>
          <button type="button" class="text-btn" style="color:var(--rose)" data-del-item="${idx}">Ta bort rad</button>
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
  if (sumSpan) sumSpan.textContent = `${Math.round(item.kcal)} kcal · ${round1(item.protein)} g P`;
  onAfterChange({ nameOnly: false });
}

function renderReviewCard() {
  const card = document.getElementById("reviewCard");
  if (!state.reviewItems) {
    card.classList.add("hidden");
    return;
  }
  card.classList.remove("hidden");

  const confBadge = document.getElementById("confidenceBadge");
  confBadge.textContent = state.reviewConfidence ? `Säkerhet: ${state.reviewConfidence}` : "Granska";

  const scaleEl = document.getElementById("scaleSummaryText");
  if (state.reviewScaleSummary) {
    scaleEl.textContent = state.reviewScaleSummary;
    scaleEl.classList.remove("hidden");
  } else {
    scaleEl.classList.add("hidden");
  }

  document.getElementById("recalcBox").classList.toggle("hidden", !hasAnyLogInput());

  const list = document.getElementById("reviewItemsList");
  list.innerHTML = state.reviewItems
    .map((it, idx) => wrapSwipe(renderItemEditorRow(it, idx), `data-swipe-type="review-item" data-swipe-idx="${idx}"`, true))
    .join("");

  updateReviewTotalsOnly();
}

async function handleImageFiles(fileList, target = "bucket", bucketId = null) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;

  const bucket = target === "recipe" ? null : getBucketById(bucketId || state.activeBucketId);
  const queue = target === "recipe" ? state.recipeQueuedImages : bucket.images;
  const remainingSlots = 6 - queue.length;
  if (remainingSlots <= 0) {
    showToast("Max 6 bilder per omgång.");
    return;
  }

  for (const file of files.slice(0, remainingSlots)) {
    try {
      const [compressed, thumbUrl, capturedAt] = await Promise.all([
        compressImage(file, 1280, 0.82),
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

async function runAiAnalysis(isRecalc = false) {
  if (state.isAnalyzing) return;
  const settings = getSettings();
  const errBox = document.getElementById("analyzeErrorBox");
  errBox.classList.add("hidden");

  flushBucketDrafts();
  const nonEmptyBuckets = state.buckets.filter((b) => isBucketNonEmpty(b));
  const stagedClean = (state.stagedRecipeItems || []).map(({ id, recipeId, ...rest }) => rest);
  if (nonEmptyBuckets.length === 0 && stagedClean.length === 0) {
    showToast("Lägg till recept, bilder, skannade varor eller vägda ingredienser först.");
    return;
  }

  const deterministicItems = [];
  const aiBuckets = [];

  if (isRecalc) {
    aiBuckets.push(...nonEmptyBuckets);
  } else {
    for (const b of nonEmptyBuckets) {
      const pureBarcode =
        b.images.length === 0 &&
        b.weighedItems.length === 0 &&
        b.scannedProducts.length > 0 &&
        b.scannedProducts.every((p) => resolveScannedGrams(p) > 0);
      if (pureBarcode) {
        for (const p of b.scannedProducts) {
          deterministicItems.push(productToItem(p, resolveScannedGrams(p)));
        }
      } else {
        aiBuckets.push(b);
      }
    }
  }

  if (aiBuckets.length === 0 && (stagedClean.length > 0 || deterministicItems.length > 0)) {
    const allDirect = [...stagedClean, ...deterministicItems];
    const titleSuggestion =
      allDirect.length === 1
        ? allDirect[0].name
        : `${allDirect.map((i) => i.name.split(" (")[0]).slice(0, 2).join(" + ")}`;
    document.getElementById("reviewMealTitle").value = titleSuggestion;
    state.reviewScaleSummary = stagedClean.length && deterministicItems.length
      ? "Receptportion + skannad vara"
      : stagedClean.length
        ? "Beräknat från recept"
        : "Beräknat exakt från skannad kod + våg";
    state.reviewConfidence = "hög";
    state.reviewItems = attachBase(allDirect);
    renderReviewCard();
    document.getElementById("reviewCard").scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }

  if (!settings.apiKey) {
    switchTab("settings");
    showToast("Lägg in din Gemini API-nyckel först.");
    return;
  }

  const analyzeBtn = document.getElementById("analyzeBtn");
  const analyzeLabel = document.getElementById("analyzeBtnLabel");
  const analyzeIco = document.getElementById("analyzeBtnIco");
  const recalcBtn = document.getElementById("recalcBtn");
  state.isAnalyzing = true;
  analyzeBtn.disabled = true;
  recalcBtn.disabled = true;
  analyzeIco.classList.add("spin");
  analyzeLabel.textContent = isRecalc
    ? "Räknar om..."
    : `Analyserar ${nonEmptyBuckets.length > 1 ? `${nonEmptyBuckets.length} omgångar` : "omgång"}...`;

  try {
    const correctionNote = isRecalc ? document.getElementById("recalcInput").value : "";
    const previousItems = isRecalc && state.reviewItems
      ? state.reviewItems.map(({ _base, ...rest }) => rest)
      : null;

    const result = await analyzeMealImages({
      apiKey: settings.apiKey,
      model: settings.model,
      buckets: aiBuckets,
      stagedRecipeNames: isRecalc ? [] : stagedClean.map((r) => r.name),
      mealType: state.mealType,
      previousItems,
      correctionNote,
    });

    const combinedItems = isRecalc
      ? (result.items || [])
      : [...stagedClean, ...deterministicItems, ...(result.items || [])];
    document.getElementById("reviewMealTitle").value = result.mealTitle || state.mealType;
    state.reviewScaleSummary = result.scaleSummary || "";
    state.reviewConfidence = result.confidence || "medel";
    state.reviewItems = attachBase(combinedItems);
    if (isRecalc) {
      document.getElementById("recalcInput").value = "";
    }
    renderReviewCard();
    document.getElementById("reviewCard").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    errBox.textContent = err.message || "Okänt fel vid AI-analys.";
    errBox.classList.remove("hidden");
  } finally {
    state.isAnalyzing = false;
    analyzeBtn.disabled = false;
    recalcBtn.disabled = false;
    analyzeIco.classList.remove("spin");
    updateLogActionsVisibility();
  }
}

function resetLogDraft() {
  const b = createBucket(1);
  state.buckets = [b];
  state.activeBucketId = b.id;
  state.stagedRecipeItems = [];
  state.editingMealId = null;
  state.editingMealCreatedAt = null;
  state.reviewItems = null;
  state.reviewScaleSummary = "";
  state.reviewConfidence = "medel";
  state.mealType = guessMealTypeByHour();
  document.getElementById("reviewMealTitle").value = "";
  document.getElementById("recalcInput").value = "";
  document.getElementById("saveAsFavCheck").checked = false;
  document.getElementById("analyzeErrorBox").classList.add("hidden");
}

// ---------- Week View & Charts ----------
async function renderWeekTab() {
  const settings = getSettings();
  updateDriveStatusLabels(settings);
  const endKey = state.selectedDate;
  const dateKeys = [];
  for (let i = 6; i >= 0; i--) {
    dateKeys.push(addDays(endKey, -i));
  }
  document.getElementById("weekRangeLabel").textContent =
    `${dateKeys[0].slice(5)} → ${dateKeys[6].slice(5)}`;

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
    const tgt = mode === "training" ? settings.trainingTargets : settings.restTargets;
    const sum = list.reduce(
      (a, m) => {
        a.kcal += m.totals?.kcal || 0;
        a.protein += m.totals?.protein || 0;
        a.fiber += m.totals?.fiber || 0;
        return a;
      },
      { kcal: 0, protein: 0, fiber: 0 }
    );
    return { dk, mode, tgt, count: list.length, ...sum };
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

  drawWeekBarChart("weekKcalChart", daily, (d) => d.kcal, settings.restTargets.kcal, "var(--sky)", 142);
  drawWeekBarChart("weekProteinChart", daily, (d) => d.protein, settings.restTargets.protein, "var(--emerald)", 124);

  const tableEl = document.getElementById("weekDaysTable");
  tableEl.innerHTML = daily
    .slice()
    .reverse()
    .map((d) => {
      const [y, mo, da] = d.dk.split("-").map(Number);
      const dt = new Date(y, mo - 1, da);
      const label = dt.toLocaleDateString("sv-SE", { weekday: "short", day: "numeric", month: "short" });
      return `
      <div class="week-day-row">
        <div>
          <strong>${escapeHtml(label)}</strong>
          <span class="muted-hint"> · ${d.mode === "training" ? "Träning" : "Vila"}</span>
        </div>
        <div>
          <strong>${Math.round(d.kcal)} kcal</strong>
          <span style="color:var(--emerald)"> · ${round1(d.protein)}g P</span>
        </div>
      </div>`;
    })
    .join("");
}

function drawWeekBarChart(svgId, daily, valueFn, targetVal, color, height) {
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
    const dayNum = d.dk.slice(8);
    if (bh > 0.5) {
      out += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW}" height="${bh.toFixed(1)}" rx="6" fill="${color}" opacity="0.9"/>`;
      out += `<text class="chart-val-lbl" x="${(x + barW / 2).toFixed(1)}" y="${Math.max(11, y - 4).toFixed(1)}" text-anchor="middle">${Math.round(v)}</text>`;
    }
    out += `<text class="chart-day-lbl" x="${(x + barW / 2).toFixed(1)}" y="${height - 7}" text-anchor="middle">${dayNum}</text>`;
  });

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

// ---------- Settings View ----------
async function renderSettingsTab() {
  const s = getSettings();
  document.getElementById("apiKeyInput").value = s.apiKey || "";
  document.getElementById("modelSelect").value = s.model || "gemini-3.5-flash-lite";
  document.getElementById("googleClientIdInput").value = s.googleClientId || "";

  // Update Accordion statuses
  document.getElementById("accAiStatus").textContent = s.apiKey ? "Kopplad" : "Saknar nyckel";
  if (!s.apiKey) document.getElementById("accAi").open = true;

  document.getElementById("accDriveStatus").textContent = s.googleClientId
    ? (s.lastDriveSync ? "Synkad" : "Redo")
    : "Ej kopplad";

  document.getElementById("accTargetsStatus").textContent = `${s.restTargets.kcal} / ${s.trainingTargets.kcal}`;
  updateDriveStatusLabels(s);

  document.getElementById("restKcal").value = s.restTargets.kcal;
  document.getElementById("restProtein").value = s.restTargets.protein;
  document.getElementById("restCarbs").value = s.restTargets.carbs;
  document.getElementById("restFat").value = s.restTargets.fat;
  document.getElementById("restFiber").value = s.restTargets.fiber;

  document.getElementById("trainKcal").value = s.trainingTargets.kcal;
  document.getElementById("trainProtein").value = s.trainingTargets.protein;
  document.getElementById("trainCarbs").value = s.trainingTargets.carbs;
  document.getElementById("trainFat").value = s.trainingTargets.fat;
  document.getElementById("trainFiber").value = s.trainingTargets.fiber;

  const favs = await getFavorites();
  document.getElementById("accFavsStatus").textContent = `${favs.length} st`;
  const favEl = document.getElementById("manageFavoritesList");
  if (favs.length === 0) {
    favEl.innerHTML = `<p class="helper-text">Inga favoriter sparade ännu.</p>`;
  } else {
    favEl.innerHTML = favs
      .map(
        (f) => `
      <div class="fav-manage-row">
        <div>
          <strong>${escapeHtml(f.title)}</strong>
          <div class="muted-hint">${Math.round(f.totals.kcal)} kcal · ${round1(f.totals.protein)} g P</div>
        </div>
        <button type="button" class="text-btn" style="color:var(--rose)" data-del-fav="${escapeHtml(f.id)}">Ta bort</button>
      </div>`
      )
      .join("");
  }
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

function createEmptyRecipeDraft() {
  return {
    id: null,
    title: "",
    notes: "",
    cookedWeightGrams: "",
    servings: 4,
    items: [],
    createdAt: null,
    useCount: 0,
  };
}

function openRecipeEditor(recipe = null) {
  if (recipe) {
    state.recipeDraft = {
      id: recipe.id,
      title: recipe.title || "",
      notes: recipe.notes || "",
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
  const t = computeTotalsFromItems(items);
  const rawG = Math.round(items.reduce((s, it) => s + (Number(it.grams) || 0), 0));
  const effG = getEffectiveRecipeWeight(d);
  const serv = Math.max(0.5, Number(d.servings) || 1);

  document.getElementById("recipeRawWeightHint").textContent = `Råvikt ingredienser: ${rawG} g`;
  document.getElementById("recipeItemCount").textContent = String(items.length);

  document.getElementById("recTotKcal").textContent = `${Math.round(t.kcal)} kcal`;
  document.getElementById("recTotMacros").textContent = `${round1(t.protein)}g P · ${round1(t.carbs)}g K · ${round1(t.fat)}g F`;

  if (effG > 0) {
    const r100 = 100 / effG;
    document.getElementById("rec100Kcal").textContent = `${Math.round(t.kcal * r100)} kcal`;
    document.getElementById("rec100Macros").textContent = `${round1(t.protein * r100)}g P · ${round1(t.carbs * r100)}g K · ${round1(t.fat * r100)}g F`;
  } else {
    document.getElementById("rec100Kcal").textContent = "0 kcal";
    document.getElementById("rec100Macros").textContent = "0g P · 0g K · 0g F";
  }

  const rPort = 1 / serv;
  document.getElementById("recPortKcal").textContent = `${Math.round(t.kcal * rPort)} kcal`;
  document.getElementById("recPortMacros").textContent = `${round1(t.protein * rPort)}g P · ${round1(t.carbs * rPort)}g K · ${round1(t.fat * rPort)}g F`;
}

function renderRecipeItemsList() {
  const listEl = document.getElementById("recipeItemsList");
  const items = state.recipeDraft?.items || [];
  if (items.length === 0) {
    listEl.innerHTML = `<div class="empty-state" style="padding:18px 12px">Inga ingredienser ännu.<br>Fota våg, skanna streckkod eller skriv text ovan medan du lagar mat.</div>`;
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
    document.getElementById("recipeEditorHeading").textContent = d.id ? "Redigera recept" : "Nytt recept";
    document.getElementById("recipeTitleInput").value = d.title || "";
    document.getElementById("recipeCookedWeightInput").value = d.cookedWeightGrams || "";
    document.getElementById("recipeServingsInput").value = d.servings || 4;
    document.getElementById("recipeNotesInput").value = d.notes || "";
    renderRecipeItemsList();
    return;
  }

  editorView.classList.add("hidden");
  listView.classList.remove("hidden");

  const draft = loadRecipeDraft();
  const banner = document.getElementById("recipeDraftBanner");
  if (draft && ((draft.items && draft.items.length > 0) || (draft.title && draft.title.trim()))) {
    document.getElementById("recipeDraftTitle").textContent = draft.title?.trim()
      ? `Pågående: ${draft.title.trim()}`
      : `Pågående storkok (${draft.items?.length || 0} ingredienser)`;
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }

  const recipes = await getRecipes();
  const container = document.getElementById("recipesList");
  if (recipes.length === 0) {
    container.innerHTML = `<div class="empty-state">Inga recept ännu.<br>Tryck på <strong>+ Nytt</strong> uppe till höger för att samla ingredienser medan du kockar.</div>`;
    return;
  }

  const editSvg = `<svg class="svg-ico-sm" style="opacity:1" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`;
  const trashSvg = `<svg class="svg-ico-sm" style="opacity:1" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`;

  container.innerHTML = recipes
    .map((r) => {
      const t = r.totals || computeTotalsFromItems(r.items || []);
      const effG = getEffectiveRecipeWeight(r);
      const isRawFallback = !(Number(r.cookedWeightGrams) > 0);
      const serv = Math.max(0.5, Number(r.servings) || 1);
      const r100 = effG > 0 ? 100 / effG : 0;
      const kcal100 = Math.round(t.kcal * r100);
      const prot100 = round1(t.protein * r100);
      const kcalPort = Math.round(t.kcal / serv);
      const protPort = round1(t.protein / serv);
      const ingCount = (r.items || []).length;
      const weightLbl = effG > 0 ? `${Math.round(effG)} g${isRawFallback ? " (råvikt)" : ""}` : "okänd vikt";

      const ingRows = (r.items || [])
        .map(
          (it) => `<div class="recipe-ing-row"><span>${escapeHtml(it.name)} (${round1(it.grams)} g)</span><span>${Math.round(it.kcal)} kcal · ${round1(it.protein)}g P</span></div>`
        )
        .join("");

      const cardHtml = `
      <article class="recipe-card" data-recipe-id="${escapeHtml(r.id)}">
        <div class="recipe-card-head">
          <div>
            <h3 class="recipe-card-title">${escapeHtml(r.title)}</h3>
            <p class="recipe-card-sub">${weightLbl} · ${serv} port. · ${ingCount} ingr.</p>
          </div>
        </div>
        ${r.notes ? `<div class="recipe-card-notes">${escapeHtml(r.notes)}</div>` : ""}
        <div class="recipe-card-badges">
          <div class="recipe-badge">
            <span class="recipe-badge-lbl">Per 100 g</span>
            <span class="recipe-badge-val">${kcal100} kcal · ${prot100} g P</span>
          </div>
          <div class="recipe-badge">
            <span class="recipe-badge-lbl">1 port. (${effG > 0 ? Math.round(effG / serv) : "?"} g)</span>
            <span class="recipe-badge-val">${kcalPort} kcal · ${protPort} g P</span>
          </div>
        </div>
        <details class="recipe-ingredients-preview">
          <summary>Visa ingredienser (${ingCount} st) · Hela satsen ${Math.round(t.kcal)} kcal</summary>
          <div class="recipe-ing-list">${ingRows}</div>
        </details>
        <div class="recipe-card-actions">
          <button type="button" class="btn btn-primary btn-sm" data-recipe-action="log" data-id="${escapeHtml(r.id)}">Logga portion</button>
          <button type="button" class="icon-action-btn" data-recipe-action="edit" data-id="${escapeHtml(r.id)}">${editSvg}<span>Ändra</span></button>
          <button type="button" class="icon-action-btn" style="color:var(--rose)" data-recipe-action="del" data-id="${escapeHtml(r.id)}" aria-label="Ta bort">${trashSvg}</button>
        </div>
      </article>`;
      return wrapSwipe(cardHtml, `data-swipe-type="recipe" data-swipe-id="${escapeHtml(r.id)}"`);
    })
    .join("");
}

async function saveCurrentRecipe() {
  const d = state.recipeDraft;
  if (!d) return;
  const title = document.getElementById("recipeTitleInput").value.trim() || "Mitt recept";
  const cookedWeightGrams = Math.max(0, Number(document.getElementById("recipeCookedWeightInput").value) || 0);
  const servings = Math.max(0.5, Number(document.getElementById("recipeServingsInput").value) || 4);
  const notes = document.getElementById("recipeNotesInput").value.trim();

  if (!d.items || d.items.length === 0) {
    showToast("Lägg till minst en ingrediens först.");
    return;
  }

  const cleanItems = d.items.map(({ _base, ...rest }) => rest);
  const totals = computeTotalsFromItems(cleanItems);
  const recipe = {
    id: d.id || uid(),
    title,
    notes,
    cookedWeightGrams: cookedWeightGrams || Math.round(cleanItems.reduce((s, it) => s + (Number(it.grams) || 0), 0)),
    servings,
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
  showToast(`Sparade "${title}"`);
}

async function addRecipeIngredientsFromAi({ text = "", images = [] }) {
  const settings = getSettings();
  const errBox = document.getElementById("recipeAiErrorBox");
  errBox.classList.add("hidden");

  if (!settings.apiKey) {
    switchTab("settings");
    showToast("Lägg in din Gemini API-nyckel först.");
    return false;
  }

  const aiBtn = document.getElementById("recipeAiAddBtn");
  aiBtn.disabled = true;
  aiBtn.textContent = "Analyserar...";
  if (images.length > 0) showToast(`Analyserar ${images.length} bild(er)...`);

  try {
    const newItems = await analyzeRecipeIngredients({
      apiKey: settings.apiKey,
      model: settings.model,
      text,
      images,
    });
    if (!newItems || newItems.length === 0) {
      showToast("Kunde inte hitta några ingredienser.");
      return false;
    }
    if (!state.recipeDraft) openRecipeEditor();
    state.recipeDraft.items.push(...attachBase(newItems));
    persistRecipeDraft();
    renderRecipeItemsList();
    showToast(`La till ${newItems.length} ingrediens(er)`);
    return true;
  } catch (err) {
    errBox.textContent = err.message || "AI-tolkning misslyckades.";
    errBox.classList.remove("hidden");
    return false;
  } finally {
    aiBtn.disabled = false;
    aiBtn.textContent = "AI +";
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

  document.getElementById("recipeLogTitle").textContent = recipe.title;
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
  const t = recipe.totals || computeTotalsFromItems(recipe.items || []);
  const effG = getEffectiveRecipeWeight(recipe);
  const eatenG = Math.round(effG * frac);
  const amountLbl = mode === "grams"
    ? `${Math.round(Number(amount) || eatenG)} g`
    : mode === "servings"
      ? `${round1(amount)} port.`
      : `${round1(amount)}%`;

  const mealTotals = {
    kcal: Math.round(t.kcal * frac),
    protein: round1(t.protein * frac),
    carbs: round1(t.carbs * frac),
    fat: round1(t.fat * frac),
    fiber: round1(t.fiber * frac),
  };

  return {
    frac,
    eatenG,
    amountLbl,
    mealTotals,
    item: {
      name: `${recipe.title} (${amountLbl})`,
      grams: eatenG,
      ...mealTotals,
      basis: mode === "grams" ? "våg" : "uppskattning",
    },
  };
}

async function openRecipePicker(target = "log") {
  state.recipePickerTarget = target;
  const recipes = sortRecipesRecent(await getRecipes());
  const listEl = document.getElementById("recipePickerList");
  if (recipes.length === 0) {
    listEl.innerHTML = `<div class="empty-state">Inga sparade recept ännu.<br>Skapa ett under fliken <strong>Recept</strong>.</div>`;
  } else {
    listEl.innerHTML = recipes
      .map((r) => {
        const effG = getEffectiveRecipeWeight(r);
        const serv = Math.max(0.5, Number(r.servings) || 1);
        const kcalPort = Math.round((r.totals?.kcal || 0) / serv);
        const protPort = round1((r.totals?.protein || 0) / serv);
        return `
        <button type="button" class="recipe-picker-item" data-pick-recipe="${escapeHtml(r.id)}">
          <div>
            <strong>${escapeHtml(r.title)}</strong>
            <span>1 port. (~${effG > 0 ? Math.round(effG / serv) : "?"} g) · ${kcalPort} kcal · ${protPort} g P</span>
          </div>
          <svg class="svg-ico" style="color:var(--muted)" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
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
  const t = recipe.totals || computeTotalsFromItems(recipe.items || []);
  const effG = getEffectiveRecipeWeight(recipe);
  const eatenG = Math.round(effG * frac);
  const pct = round1(frac * 100);

  document.getElementById("rlKcal").textContent = String(Math.round(t.kcal * frac));
  document.getElementById("rlProtein").textContent = `${round1(t.protein * frac)}g`;
  document.getElementById("rlCarbs").textContent = `${round1(t.carbs * frac)}g`;
  document.getElementById("rlFat").textContent = `${round1(t.fat * frac)}g`;
  document.getElementById("rlFiber").textContent = `${round1(t.fiber * frac)}g`;

  const ratioEl = document.getElementById("recipeLogRatioText");
  ratioEl.textContent = mode === "grams"
    ? `${pct}% av hela satsen (${Math.round(effG)} g)`
    : `${pct}% av hela satsen · ca ${eatenG} g`;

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
    ? "Logga måltid"
    : ctx.target === "log"
      ? "Lägg till i måltiden"
      : "Lägg till i listan";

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
    unitEl.textContent = "port.";
    presets = [0.5, 1, 1.5, 2];
    presetsEl.innerHTML = presets.map((v) => `<button type="button" class="preset-chip" data-preset-val="${v}">${v} port.</button>`).join("");
  } else {
    unitEl.textContent = "%";
    presets = [10, 12.5, 15, 20, 25];
    presetsEl.innerHTML = presets.map((v) => `<button type="button" class="preset-chip" data-preset-val="${v}">${v}%</button>`).join("");
  }

  updateRecipeLogPreview();
}

// ---------- Barcode Modal ----------
async function openBarcodeModal(target = "bucket", bucketId = null) {
  await closeCameraModal(false);
  state.barcodeTarget = target;
  if (target === "bucket" && bucketId) state.activeBucketId = bucketId;
  document.getElementById("manualEanInput").value = "";
  const statusEl = document.getElementById("barcodeStatus");
  statusEl.textContent = "Startar kamera...";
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
    statusEl.textContent = err.message || "Kunde inte starta kamera – skriv EAN-koden nedan.";
  }
}

async function closeBarcodeModal() {
  await stopLiveScanner();
  document.getElementById("barcodeModal").classList.add("hidden");
}

async function handleEanDetected(rawCode) {
  const statusEl = document.getElementById("barcodeStatus");
  statusEl.textContent = `Söker produkt (${rawCode})...`;
  await stopLiveScanner();

  try {
    const prod = await lookupBarcode(rawCode);
    if (state.barcodeTarget === "review") {
      if (!state.reviewItems) state.reviewItems = [];
      state.reviewItems.push(...attachBase([productToItem(prod, prod.defaultGrams)]));
      renderReviewCard();
      await closeBarcodeModal();
      showToast(`La till ${prod.name}`);
    } else if (state.barcodeTarget === "recipe") {
      if (!state.recipeDraft) openRecipeEditor();
      state.recipeDraft.items.push(...attachBase([productToItem(prod, prod.defaultGrams)]));
      persistRecipeDraft();
      renderRecipeItemsList();
      await closeBarcodeModal();
      showToast(`La till ${prod.name} i receptet`);
    } else {
      const b = getActiveBucket();
      b.scannedProducts.push({ ...prod, amountMode: "pkt", amountValue: "1" });
      renderBuckets();
      await closeBarcodeModal();
      showToast(`Skannade ${prod.name} (1 pkt) i ${b.label}`);
    }
  } catch (err) {
    statusEl.textContent = err.message || "Kunde inte hitta streckkoden.";
  }
}

async function snapBarcodeWithAi() {
  const statusEl = document.getElementById("barcodeStatus");
  const btn = document.getElementById("barcodeSnapAiBtn");
  const vid = getBarcodeVideoEl("barcodeReader");
  if (!vid || !vid.videoWidth) {
    showToast("Ingen aktiv skannerkamera – skriv EAN manuellt nedan.");
    return;
  }
  const s = getSettings();
  if (!s.apiKey) {
    showToast("Lägg in Gemini API-nyckel i Inställningar.");
    return;
  }

  btn.disabled = true;
  statusEl.textContent = "Läser siffror med AI...";
  try {
    const frame = captureVideoFrame(vid, 1280, 0.88);
    const ean = await readBarcodeDigitsFromImage({
      apiKey: s.apiKey,
      model: s.model,
      image: frame,
    });
    if (!ean || ean.length < 7) {
      statusEl.textContent = "Kunde inte utläsa siffrorna – håll närmare och försök igen.";
      return;
    }
    await handleEanDetected(ean);
  } catch (err) {
    statusEl.textContent = err.message || "AI-avläsning misslyckades.";
  } finally {
    btn.disabled = false;
  }
}

// ---------- Multi-Shot Camera Modal ----------
let camStream = null;

function getCameraQueue() {
  if (state.cameraTarget === "recipe") return state.recipeQueuedImages;
  return getActiveBucket().images;
}

function renderCamStrip() {
  const strip = document.getElementById("camStrip");
  const doneBtn = document.getElementById("camDoneBtn");
  const queue = getCameraQueue();
  doneBtn.textContent = `Klar (${queue.length})`;
  if (queue.length === 0) {
    strip.classList.add("hidden");
    strip.innerHTML = "";
    return;
  }
  strip.classList.remove("hidden");
  strip.innerHTML = queue
    .map((img, i) => `<img src="${img.thumbUrl || img.dataUrl}" alt="Bild ${i + 1}">`)
    .join("");
  strip.scrollLeft = strip.scrollWidth;
}

async function openCameraModal(target = "bucket", bucketId = null) {
  state.cameraTarget = target;
  if (target === "recipe") {
    state.recipeQueuedImages = [];
  } else if (bucketId) {
    state.activeBucketId = bucketId;
  }
  const queue = getCameraQueue();
  if (queue.length >= 6) {
    showToast("Max 6 bilder per omgång.");
    return;
  }
  await stopLiveScanner();

  const modal = document.getElementById("cameraModal");
  const stage = document.getElementById("cameraStage");
  const statusEl = document.getElementById("camStatusText");
  const fallbackBtn = document.getElementById("camNativeFallbackBtn");
  const shutterBtn = document.getElementById("camShutterBtn");

  stage.classList.remove("is-error");
  fallbackBtn.className = "btn btn-secondary btn-sm";
  shutterBtn.classList.remove("hidden");
  modal.classList.remove("hidden");
  renderCamStrip();

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    stage.classList.add("is-error");
    shutterBtn.classList.add("hidden");
    fallbackBtn.className = "btn btn-primary btn-sm";
    statusEl.textContent = "Live-kamera stöds inte i detta läge. Tryck på 'iPhone-kamera' till vänster.";
    return;
  }

  statusEl.textContent = "Startar kamera...";

  try {
    try {
      camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });
    } catch {
      camStream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false,
      });
    }
    const vid = document.getElementById("cameraVideo");
    vid.muted = true;
    vid.playsInline = true;
    vid.setAttribute("playsinline", "");
    vid.srcObject = camStream;
    await vid.play();
    statusEl.textContent = "Knäpp våg-steg eller tallrik i följd.";
  } catch (err) {
    stage.classList.add("is-error");
    shutterBtn.classList.add("hidden");
    fallbackBtn.className = "btn btn-primary btn-sm";
    const errName = err?.name || "Fel";
    statusEl.textContent = `Live-kameran blockerades (${errName}). Tryck på 'iPhone-kamera' nedan.`;
  }
}

async function closeCameraModal(commitRecipe = false) {
  if (camStream) {
    camStream.getTracks().forEach((t) => t.stop());
    camStream = null;
  }
  const vid = document.getElementById("cameraVideo");
  if (vid) vid.srcObject = null;
  document.getElementById("cameraModal").classList.add("hidden");

  if (state.cameraTarget === "recipe") {
    const imgs = [...state.recipeQueuedImages];
    state.recipeQueuedImages = [];
    if (commitRecipe && imgs.length > 0) {
      await addRecipeIngredientsFromAi({ images: imgs });
    }
  } else {
    renderBuckets();
  }
}

function takeCameraShot() {
  const queue = getCameraQueue();
  if (queue.length >= 6) {
    showToast("Max 6 bilder per omgång.");
    return;
  }
  const vid = document.getElementById("cameraVideo");
  if (!vid || !vid.videoWidth) return;

  const flash = document.getElementById("cameraFlash");
  flash.classList.remove("hidden");
  setTimeout(() => flash.classList.add("hidden"), 110);

  const shot = captureVideoFrame(vid, 1280, 0.84);
  queue.push(shot);
  renderCamStrip();
}

// ---------- Google Drive Sync ----------
function updateDriveStatusLabels(settings = getSettings()) {
  const txt = settings.lastDriveSync
    ? `Synkad ${new Date(settings.lastDriveSync).toLocaleString("sv-SE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`
    : settings.googleClientId
      ? "Redo att synka"
      : "Lägg in Client ID";
  const w = document.getElementById("driveSyncStatusWeek");
  const st = document.getElementById("driveSyncStatusSettings");
  if (w) w.textContent = txt;
  if (st) st.textContent = txt;
}

async function runDriveSync() {
  const s = getSettings();
  if (!s.googleClientId) {
    switchTab("settings");
    document.getElementById("accDrive").open = true;
    showToast("Lägg in ditt Google Client ID först.");
    return;
  }
  const weekBtn = document.getElementById("weekDriveSyncBtn");
  const setBtn = document.getElementById("settingsDriveSyncBtn");
  if (weekBtn) weekBtn.disabled = true;
  if (setBtn) setBtn.disabled = true;
  showToast("Synkar med Google Drive...");

  try {
    const res = await syncWithGoogleDrive({
      clientId: s.googleClientId,
      getLocalState: getSyncSnapshot,
      applyMergedState: applySyncedState,
    });
    updateDriveStatusLabels();
    renderToday();
    if (state.activeTab === "recipes") renderRecipesTab();
    if (state.activeTab === "week") renderWeekTab();
    if (state.activeTab === "settings") renderSettingsTab();
    const recNote = res.recipeCount ? `, ${res.recipeCount} recept` : "";
    showToast(`Synkad (${res.mealCount} måltider${recNote})`);
  } catch (err) {
    showToast(err.message || "Drive-synk misslyckades.");
  } finally {
    if (weekBtn) weekBtn.disabled = false;
    if (setBtn) setBtn.disabled = false;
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
    firstOfMonth.toLocaleDateString("sv-SE", { month: "long", year: "numeric" });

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

async function removeMealWithUndo(meal) {
  if (!meal) return;
  const backup = structuredClone(meal);
  await deleteMeal(meal.id);
  await renderToday();
  showToast(`Tog bort "${meal.title}"`, {
    onUndo: async () => {
      await restoreMeal(backup);
      await renderToday();
    },
  });
}

async function removeRecipeWithUndo(rec) {
  if (!rec) return;
  const backup = structuredClone(rec);
  await deleteRecipe(rec.id);
  await renderRecipesTab();
  await renderLogRecipeStrip();
  showToast(`Tog bort "${rec.title}"`, {
    onUndo: async () => {
      await restoreRecipe(backup);
      await renderRecipesTab();
      await renderLogRecipeStrip();
    },
  });
}

async function executeSwipeDelete(wrapEl) {
  const type = wrapEl?.dataset?.swipeType;
  if (!type) return;

  if (type === "meal") {
    const meals = await getMealsByDate(state.selectedDate);
    const meal = meals.find((m) => m.id === wrapEl.dataset.swipeId);
    if (meal) await removeMealWithUndo(meal);
    return;
  }

  if (type === "recipe") {
    const recipes = await getRecipes();
    const rec = recipes.find((r) => r.id === wrapEl.dataset.swipeId);
    if (rec) await removeRecipeWithUndo(rec);
    return;
  }

  const idx = Number(wrapEl.dataset.swipeIdx);
  if (Number.isNaN(idx)) return;

  if (type === "scan") {
    const b = getBucketById(wrapEl.dataset.swipeBucket);
    const [removed] = b.scannedProducts.splice(idx, 1);
    if (!removed) return;
    renderBuckets();
    showToast(`Tog bort ${removed.name}`, {
      onUndo: () => {
        b.scannedProducts.splice(idx, 0, removed);
        renderBuckets();
      },
    });
  } else if (type === "weighed") {
    const b = getBucketById(wrapEl.dataset.swipeBucket);
    const [removed] = b.weighedItems.splice(idx, 1);
    if (!removed) return;
    renderBuckets();
    showToast(`Tog bort ${removed.name}`, {
      onUndo: () => {
        b.weighedItems.splice(idx, 0, removed);
        renderBuckets();
      },
    });
  } else if (type === "staged") {
    const [removed] = state.stagedRecipeItems.splice(idx, 1);
    if (!removed) return;
    renderStagedRecipes();
    updateLogActionsVisibility();
    showToast(`Tog bort ${removed.name}`, {
      onUndo: () => {
        state.stagedRecipeItems.splice(idx, 0, removed);
        renderStagedRecipes();
        updateLogActionsVisibility();
      },
    });
  } else if (type === "review-item" && state.reviewItems) {
    const [removed] = state.reviewItems.splice(idx, 1);
    if (!removed) return;
    renderReviewCard();
    showToast(`Tog bort ${removed.name}`, {
      onUndo: () => {
        if (!state.reviewItems) state.reviewItems = [];
        state.reviewItems.splice(idx, 0, removed);
        renderReviewCard();
      },
    });
  } else if (type === "recipe-item" && state.recipeDraft?.items) {
    const [removed] = state.recipeDraft.items.splice(idx, 1);
    if (!removed) return;
    persistRecipeDraft();
    renderRecipeItemsList();
    showToast(`Tog bort ${removed.name}`, {
      onUndo: () => {
        if (!state.recipeDraft) return;
        state.recipeDraft.items.splice(idx, 0, removed);
        persistRecipeDraft();
        renderRecipeItemsList();
      },
    });
  }
}

let swipeSuppressUntil = 0;
function initSwipeToDelete() {
  let drag = null;

  document.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    const wrap = e.target.closest(".swipe-wrap");
    if (!wrap) return;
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
      const clamped = Math.min(0, Math.max(-drag.wrap.offsetWidth, dx));
      drag.dx = clamped;
      drag.fg.style.transform = `translateX(${clamped}px)`;
      e.preventDefault();
    }
  }, { passive: false });

  const endSwipe = () => {
    if (!drag) return;
    const cur = drag;
    drag = null;
    cur.wrap.classList.remove("is-swiping");
    if (cur.locked !== "h") {
      cur.fg.style.transform = "";
      return;
    }
    swipeSuppressUntil = Date.now() + 260;
    const w = cur.wrap.offsetWidth || 300;
    const threshold = Math.min(108, w * 0.34);
    if (-cur.dx >= threshold) {
      cur.fg.style.transform = "translateX(-105%)";
      setTimeout(() => executeSwipeDelete(cur.wrap), 170);
    } else {
      cur.fg.style.transform = "";
    }
  };

  document.addEventListener("touchend", endSwipe, { passive: true });
  document.addEventListener("touchcancel", endSwipe, { passive: true });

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
      showToast("Återställd", { duration: 1800 });
    }
  });

  document.getElementById("todayAddMealFab").addEventListener("click", () => {
    if (state.editingMealId) resetLogDraft();
    switchTab("log");
  });

  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.nav));
  });

  ["modeRestBtn", "modeTrainBtn"].forEach((id) => {
    document.getElementById(id).addEventListener("click", async (e) => {
      const mode = e.currentTarget.dataset.mode;
      await setDayMode(state.selectedDate, mode);
      state.dayMode = mode;
      renderToday();
      showToast(mode === "training" ? "Träningsdag vald" : "Vilodag vald");
    });
  });

  document.getElementById("prevDayBtn").addEventListener("click", () => {
    state.selectedDate = addDays(state.selectedDate, -1);
    renderToday();
  });
  document.getElementById("nextDayBtn").addEventListener("click", () => {
    state.selectedDate = addDays(state.selectedDate, 1);
    renderToday();
  });
  document.getElementById("todayDateLabel").addEventListener("click", openCalendar);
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

  // Quick favorites on Today
  document.getElementById("favoritesStrip").addEventListener("click", async (e) => {
    const chip = e.target.closest("[data-fav-id]");
    if (!chip) return;
    const favs = await getFavorites();
    const fav = favs.find((f) => f.id === chip.dataset.favId);
    if (!fav) return;
    const now = new Date();
    const meal = {
      id: uid(),
      dateKey: state.selectedDate,
      createdAt: Date.now(),
      timeStr: now.toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" }),
      mealType: guessMealTypeByHour(),
      title: fav.title,
      items: structuredClone(fav.items),
      totals: structuredClone(fav.totals),
      thumbnails: fav.thumbnails || [],
    };
    await saveMeal(meal);
    await saveFavorite({ ...fav, useCount: (fav.useCount || 0) + 1 });
    renderToday();
    showToast(`Loggade ${fav.title}`);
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
        await removeMealWithUndo(meal);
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
        showToast("Sparad bland favoriter");
      } else if (action === "edit") {
        state.editingMealId = meal.id;
        state.editingMealCreatedAt = meal.createdAt;
        state.mealType = meal.mealType || guessMealTypeByHour();
        const b = createBucket(1);
        b.images = (meal.thumbnails || []).map((t) => ({ thumbUrl: t, dataUrl: t }));
        state.buckets = [b];
        state.activeBucketId = b.id;
        state.reviewItems = attachBase(structuredClone(meal.items || []));
        state.reviewScaleSummary = "Redigerar sparad måltid";
        state.reviewConfidence = "sparad";
        document.getElementById("reviewMealTitle").value = meal.title;
        switchTab("log");
      }
      return;
    }

    const summaryRow = e.target.closest("[data-toggle-meal]");
    if (summaryRow) {
      summaryRow.closest(".meal-card")?.classList.toggle("is-expanded");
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

  // Quick Recipes in Logga + Staged Recipe Portions + Picker Modal
  document.getElementById("openRecipePickerBtn").addEventListener("click", () => openRecipePicker("log"));
  document.getElementById("reviewAddRecipeBtn").addEventListener("click", () => openRecipePicker("review"));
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

  document.getElementById("stagedRecipesList").addEventListener("click", (e) => {
    const rm = e.target.closest("[data-remove-staged]");
    if (!rm) return;
    const idx = Number(rm.dataset.removeStaged);
    const [removed] = state.stagedRecipeItems.splice(idx, 1);
    renderStagedRecipes();
    updateLogActionsVisibility();
    if (removed) {
      showToast(`Tog bort ${removed.name}`, {
        onUndo: () => {
          state.stagedRecipeItems.splice(idx, 0, removed);
          renderStagedRecipes();
          updateLogActionsVisibility();
        },
      });
    }
  });

  document.getElementById("camCloseBtn").addEventListener("click", () => closeCameraModal(false));
  document.getElementById("camDoneBtn").addEventListener("click", () => closeCameraModal(true));
  document.getElementById("camShutterBtn").addEventListener("click", takeCameraShot);
  document.getElementById("cameraModal").addEventListener("click", (e) => {
    if (e.target.id === "cameraModal") closeCameraModal(false);
  });

  document.getElementById("cameraInput").addEventListener("change", async (e) => {
    const target = state.cameraTarget || "bucket";
    await handleImageFiles(e.target.files, target, state.activeBucketId);
    e.target.value = "";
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
      if (hint) hint.textContent = b.plateTared ? "Ren matvikt" : "Ej tarad (räknar bort tallrik)";
      return;
    }

    const bid = e.target.dataset.bucketId;
    if (e.target.dataset.scanUnit !== undefined && bid) {
      const b = getBucketById(bid);
      const sp = b.scannedProducts[Number(e.target.dataset.scanUnit)];
      if (sp) {
        const nextUnit = e.target.value;
        sp.amountMode = nextUnit;
        if (nextUnit === "g" && sp.amountValue === "1") sp.amountValue = "";
        else if (nextUnit !== "g" && !sp.amountValue) sp.amountValue = "1";
        renderBuckets();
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
        const hintEl = bucketsEl.querySelector(`[data-scan-hint="${bid}:${idx}"]`);
        if (hintEl) hintEl.textContent = formatScannedHint(sp);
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

  bucketsEl.addEventListener("click", (e) => {
    const rmImg = e.target.closest("[data-remove-img]");
    if (rmImg) {
      const b = getBucketById(rmImg.dataset.bucketId);
      b.images.splice(Number(rmImg.dataset.removeImg), 1);
      renderBuckets();
      return;
    }
    const rmScan = e.target.closest("[data-remove-scan]");
    if (rmScan) {
      const b = getBucketById(rmScan.dataset.bucketId);
      b.scannedProducts.splice(Number(rmScan.dataset.removeScan), 1);
      renderBuckets();
      return;
    }
    const rmWeighed = e.target.closest("[data-remove-weighed]");
    if (rmWeighed) {
      const b = getBucketById(rmWeighed.dataset.bucketId);
      b.weighedItems.splice(Number(rmWeighed.dataset.removeWeighed), 1);
      renderBuckets();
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
      openBarcodeModal("bucket", b.id);
    } else if (action === "gallery") {
      document.getElementById("logGalleryInput").click();
    } else if (action === "native-cam") {
      state.cameraTarget = "bucket";
      document.getElementById("cameraInput").click();
    } else if (action === "add-weighed") {
      const nm = (b.draftName || "").trim();
      if (!nm) {
        showToast("Skriv namn på livsmedlet först.");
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
  document.getElementById("reviewScanBarcodeBtn").addEventListener("click", () => openBarcodeModal("review"));
  document.getElementById("barcodeCloseBtn").addEventListener("click", closeBarcodeModal);
  document.getElementById("barcodeSnapAiBtn").addEventListener("click", snapBarcodeWithAi);
  document.getElementById("barcodeModal").addEventListener("click", (e) => {
    if (e.target.id === "barcodeModal") closeBarcodeModal();
  });
  document.getElementById("manualEanBtn").addEventListener("click", () => {
    const code = document.getElementById("manualEanInput").value.trim();
    if (!code) {
      showToast("Skriv in en EAN-kod först.");
      return;
    }
    handleEanDetected(code);
  });

  document.getElementById("useScannedDirectBtn").addEventListener("click", () => {
    const allScans = state.buckets.flatMap((b) => b.scannedProducts || []);
    if (allScans.length === 0) return;
    const items = allScans.map((p) => productToItem(p, resolveScannedGrams(p) || p.defaultGrams));
    const titleSuggestion =
      allScans.length === 1
        ? allScans[0].name
        : `${state.mealType} (${allScans.map((p) => p.name.split(" ")[0]).join(" + ")})`;
    document.getElementById("reviewMealTitle").value = titleSuggestion;
    state.reviewScaleSummary = "Beräknat från streckkod";
    state.reviewConfidence = "hög";
    state.reviewItems = attachBase(items);
    renderReviewCard();
    document.getElementById("reviewCard").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  document.getElementById("analyzeBtn").addEventListener("click", () => runAiAnalysis(false));
  document.getElementById("recalcBtn").addEventListener("click", () => runAiAnalysis(true));

  document.getElementById("manualEntryBtn").addEventListener("click", () => {
    document.getElementById("reviewMealTitle").value = state.mealType;
    state.reviewScaleSummary = "Manuell inmatning";
    state.reviewConfidence = "manuell";
    state.reviewItems = attachBase([
      { name: "Livsmedel", grams: 100, kcal: 150, protein: 20, carbs: 10, fat: 3, fiber: 2, basis: "uppskattning" },
    ]);
    renderReviewCard();
    document.getElementById("reviewCard").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  document.getElementById("addItemRowBtn").addEventListener("click", () => {
    if (!state.reviewItems) state.reviewItems = [];
    state.reviewItems.push(
      ...attachBase([
        { name: "Ny ingrediens", grams: 100, kcal: 100, protein: 10, carbs: 10, fat: 2, fiber: 1, basis: "uppskattning" },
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

  reviewList.addEventListener("click", (e) => {
    const toggleAdv = e.target.closest("[data-toggle-adv]");
    if (toggleAdv) {
      toggleAdv.closest(".item-editor")?.classList.toggle("is-open");
      return;
    }
    const del = e.target.closest("[data-del-item]");
    if (!del || !state.reviewItems) return;
    state.reviewItems.splice(Number(del.dataset.delItem), 1);
    renderReviewCard();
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
    showToast("Slängde utkastet");
  });
  document.getElementById("recipeBackBtn").addEventListener("click", () => {
    state.recipeView = "list";
    renderRecipesTab();
  });
  document.getElementById("saveRecipeTopBtn").addEventListener("click", saveCurrentRecipe);
  document.getElementById("saveRecipeBtn").addEventListener("click", saveCurrentRecipe);

  ["recipeTitleInput", "recipeCookedWeightInput", "recipeServingsInput", "recipeNotesInput"].forEach((id) => {
    document.getElementById(id).addEventListener("input", () => {
      if (!state.recipeDraft) return;
      state.recipeDraft.title = document.getElementById("recipeTitleInput").value;
      state.recipeDraft.cookedWeightGrams = document.getElementById("recipeCookedWeightInput").value;
      state.recipeDraft.servings = document.getElementById("recipeServingsInput").value;
      state.recipeDraft.notes = document.getElementById("recipeNotesInput").value;
      persistRecipeDraft();
      updateRecipeMetrics();
    });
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
  document.getElementById("recipeScanBtn").addEventListener("click", () => openBarcodeModal("recipe"));
  document.getElementById("recipeAddRowBtn").addEventListener("click", () => {
    if (!state.recipeDraft) openRecipeEditor();
    state.recipeDraft.items.push(
      ...attachBase([
        { name: "Ny ingrediens", grams: 100, kcal: 150, protein: 10, carbs: 15, fat: 4, fiber: 1, basis: "uppskattning" },
      ])
    );
    persistRecipeDraft();
    renderRecipeItemsList();
  });

  document.getElementById("recipeAiAddBtn").addEventListener("click", async () => {
    const inp = document.getElementById("recipeAiTextInput");
    const txt = inp.value.trim();
    if (!txt) {
      showToast("Skriv in ingredienser först.");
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
  recipeItemsEl.addEventListener("click", (e) => {
    const toggleAdv = e.target.closest("[data-toggle-adv]");
    if (toggleAdv) {
      toggleAdv.closest(".item-editor")?.classList.toggle("is-open");
      return;
    }
    const del = e.target.closest("[data-del-item]");
    if (!del || !state.recipeDraft) return;
    state.recipeDraft.items.splice(Number(del.dataset.delItem), 1);
    persistRecipeDraft();
    renderRecipeItemsList();
  });

  document.getElementById("recipesList").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-recipe-action]");
    if (!btn) return;
    const action = btn.dataset.recipeAction;
    const recipes = await getRecipes();
    const rec = recipes.find((r) => r.id === btn.dataset.id);
    if (!rec) return;

    if (action === "log") {
      openRecipeLogModal(rec, "direct");
    } else if (action === "edit") {
      openRecipeEditor(rec);
    } else if (action === "del") {
      await removeRecipeWithUndo(rec);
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
      showToast("Ange en mängd större än 0.");
      return;
    }
    const { recipe, target, mealType } = ctx;

    await saveRecipe(
      { ...recipe, useCount: (recipe.useCount || 0) + 1, lastUsedAt: Date.now() },
      { preserveUpdatedAt: true }
    );

    if (target === "log") {
      state.stagedRecipeItems.push({ id: uid(), recipeId: recipe.id, ...item });
      closeRecipeLogModal();
      renderLogRecipeStrip();
      renderStagedRecipes();
      updateLogActionsVisibility();
      showToast(`La till "${item.name}" i måltiden`);
      return;
    }

    if (target === "review") {
      if (!state.reviewItems) state.reviewItems = [];
      state.reviewItems.push(...attachBase([item]));
      closeRecipeLogModal();
      renderReviewCard();
      showToast(`La till "${item.name}"`);
      return;
    }

    const now = new Date();
    const meal = {
      id: uid(),
      dateKey: state.selectedDate,
      createdAt: Date.now(),
      timeStr: now.toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" }),
      mealType,
      title: item.name,
      items: [item],
      totals: mealTotals,
      thumbnails: [],
    };

    await saveMeal(meal);
    closeRecipeLogModal();
    switchTab("today");
    showToast(`Loggade ${amountLbl} av "${recipe.title}"`);
  });

  document.getElementById("stageRecipeToLogBtn").addEventListener("click", async () => {
    const ctx = state.recipeLogContext;
    if (!ctx) return;
    const { frac, item } = buildPortionItemFromContext(ctx);
    if (frac <= 0) {
      showToast("Ange en mängd större än 0.");
      return;
    }
    const { recipe, mealType } = ctx;
    await saveRecipe(
      { ...recipe, useCount: (recipe.useCount || 0) + 1, lastUsedAt: Date.now() },
      { preserveUpdatedAt: true }
    );
    state.stagedRecipeItems.push({ id: uid(), recipeId: recipe.id, ...item });
    state.mealType = mealType;
    closeRecipeLogModal();
    switchTab("log");
    showToast(`La till i Logga — lägg till fler saker om du vill`);
  });

  // Save meal
  document.getElementById("saveMealBtn").addEventListener("click", async () => {
    if (!state.reviewItems || state.reviewItems.length === 0) {
      showToast("Lägg till minst en ingrediens.");
      return;
    }
    const cleanItems = state.reviewItems.map(({ _base, ...rest }) => rest);
    const totals = computeTotalsFromItems(cleanItems);
    const title = document.getElementById("reviewMealTitle").value.trim() || state.mealType;
    const now = new Date();
    const thumbs = getAllLogThumbnails();

    const meal = {
      id: state.editingMealId || uid(),
      dateKey: state.selectedDate,
      createdAt: state.editingMealCreatedAt || Date.now(),
      timeStr: now.toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" }),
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
    showToast(`Sparade "${title}"`);
  });

  // Week Sync & Export
  const getLast7Keys = () => {
    const arr = [];
    for (let i = 6; i >= 0; i--) arr.push(addDays(state.selectedDate, -i));
    return arr;
  };

  document.getElementById("weekDriveSyncBtn").addEventListener("click", runDriveSync);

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
      showToast("Backup importerad!");
      renderWeekTab();
      renderToday();
    } catch (err) {
      showToast(err.message || "Kunde inte importera filen.");
    }
  });

  // Settings
  document.getElementById("toggleKeyVisBtn").addEventListener("click", () => {
    const inp = document.getElementById("apiKeyInput");
    const btn = document.getElementById("toggleKeyVisBtn");
    const isPw = inp.type === "password";
    inp.type = isPw ? "text" : "password";
    btn.textContent = isPw ? "Dölj" : "Visa";
  });

  document.getElementById("saveApiBtn").addEventListener("click", () => {
    const cur = getSettings();
    saveSettings({
      ...cur,
      apiKey: document.getElementById("apiKeyInput").value.trim(),
      model: document.getElementById("modelSelect").value,
    });
    renderSettingsTab();
    showToast("API-inställningar sparade");
  });

  document.getElementById("testApiBtn").addEventListener("click", async () => {
    const key = document.getElementById("apiKeyInput").value.trim();
    const model = document.getElementById("modelSelect").value;
    const st = document.getElementById("apiTestStatus");
    st.textContent = "Testar...";
    st.className = "status-msg";
    st.classList.remove("hidden");
    try {
      const res = await testApiKey(key, model);
      st.textContent = res.message;
      st.classList.add(res.ok ? "ok" : "err");
      if (res.ok) {
        const cur = getSettings();
        saveSettings({ ...cur, apiKey: key, model });
        document.getElementById("accAiStatus").textContent = "Kopplad";
      }
    } catch (err) {
      st.textContent = err.message || "Nätverksfel vid test.";
      st.classList.add("err");
    }
  });

  document.getElementById("saveTargetsBtn").addEventListener("click", () => {
    const cur = getSettings();
    const readGroup = (p) => ({
      kcal: Number(document.getElementById(`${p}Kcal`).value) || 2000,
      protein: Number(document.getElementById(`${p}Protein`).value) || 140,
      carbs: Number(document.getElementById(`${p}Carbs`).value) || 200,
      fat: Number(document.getElementById(`${p}Fat`).value) || 70,
      fiber: Number(document.getElementById(`${p}Fiber`).value) || 30,
    });
    saveSettings({
      ...cur,
      restTargets: readGroup("rest"),
      trainingTargets: readGroup("train"),
    });
    showToast("Dagliga mål sparade");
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
    showToast("Återställde Puhti-målen");
  });

  document.getElementById("manageFavoritesList").addEventListener("click", async (e) => {
    const del = e.target.closest("[data-del-fav]");
    if (!del) return;
    await deleteFavorite(del.dataset.delFav);
    renderSettingsTab();
    showToast("Favorit borttagen");
  });

  document.getElementById("saveDriveConfigBtn").addEventListener("click", () => {
    const cur = getSettings();
    const updated = saveSettings({
      ...cur,
      googleClientId: document.getElementById("googleClientIdInput").value.trim(),
    });
    updateDriveStatusLabels(updated);
    renderSettingsTab();
    showToast("Google Client ID sparat");
  });

  document.getElementById("settingsDriveSyncBtn").addEventListener("click", runDriveSync);

  document.getElementById("forceUpdateAppBtn").addEventListener("click", async () => {
    showToast("Hämtar senaste versionen...");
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
    if (!confirm("Är du säker? Alla loggade måltider och favoriter på enheten raderas.")) return;
    await clearAllData();
    renderToday();
    renderSettingsTab();
    showToast("All matlogg rensad");
  });
}

// ---------- Bootstrap ----------
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

(async () => {
  await ensureExampleRecipe();
  initEvents();
  renderToday();
})();
