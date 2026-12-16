// Copyright (c) 2026 Daniel Granström. All rights reserved.
// IndexedDB + Settings storage for MacroScale (100% local in browser)

const DB_NAME = "macroscale_db";
const DB_VERSION = 2;
const SETTINGS_KEY = "macroscale_settings_v1";
const DELETED_KEY = "macroscale_deleted_v1";
const ERROR_LOG_KEY = "macroscale_error_log_v1";
const ERROR_LOG_CLEARED_KEY = "macroscale_error_log_cleared_v1";
const FEEDBACK_KEY = "macroscale_feedback_v1";
const TABLEWARE_KEY = "macroscale_tableware_v1";
const HEALTH_KEY = "macroscale_day_health_v1";
const RETIRED_MODELS = new Set(["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"]);

export const APP_VERSION = "4.12.0";

function sanitizeHexColor(val, fallback) {
  const s = String(val || "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : fallback;
}

export function computeKcalFromMacros({ protein = 0, carbs = 0, fat = 0, fiber = 0 } = {}) {
  return Math.round(
    (Number(protein) || 0) * 4 +
      (Number(carbs) || 0) * 4 +
      (Number(fat) || 0) * 9 +
      (Number(fiber) || 0) * 2
  );
}

export const DEFAULT_SETTINGS = {
  language: "sv",
  theme: "auto",
  accentDark: "#f8fafc",
  accentLight: "#111111",
  accentUpdatedAt: 0,
  userName: "",
  userNameUpdatedAt: 0,
  aiProfile: "",
  aiProfileUpdatedAt: 0,
  apiKey: "",
  model: "gemini-3.5-flash-lite",
  googleClientId: "",
  lastDriveSync: "",
  debugSyncPhotos: false,
  useHealthTarget: true,
  healthActiveBaselineKcal: 250,
  healthDeltaKcal: -300,
  healthShortcutName: "MacroScale-Health",
  healthWebhookUrl: "",
  restTargets: {
    kcal: 2275,
    protein: 140,
    carbs: 245,
    fat: 75,
    fiber: 30,
  },
  trainingTargets: {
    kcal: 2515,
    protein: 140,
    carbs: 305,
    fat: 75,
    fiber: 30,
  },
};

export function getSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return structuredClone(DEFAULT_SETTINGS);
    const parsed = JSON.parse(raw);
    const model = (!parsed.model || RETIRED_MODELS.has(parsed.model))
      ? DEFAULT_SETTINGS.model
      : parsed.model;
    const theme = ["auto", "light", "dark"].includes(parsed.theme) ? parsed.theme : "auto";
    let accentDark = sanitizeHexColor(parsed.accentDark, DEFAULT_SETTINGS.accentDark);
    let accentLight = sanitizeHexColor(parsed.accentLight, DEFAULT_SETTINGS.accentLight);
    try {
      if (!localStorage.getItem("macroscale_v4_theme_migrated")) {
        if (accentLight === "#1f8f3d" && accentDark === "#30d158") {
          accentLight = DEFAULT_SETTINGS.accentLight;
          accentDark = DEFAULT_SETTINGS.accentDark;
          parsed.accentLight = accentLight;
          parsed.accentDark = accentDark;
          localStorage.setItem(SETTINGS_KEY, JSON.stringify(parsed));
        }
        localStorage.setItem("macroscale_v4_theme_migrated", "1");
      }
    } catch {
      // ignore storage errors
    }
    return {
      language: parsed.language === "fi" ? "fi" : "sv",
      theme,
      accentDark,
      accentLight,
      accentUpdatedAt: Number(parsed.accentUpdatedAt) || 0,
      userName: typeof parsed.userName === "string" ? parsed.userName.trim() : "",
      userNameUpdatedAt: Number(parsed.userNameUpdatedAt) || 0,
      aiProfile: typeof parsed.aiProfile === "string" ? parsed.aiProfile.trim() : "",
      aiProfileUpdatedAt: Number(parsed.aiProfileUpdatedAt) || 0,
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
      model,
      googleClientId: typeof parsed.googleClientId === "string" ? parsed.googleClientId : "",
      lastDriveSync: typeof parsed.lastDriveSync === "string" ? parsed.lastDriveSync : "",
      debugSyncPhotos: Boolean(parsed.debugSyncPhotos),
      useHealthTarget: parsed.useHealthTarget !== undefined ? Boolean(parsed.useHealthTarget) : true,
      healthActiveBaselineKcal: Number.isFinite(Number(parsed.healthActiveBaselineKcal))
        ? Math.max(0, Math.round(Number(parsed.healthActiveBaselineKcal)))
        : 250,
      healthDeltaKcal: Number.isFinite(Number(parsed.healthDeltaKcal)) ? Math.round(Number(parsed.healthDeltaKcal)) : -300,
      healthShortcutName: typeof parsed.healthShortcutName === "string" && parsed.healthShortcutName.trim()
        ? parsed.healthShortcutName.trim()
        : DEFAULT_SETTINGS.healthShortcutName,
      healthWebhookUrl: typeof parsed.healthWebhookUrl === "string" ? parsed.healthWebhookUrl.trim() : "",
      restTargets: { ...DEFAULT_SETTINGS.restTargets, ...(parsed.restTargets || {}) },
      trainingTargets: { ...DEFAULT_SETTINGS.trainingTargets, ...(parsed.trainingTargets || {}) },
    };
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export function saveSettings(next) {
  const theme = ["auto", "light", "dark"].includes(next.theme) ? next.theme : "auto";
  const merged = {
    language: next.language === "fi" ? "fi" : "sv",
    theme,
    accentDark: sanitizeHexColor(next.accentDark, DEFAULT_SETTINGS.accentDark),
    accentLight: sanitizeHexColor(next.accentLight, DEFAULT_SETTINGS.accentLight),
    accentUpdatedAt: Number(next.accentUpdatedAt) || 0,
    userName: typeof next.userName === "string" ? next.userName.trim() : "",
    userNameUpdatedAt: Number(next.userNameUpdatedAt) || 0,
    aiProfile: typeof next.aiProfile === "string" ? next.aiProfile.trim() : "",
    aiProfileUpdatedAt: Number(next.aiProfileUpdatedAt) || 0,
    apiKey: typeof next.apiKey === "string" ? next.apiKey.trim() : "",
    model: next.model || DEFAULT_SETTINGS.model,
    googleClientId: typeof next.googleClientId === "string" ? next.googleClientId.trim() : "",
    lastDriveSync: typeof next.lastDriveSync === "string" ? next.lastDriveSync : "",
    debugSyncPhotos: Boolean(next.debugSyncPhotos),
    useHealthTarget: next.useHealthTarget !== undefined ? Boolean(next.useHealthTarget) : true,
    healthActiveBaselineKcal: Number.isFinite(Number(next.healthActiveBaselineKcal))
      ? Math.max(0, Math.round(Number(next.healthActiveBaselineKcal)))
      : 250,
    healthDeltaKcal: Number.isFinite(Number(next.healthDeltaKcal)) ? Math.round(Number(next.healthDeltaKcal)) : -300,
    healthShortcutName: typeof next.healthShortcutName === "string" && next.healthShortcutName.trim()
      ? next.healthShortcutName.trim()
      : DEFAULT_SETTINGS.healthShortcutName,
    healthWebhookUrl: typeof next.healthWebhookUrl === "string" ? next.healthWebhookUrl.trim() : "",
    restTargets: { ...DEFAULT_SETTINGS.restTargets, ...(next.restTargets || {}) },
    trainingTargets: { ...DEFAULT_SETTINGS.trainingTargets, ...(next.trainingTargets || {}) },
  };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
  return merged;
}

export function getDeletedIds() {
  try {
    const raw = JSON.parse(localStorage.getItem(DELETED_KEY) || "{}");
    return {
      meals: Array.isArray(raw.meals) ? raw.meals : [],
      favorites: Array.isArray(raw.favorites) ? raw.favorites : [],
      recipes: Array.isArray(raw.recipes) ? raw.recipes : [],
      feedback: Array.isArray(raw.feedback) ? raw.feedback : [],
      tableware: Array.isArray(raw.tableware) ? raw.tableware : [],
    };
  } catch {
    return { meals: [], favorites: [], recipes: [], feedback: [], tableware: [] };
  }
}

function saveDeletedIds(obj) {
  localStorage.setItem(
    DELETED_KEY,
    JSON.stringify({
      meals: (obj.meals || []).slice(-300),
      favorites: (obj.favorites || []).slice(-100),
      recipes: (obj.recipes || []).slice(-100),
      feedback: (obj.feedback || []).slice(-100),
      tableware: (obj.tableware || []).slice(-60),
    })
  );
}

export function recordDeletedTableware(id) {
  const d = getDeletedIds();
  if (!d.tableware.includes(id)) {
    d.tableware.push(id);
    saveDeletedIds(d);
  }
}

export function recordDeletedMeal(id) {
  const d = getDeletedIds();
  if (!d.meals.includes(id)) {
    d.meals.push(id);
    saveDeletedIds(d);
  }
}

export function recordDeletedFavorite(id) {
  const d = getDeletedIds();
  if (!d.favorites.includes(id)) {
    d.favorites.push(id);
    saveDeletedIds(d);
  }
}

export function recordDeletedRecipe(id) {
  const d = getDeletedIds();
  if (!d.recipes.includes(id)) {
    d.recipes.push(id);
    saveDeletedIds(d);
  }
}

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("meals")) {
        const mealStore = db.createObjectStore("meals", { keyPath: "id" });
        mealStore.createIndex("by_date", "dateKey", { unique: false });
      }
      if (!db.objectStoreNames.contains("favorites")) {
        db.createObjectStore("favorites", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("dayModes")) {
        db.createObjectStore("dayModes", { keyPath: "dateKey" });
      }
      if (!db.objectStoreNames.contains("recipes")) {
        db.createObjectStore("recipes", { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getMealsByDate(dateKey) {
  const db = await openDB();
  const tx = db.transaction("meals", "readonly");
  const idx = tx.objectStore("meals").index("by_date");
  const rows = await reqPromise(idx.getAll(dateKey));
  return (rows || []).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

export async function getAllMeals() {
  const db = await openDB();
  const tx = db.transaction("meals", "readonly");
  const rows = await reqPromise(tx.objectStore("meals").getAll());
  return (rows || []).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

export async function getMealsInRange(startDateKey, endDateKey) {
  const all = await getAllMeals();
  return all.filter((m) => m.dateKey >= startDateKey && m.dateKey <= endDateKey);
}

export async function saveMeal(meal) {
  const stamped = { ...meal, updatedAt: Date.now() };
  const db = await openDB();
  const tx = db.transaction("meals", "readwrite");
  await reqPromise(tx.objectStore("meals").put(stamped));
  return stamped;
}

export async function deleteMeal(id) {
  recordDeletedMeal(id);
  const db = await openDB();
  const tx = db.transaction("meals", "readwrite");
  await reqPromise(tx.objectStore("meals").delete(id));
}

export async function restoreMeal(meal) {
  const d = getDeletedIds();
  d.meals = d.meals.filter((x) => x !== meal.id);
  saveDeletedIds(d);
  return saveMeal(meal);
}

export async function getFavorites() {
  const db = await openDB();
  const tx = db.transaction("favorites", "readonly");
  const rows = await reqPromise(tx.objectStore("favorites").getAll());
  return (rows || []).sort((a, b) => (b.useCount || 0) - (a.useCount || 0));
}

export async function saveFavorite(fav) {
  const stamped = { ...fav, updatedAt: Date.now() };
  const db = await openDB();
  const tx = db.transaction("favorites", "readwrite");
  await reqPromise(tx.objectStore("favorites").put(stamped));
  return stamped;
}

export async function deleteFavorite(id) {
  recordDeletedFavorite(id);
  const db = await openDB();
  const tx = db.transaction("favorites", "readwrite");
  await reqPromise(tx.objectStore("favorites").delete(id));
}

export async function getRecipes() {
  const db = await openDB();
  const tx = db.transaction("recipes", "readonly");
  const rows = await reqPromise(tx.objectStore("recipes").getAll());
  return (rows || []).sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
}

export async function saveRecipe(recipe, { preserveUpdatedAt = false } = {}) {
  const stamped = preserveUpdatedAt && recipe.updatedAt
    ? { ...recipe }
    : { ...recipe, updatedAt: Date.now() };
  const db = await openDB();
  const tx = db.transaction("recipes", "readwrite");
  await reqPromise(tx.objectStore("recipes").put(stamped));
  return stamped;
}

export async function deleteRecipe(id) {
  recordDeletedRecipe(id);
  const db = await openDB();
  const tx = db.transaction("recipes", "readwrite");
  await reqPromise(tx.objectStore("recipes").delete(id));
}

export async function restoreRecipe(recipe) {
  const d = getDeletedIds();
  d.recipes = d.recipes.filter((x) => x !== recipe.id);
  saveDeletedIds(d);
  return saveRecipe(recipe, { preserveUpdatedAt: true });
}

export async function ensureExampleRecipe() {
  // Recipes now live exclusively in IndexedDB and Google Drive macroscale_sync.json (not hardcoded in app source).
}

function sanitizeErrorText(str) {
  return String(str || "")
    .replace(/AIza[0-9A-Za-z\-_]{10,}/g, "[REDACTED_KEY]")
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, "Bearer [REDACTED]")
    .replace(/data:image\/[a-z+]+;base64,[A-Za-z0-9+/=]{30,}/gi, "[BASE64_IMAGE]")
    .slice(0, 300);
}

export function getErrorLogClearedAt() {
  try {
    return Number(localStorage.getItem(ERROR_LOG_CLEARED_KEY)) || 0;
  } catch {
    return 0;
  }
}

export function setErrorLogClearedAt(ts) {
  try {
    const val = Number(ts) || 0;
    if (val > 0) localStorage.setItem(ERROR_LOG_CLEARED_KEY, String(val));
  } catch {
    // ignore
  }
}

export function getErrorLog() {
  try {
    const raw = JSON.parse(localStorage.getItem(ERROR_LOG_KEY) || "[]");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export function logAppError(category, errOrMsg, meta = {}) {
  try {
    const msg = errOrMsg instanceof Error ? errOrMsg.message : String(errOrMsg || "Unknown error");
    const entry = {
      id: `err_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      ts: Date.now(),
      iso: new Date().toISOString(),
      version: APP_VERSION,
      category: String(category || "app").slice(0, 32),
      code: sanitizeErrorText(errOrMsg?.name || meta?.code || ""),
      message: sanitizeErrorText(msg),
      context: sanitizeErrorText(meta?.context || ""),
    };
    const prev = getErrorLog();
    prev.unshift(entry);
    localStorage.setItem(ERROR_LOG_KEY, JSON.stringify(prev.slice(0, 100)));
  } catch {
    // ignore storage errors
  }
}

export function clearErrorLog() {
  try {
    localStorage.removeItem(ERROR_LOG_KEY);
    setErrorLogClearedAt(Date.now());
  } catch {
    // ignore
  }
}

export function getAllDayHealth() {
  try {
    const raw = JSON.parse(localStorage.getItem(HEALTH_KEY) || "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

export function getDayHealth(dateKey) {
  if (!dateKey) return null;
  const all = getAllDayHealth();
  return all[dateKey] || null;
}

export function saveDayHealth(dateKey, entry) {
  if (!dateKey || !entry) return null;
  const all = getAllDayHealth();
  const prev = all[dateKey] || {};
  const next = {
    activeKcal: Math.max(0, Math.round(Number(entry.activeKcal ?? prev.activeKcal) || 0)),
    restingKcal: Math.max(0, Math.round(Number(entry.restingKcal ?? prev.restingKcal) || 0)),
    totalBurn: Math.max(0, Math.round(Number(entry.totalBurn ?? prev.totalBurn) || 0)),
    updatedAt: Number(entry.updatedAt) || Date.now(),
  };
  all[dateKey] = next;
  localStorage.setItem(HEALTH_KEY, JSON.stringify(all));
  return next;
}

export function saveAllDayHealth(map) {
  if (!map || typeof map !== "object") return;
  localStorage.setItem(HEALTH_KEY, JSON.stringify(map));
}

export function getFeedbackItems() {
  try {
    const raw = JSON.parse(localStorage.getItem(FEEDBACK_KEY) || "[]");
    return Array.isArray(raw)
      ? raw.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))
      : [];
  } catch {
    return [];
  }
}

export function saveFeedbackItem({ kind = "idea", text }) {
  const clean = String(text || "").trim();
  if (!clean) return null;
  const now = Date.now();
  const entry = {
    id: `fb_${now}_${Math.random().toString(36).slice(2, 7)}`,
    kind: kind === "bug" ? "bug" : "idea",
    text: clean.slice(0, 1000),
    status: "open",
    appVersion: APP_VERSION,
    createdAt: now,
    updatedAt: now,
  };
  const list = getFeedbackItems();
  list.unshift(entry);
  localStorage.setItem(FEEDBACK_KEY, JSON.stringify(list.slice(0, 100)));
  return entry;
}

export function updateFeedbackItem(id, { kind, text }) {
  const clean = String(text || "").trim();
  if (!id || !clean) return null;
  let updated = null;
  const list = getFeedbackItems().map((f) => {
    if (!f || f.id !== id) return f;
    updated = {
      ...f,
      kind: kind ? (kind === "bug" ? "bug" : "idea") : (f.kind || "idea"),
      text: clean.slice(0, 1000),
      updatedAt: Date.now(),
    };
    return updated;
  });
  localStorage.setItem(FEEDBACK_KEY, JSON.stringify(list));
  return updated;
}

export function deleteFeedbackItem(id) {
  const d = getDeletedIds();
  if (!d.feedback.includes(id)) {
    d.feedback.push(id);
    saveDeletedIds(d);
  }
  const next = getFeedbackItems().filter((f) => f && f.id !== id);
  localStorage.setItem(FEEDBACK_KEY, JSON.stringify(next));
}

export async function getDayMode(dateKey) {
  const db = await openDB();
  const tx = db.transaction("dayModes", "readonly");
  const row = await reqPromise(tx.objectStore("dayModes").get(dateKey));
  return row?.mode || "rest";
}

export async function getAllDayModes() {
  const db = await openDB();
  const tx = db.transaction("dayModes", "readonly");
  const rows = await reqPromise(tx.objectStore("dayModes").getAll());
  const map = {};
  for (const r of rows || []) {
    map[r.dateKey] = r.mode;
  }
  return map;
}

export async function setDayMode(dateKey, mode) {
  const db = await openDB();
  const tx = db.transaction("dayModes", "readwrite");
  await reqPromise(tx.objectStore("dayModes").put({ dateKey, mode }));
}

export async function clearAllData() {
  const db = await openDB();
  const tx = db.transaction(["meals", "favorites", "dayModes"], "readwrite");
  await Promise.all([
    reqPromise(tx.objectStore("meals").clear()),
    reqPromise(tx.objectStore("favorites").clear()),
    reqPromise(tx.objectStore("dayModes").clear()),
  ]);
}

export async function exportPayload({ dateKeys = null, includePhotos = false, fullBackup = false } = {}) {
  const [meals, favorites, recipes, dayModes] = await Promise.all([
    getAllMeals(),
    getFavorites(),
    getRecipes(),
    getAllDayModes(),
  ]);
  const settings = getSettings();

  const filteredMeals = dateKeys
    ? meals.filter((m) => dateKeys.includes(m.dateKey))
    : meals;

  const cleanMeals = filteredMeals.map((m) => {
    if (includePhotos) return m;
    const { thumbnails, ...rest } = m;
    return rest;
  });

  const payload = {
    app: "MacroScale",
    exportedAt: new Date().toISOString(),
    rangeDays: dateKeys ? dateKeys.length : "all",
    includePhotos,
    targets: {
      rest: settings.restTargets,
      training: settings.trainingTargets,
    },
    dayModes: dateKeys
      ? Object.fromEntries(dateKeys.map((dk) => [dk, dayModes[dk] || "rest"]))
      : dayModes,
    meals: cleanMeals,
  };

  if (fullBackup) {
    payload.favorites = includePhotos
      ? favorites
      : favorites.map(({ thumbnails, ...rest }) => rest);
    payload.recipes = recipes;
    const tableware = getTableware();
    payload.tableware = includePhotos
      ? tableware
      : tableware.map(({ imageDataUrl, ...rest }) => rest);
  }

  return payload;
}

export function getTableware() {
  try {
    const raw = JSON.parse(localStorage.getItem(TABLEWARE_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((x) => x && x.id && x.name)
      .map((x) => ({
        id: String(x.id),
        name: String(x.name || "").trim(),
        tareGrams: Math.max(1, Math.round(Number(x.tareGrams) || 0)),
        note: String(x.note || "").trim(),
        imageDataUrl: typeof x.imageDataUrl === "string" ? x.imageDataUrl : "",
        createdAt: Number(x.createdAt) || 0,
        updatedAt: Number(x.updatedAt) || Number(x.createdAt) || 0,
      }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  } catch {
    return [];
  }
}

export function saveTablewareItem(item) {
  const list = getTableware();
  const now = Date.now();
  const entry = {
    id: item?.id ? String(item.id) : `tw_${now}_${Math.random().toString(36).slice(2, 6)}`,
    name: String(item?.name || "").trim().slice(0, 80),
    tareGrams: Math.max(1, Math.round(Number(item?.tareGrams) || 0)),
    note: String(item?.note || "").trim().slice(0, 120),
    imageDataUrl: typeof item?.imageDataUrl === "string" ? item.imageDataUrl : "",
    createdAt: Number(item?.createdAt) || now,
    updatedAt: now,
  };
  const next = [entry, ...list.filter((x) => x.id !== entry.id)].slice(0, 12);
  localStorage.setItem(TABLEWARE_KEY, JSON.stringify(next));
  return entry;
}

export function deleteTablewareItem(id) {
  const list = getTableware().filter((x) => x.id !== id);
  localStorage.setItem(TABLEWARE_KEY, JSON.stringify(list));
  recordDeletedTableware(id);
}

export async function importBackup(data) {
  if (!data || data.app !== "MacroScale" || !Array.isArray(data.meals)) {
    throw new Error("Filen ser inte ut att vara en giltig MacroScale-backup.");
  }
  const db = await openDB();
  const tx = db.transaction(["meals", "favorites", "recipes", "dayModes"], "readwrite");

  for (const m of data.meals) {
    if (m && m.id && m.dateKey) {
      tx.objectStore("meals").put(m);
    }
  }
  if (Array.isArray(data.favorites)) {
    for (const f of data.favorites) {
      if (f && f.id) {
        tx.objectStore("favorites").put(f);
      }
    }
  }
  if (Array.isArray(data.recipes)) {
    for (const r of data.recipes) {
      if (r && r.id) {
        tx.objectStore("recipes").put(r);
      }
    }
  }
  if (data.dayModes && typeof data.dayModes === "object") {
    for (const [dateKey, mode] of Object.entries(data.dayModes)) {
      tx.objectStore("dayModes").put({ dateKey, mode });
    }
  }

  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });

  if (Array.isArray(data.tableware)) {
    localStorage.setItem(TABLEWARE_KEY, JSON.stringify(data.tableware.slice(0, 12)));
  }

  if (data.targets) {
    const cur = getSettings();
    saveSettings({
      ...cur,
      restTargets: data.targets.rest || cur.restTargets,
      trainingTargets: data.targets.training || cur.trainingTargets,
    });
  }
}

export async function getSyncSnapshot() {
  const [meals, favorites, recipes, dayModes] = await Promise.all([
    getAllMeals(),
    getFavorites(),
    getRecipes(),
    getAllDayModes(),
  ]);
  const settings = getSettings();
  const del = getDeletedIds();
  return {
    meals,
    favorites,
    recipes,
    dayModes,
    dayHealth: getAllDayHealth(),
    feedbackItems: getFeedbackItems(),
    tableware: getTableware(),
    errorLog: getErrorLog(),
    errorLogClearedAt: getErrorLogClearedAt(),
    deletedMealIds: del.meals,
    deletedFavIds: del.favorites,
    deletedRecipeIds: del.recipes,
    deletedFeedbackIds: del.feedback,
    deletedTablewareIds: del.tableware,
    userName: settings.userName || "",
    userNameUpdatedAt: settings.userNameUpdatedAt || 0,
    aiProfile: settings.aiProfile || "",
    aiProfileUpdatedAt: settings.aiProfileUpdatedAt || 0,
    accentDark: settings.accentDark,
    accentLight: settings.accentLight,
    accentUpdatedAt: settings.accentUpdatedAt || 0,
    debugSyncPhotos: Boolean(settings.debugSyncPhotos),
    useHealthTarget: settings.useHealthTarget !== false,
    healthActiveBaselineKcal: Number.isFinite(Number(settings.healthActiveBaselineKcal))
      ? Math.max(0, Math.round(Number(settings.healthActiveBaselineKcal)))
      : 250,
    healthDeltaKcal: Number.isFinite(Number(settings.healthDeltaKcal)) ? settings.healthDeltaKcal : -300,
    healthWebhookUrl: settings.healthWebhookUrl || "",
    targets: {
      rest: settings.restTargets,
      training: settings.trainingTargets,
    },
  };
}

export async function applySyncedState({
  meals,
  favorites,
  recipes,
  feedbackItems,
  tableware,
  errorLog,
  errorLogClearedAt,
  dayModes,
  dayHealth,
  useHealthTarget,
  healthActiveBaselineKcal,
  healthDeltaKcal,
  healthWebhookUrl,
  deletedMealIds,
  deletedFavIds,
  deletedRecipeIds,
  deletedFeedbackIds,
  deletedTablewareIds,
  userName,
  userNameUpdatedAt,
  aiProfile,
  aiProfileUpdatedAt,
  accentDark,
  accentLight,
  accentUpdatedAt,
  targets,
  syncedAt,
}) {
  const db = await openDB();
  const tx = db.transaction(["meals", "favorites", "recipes", "dayModes"], "readwrite");
  tx.objectStore("meals").clear();
  for (const m of meals || []) {
    tx.objectStore("meals").put(m);
  }
  tx.objectStore("favorites").clear();
  for (const f of favorites || []) {
    tx.objectStore("favorites").put(f);
  }
  if (Array.isArray(recipes)) {
    tx.objectStore("recipes").clear();
    for (const r of recipes) {
      tx.objectStore("recipes").put(r);
    }
  }
  tx.objectStore("dayModes").clear();
  for (const [dateKey, mode] of Object.entries(dayModes || {})) {
    tx.objectStore("dayModes").put({ dateKey, mode });
  }

  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });

  saveDeletedIds({
    meals: deletedMealIds || [],
    favorites: deletedFavIds || [],
    recipes: deletedRecipeIds || [],
    feedback: deletedFeedbackIds || [],
    tableware: deletedTablewareIds || [],
  });

  if (Array.isArray(feedbackItems)) {
    localStorage.setItem(FEEDBACK_KEY, JSON.stringify(feedbackItems.slice(0, 100)));
  }
  if (Array.isArray(tableware)) {
    localStorage.setItem(TABLEWARE_KEY, JSON.stringify(tableware.slice(0, 12)));
  }
  if (dayHealth && typeof dayHealth === "object") {
    saveAllDayHealth(dayHealth);
  }
  if (Array.isArray(errorLog)) {
    localStorage.setItem(ERROR_LOG_KEY, JSON.stringify(errorLog.slice(0, 120)));
  }
  if (Number(errorLogClearedAt) > 0) {
    setErrorLogClearedAt(Number(errorLogClearedAt));
  }

  const cur = getSettings();
  const incomingName = typeof userName === "string" ? userName.trim() : "";
  const incomingNameTs = Number(userNameUpdatedAt) || 0;
  const localNameTs = Number(cur.userNameUpdatedAt) || 0;
  const shouldTakeIncomingName =
    incomingName && (incomingNameTs >= localNameTs || !cur.userName);
  const incomingAi = typeof aiProfile === "string" ? aiProfile.trim() : "";
  const incomingAiTs = Number(aiProfileUpdatedAt) || 0;
  const localAiTs = Number(cur.aiProfileUpdatedAt) || 0;
  const shouldTakeIncomingAi =
    incomingAiTs > localAiTs ||
    (incomingAiTs === localAiTs && incomingAi && !cur.aiProfile);
  const incomingAccentTs = Number(accentUpdatedAt) || 0;
  const localAccentTs = Number(cur.accentUpdatedAt) || 0;
  const shouldTakeIncomingAccent =
    incomingAccentTs > localAccentTs ||
    (incomingAccentTs === localAccentTs && (accentDark || accentLight) && localAccentTs === 0);
  saveSettings({
    ...cur,
    userName: shouldTakeIncomingName ? incomingName : cur.userName,
    userNameUpdatedAt: shouldTakeIncomingName ? incomingNameTs : localNameTs,
    aiProfile: shouldTakeIncomingAi ? incomingAi : cur.aiProfile,
    aiProfileUpdatedAt: shouldTakeIncomingAi ? incomingAiTs : localAiTs,
    accentDark: shouldTakeIncomingAccent ? sanitizeHexColor(accentDark, cur.accentDark) : cur.accentDark,
    accentLight: shouldTakeIncomingAccent ? sanitizeHexColor(accentLight, cur.accentLight) : cur.accentLight,
    accentUpdatedAt: shouldTakeIncomingAccent ? incomingAccentTs : localAccentTs,
    useHealthTarget: typeof useHealthTarget === "boolean" ? useHealthTarget : cur.useHealthTarget,
    healthActiveBaselineKcal: Number.isFinite(Number(healthActiveBaselineKcal))
      ? Math.max(0, Math.round(Number(healthActiveBaselineKcal)))
      : cur.healthActiveBaselineKcal,
    healthDeltaKcal: Number.isFinite(Number(healthDeltaKcal)) ? Math.round(Number(healthDeltaKcal)) : cur.healthDeltaKcal,
    healthWebhookUrl: typeof healthWebhookUrl === "string" && healthWebhookUrl.trim() ? healthWebhookUrl.trim() : cur.healthWebhookUrl,
    lastDriveSync: syncedAt || new Date().toISOString(),
    restTargets: targets?.rest || cur.restTargets,
    trainingTargets: targets?.training || cur.trainingTargets,
  });
}
