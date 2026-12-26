// Copyright (c) 2026 Daniel Granström. All rights reserved.
// IndexedDB + Settings storage for MacroScale (100% local in browser)

const DB_NAME = "macroscale_db";
const DB_VERSION = 2;
const SETTINGS_KEY = "macroscale_settings_v1";
const DELETED_KEY = "macroscale_deleted_v1";
const ERROR_LOG_KEY = "macroscale_error_log_v1";
const ERROR_LOG_CLEARED_KEY = "macroscale_error_log_cleared_v1";
const FEEDBACK_KEY = "macroscale_feedback_v1";
const HEALTH_KEY = "macroscale_day_health_v1";
const DAY_NOTES_KEY = "macroscale_day_notes_v1";
const TELEMETRY_KEY = "macroscale_edit_telemetry_v1";
const TELEMETRY_CLEARED_KEY = "macroscale_edit_telemetry_cleared_v1";
const RETIRED_MODELS = new Set(["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"]);

export const APP_VERSION = "5.0.6";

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
  languageUpdatedAt: 0,
  theme: "auto",
  themeUpdatedAt: 0,
  accentDark: "#f8fafc",
  accentLight: "#111111",
  accentUpdatedAt: 0,
  userName: "",
  userNameUpdatedAt: 0,
  aiProfile: "",
  aiProfileUpdatedAt: 0,
  apiKey: "",
  apiKeyUpdatedAt: 0,
  model: "gemini-3.5-flash-lite",
  modelUpdatedAt: 0,
  googleClientId: "",
  lastDriveSync: "",
  debugSyncPhotos: false,
  useHealthTarget: true,
  healthActiveBaselineKcal: 250,
  healthDeltaKcal: -300,
  healthShortcutName: "MacroScale-Health",
  healthWebhookUrl: "",
  targetsUpdatedAt: 0,
  restTargets: {
    kcal: 2000,
    protein: 125,
    carbs: 215,
    fat: 64,
    fiber: 32,
  },
  trainingTargets: {
    kcal: 2300,
    protein: 125,
    carbs: 290,
    fat: 64,
    fiber: 32,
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
      languageUpdatedAt: Number(parsed.languageUpdatedAt) || 0,
      theme,
      themeUpdatedAt: Number(parsed.themeUpdatedAt) || 0,
      accentDark,
      accentLight,
      accentUpdatedAt: Number(parsed.accentUpdatedAt) || 0,
      userName: typeof parsed.userName === "string" ? parsed.userName.trim() : "",
      userNameUpdatedAt: Number(parsed.userNameUpdatedAt) || 0,
      aiProfile: typeof parsed.aiProfile === "string" ? parsed.aiProfile.trim() : "",
      aiProfileUpdatedAt: Number(parsed.aiProfileUpdatedAt) || 0,
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
      apiKeyUpdatedAt: Number(parsed.apiKeyUpdatedAt) || 0,
      model,
      modelUpdatedAt: Number(parsed.modelUpdatedAt) || 0,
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
      targetsUpdatedAt: Number(parsed.targetsUpdatedAt) || 0,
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
    languageUpdatedAt: Number(next.languageUpdatedAt) || 0,
    theme,
    themeUpdatedAt: Number(next.themeUpdatedAt) || 0,
    accentDark: sanitizeHexColor(next.accentDark, DEFAULT_SETTINGS.accentDark),
    accentLight: sanitizeHexColor(next.accentLight, DEFAULT_SETTINGS.accentLight),
    accentUpdatedAt: Number(next.accentUpdatedAt) || 0,
    userName: typeof next.userName === "string" ? next.userName.trim() : "",
    userNameUpdatedAt: Number(next.userNameUpdatedAt) || 0,
    aiProfile: typeof next.aiProfile === "string" ? next.aiProfile.trim() : "",
    aiProfileUpdatedAt: Number(next.aiProfileUpdatedAt) || 0,
    apiKey: typeof next.apiKey === "string" ? next.apiKey.trim() : "",
    apiKeyUpdatedAt: Number(next.apiKeyUpdatedAt) || 0,
    model: next.model || DEFAULT_SETTINGS.model,
    modelUpdatedAt: Number(next.modelUpdatedAt) || 0,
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
    targetsUpdatedAt: Number(next.targetsUpdatedAt) || 0,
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
    };
  } catch {
    return { meals: [], favorites: [], recipes: [], feedback: [] };
  }
}

function saveDeletedIds(obj) {
  localStorage.setItem(
    DELETED_KEY,
    JSON.stringify({
      meals: (obj.meals || []).slice(-300),
      favorites: (obj.favorites || []).slice(-100),
      recipes: (obj.recipes || []).slice(-100),
      feedback: (obj.feedback || []).slice(-250),
    })
  );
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

function sanitizeHourlyActive(raw) {
  if (!raw) return undefined;
  if (Array.isArray(raw)) {
    const arr = raw.slice(0, 24).map((v) => Math.max(0, Math.round(Number(v) || 0)));
    return arr.some((v) => v > 0) ? arr : undefined;
  }
  if (typeof raw === "object") {
    const arr = Array.from({ length: 24 }, (_, h) => {
      const k1 = String(h);
      const k2 = String(h).padStart(2, "0");
      return Math.max(0, Math.round(Number(raw[k2] ?? raw[k1]) || 0));
    });
    return arr.some((v) => v > 0) ? arr : undefined;
  }
  return undefined;
}

function sanitizeWorkouts(raw) {
  if (!Array.isArray(raw)) return undefined;
  const clean = raw
    .filter((w) => w && (w.start || Number.isFinite(Number(w.startHour))))
    .map((w) => ({
      start: String(w.start || "").slice(0, 8),
      end: String(w.end || "").slice(0, 8),
      durationMin: Math.max(0, Math.round(Number(w.durationMin) || 0)),
      kcal: Math.max(0, Math.round(Number(w.kcal) || 0)),
      type: String(w.type || "").trim().slice(0, 40),
    }))
    .slice(0, 12);
  return clean.length > 0 ? clean : undefined;
}

export function saveDayHealth(dateKey, entry) {
  if (!dateKey || !entry) return null;
  const all = getAllDayHealth();
  const prev = all[dateKey] || {};
  const hourlyActive = sanitizeHourlyActive(entry.hourlyActive ?? prev.hourlyActive);
  const workouts = sanitizeWorkouts(entry.workouts ?? prev.workouts);
  const next = {
    activeKcal: Math.max(0, Math.round(Number(entry.activeKcal ?? prev.activeKcal) || 0)),
    restingKcal: Math.max(0, Math.round(Number(entry.restingKcal ?? prev.restingKcal) || 0)),
    totalBurn: Math.max(0, Math.round(Number(entry.totalBurn ?? prev.totalBurn) || 0)),
    updatedAt: Number(entry.updatedAt) || Date.now(),
    ...(hourlyActive ? { hourlyActive } : {}),
    ...(workouts ? { workouts } : {}),
  };
  all[dateKey] = next;
  localStorage.setItem(HEALTH_KEY, JSON.stringify(all));
  return next;
}

export function saveAllDayHealth(map) {
  if (!map || typeof map !== "object") return;
  localStorage.setItem(HEALTH_KEY, JSON.stringify(map));
}

export function getAllDayNotes() {
  try {
    const raw = JSON.parse(localStorage.getItem(DAY_NOTES_KEY) || "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

export function getDayNote(dateKey) {
  if (!dateKey) return "";
  const entry = getAllDayNotes()[dateKey];
  if (!entry) return "";
  return typeof entry === "string" ? entry : String(entry.text || "");
}

export function saveDayNote(dateKey, text) {
  if (!dateKey) return "";
  const clean = String(text || "").trim().slice(0, 400);
  const all = getAllDayNotes();
  all[dateKey] = { text: clean, updatedAt: Date.now() };
  localStorage.setItem(DAY_NOTES_KEY, JSON.stringify(all));
  return clean;
}

export function saveAllDayNotes(map) {
  if (!map || typeof map !== "object") return;
  localStorage.setItem(DAY_NOTES_KEY, JSON.stringify(map));
}

export function getEditTelemetryClearedAt() {
  try {
    return Number(localStorage.getItem(TELEMETRY_CLEARED_KEY)) || 0;
  } catch {
    return 0;
  }
}

export function setEditTelemetryClearedAt(ts) {
  try {
    const val = Number(ts) || 0;
    if (val > 0) localStorage.setItem(TELEMETRY_CLEARED_KEY, String(val));
  } catch {
    // ignore
  }
}

export function getEditTelemetry() {
  try {
    const raw = JSON.parse(localStorage.getItem(TELEMETRY_KEY) || "[]");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export function logEditTelemetry(kind, payload = {}) {
  try {
    const entry = {
      id: `tel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      ts: Date.now(),
      iso: new Date().toISOString(),
      version: APP_VERSION,
      kind: String(kind || "edit").slice(0, 32),
      ...payload,
    };
    const prev = getEditTelemetry();
    prev.unshift(entry);
    localStorage.setItem(TELEMETRY_KEY, JSON.stringify(prev.slice(0, 150)));
    return entry;
  } catch {
    return null;
  }
}

export function clearEditTelemetry() {
  try {
    localStorage.removeItem(TELEMETRY_KEY);
    setEditTelemetryClearedAt(Date.now());
  } catch {
    // ignore
  }
}

function normalizeFeedbackStorageList(items) {
  const arr = (Array.isArray(items) ? items : [])
    .filter((f) => f && f.id)
    .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  const open = arr.filter((f) => f.status !== "done" && f.status !== "archived");
  const done = arr.filter((f) => f.status === "done" || f.status === "archived").slice(0, 40);
  return [...open, ...done];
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
  localStorage.setItem(FEEDBACK_KEY, JSON.stringify(normalizeFeedbackStorageList(list)));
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
  }

  return payload;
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
    dayNotes: getAllDayNotes(),
    feedbackItems: getFeedbackItems(),
    errorLog: getErrorLog(),
    errorLogClearedAt: getErrorLogClearedAt(),
    editTelemetry: getEditTelemetry(),
    editTelemetryClearedAt: getEditTelemetryClearedAt(),
    deletedMealIds: del.meals,
    deletedFavIds: del.favorites,
    deletedRecipeIds: del.recipes,
    deletedFeedbackIds: del.feedback,
    userName: settings.userName || "",
    userNameUpdatedAt: settings.userNameUpdatedAt || 0,
    language: settings.language || "sv",
    languageUpdatedAt: settings.languageUpdatedAt || 0,
    theme: settings.theme || "auto",
    themeUpdatedAt: settings.themeUpdatedAt || 0,
    model: settings.model || DEFAULT_SETTINGS.model,
    modelUpdatedAt: settings.modelUpdatedAt || 0,
    apiKey: settings.apiKey || "",
    apiKeyUpdatedAt: settings.apiKeyUpdatedAt || 0,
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
    targetsUpdatedAt: settings.targetsUpdatedAt || 0,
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
  errorLog,
  errorLogClearedAt,
  editTelemetry,
  editTelemetryClearedAt,
  dayModes,
  dayHealth,
  dayNotes,
  useHealthTarget,
  healthActiveBaselineKcal,
  healthDeltaKcal,
  healthWebhookUrl,
  deletedMealIds,
  deletedFavIds,
  deletedRecipeIds,
  deletedFeedbackIds,
  userName,
  userNameUpdatedAt,
  language,
  languageUpdatedAt,
  theme,
  themeUpdatedAt,
  model,
  modelUpdatedAt,
  apiKey,
  apiKeyUpdatedAt,
  aiProfile,
  aiProfileUpdatedAt,
  accentDark,
  accentLight,
  accentUpdatedAt,
  targetsUpdatedAt,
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
  });

  if (Array.isArray(feedbackItems)) {
    localStorage.setItem(FEEDBACK_KEY, JSON.stringify(normalizeFeedbackStorageList(feedbackItems)));
  }
  try {
    localStorage.removeItem("macroscale_tableware_v1");
  } catch {
    // ignore storage errors
  }
  if (dayHealth && typeof dayHealth === "object") {
    saveAllDayHealth(dayHealth);
  }
  if (dayNotes && typeof dayNotes === "object") {
    saveAllDayNotes(dayNotes);
  }
  if (Array.isArray(errorLog)) {
    localStorage.setItem(ERROR_LOG_KEY, JSON.stringify(errorLog.slice(0, 120)));
  }
  if (Number(errorLogClearedAt) > 0) {
    setErrorLogClearedAt(Number(errorLogClearedAt));
  }
  if (Array.isArray(editTelemetry)) {
    localStorage.setItem(TELEMETRY_KEY, JSON.stringify(editTelemetry.slice(0, 150)));
  }
  if (Number(editTelemetryClearedAt) > 0) {
    setEditTelemetryClearedAt(Number(editTelemetryClearedAt));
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
  const incomingLangTs = Number(languageUpdatedAt) || 0;
  const localLangTs = Number(cur.languageUpdatedAt) || 0;
  const shouldTakeIncomingLang =
    (language === "sv" || language === "fi") &&
    (incomingLangTs > localLangTs || (incomingLangTs === localLangTs && localLangTs === 0));
  const incomingThemeTs = Number(themeUpdatedAt) || 0;
  const localThemeTs = Number(cur.themeUpdatedAt) || 0;
  const shouldTakeIncomingTheme =
    ["auto", "light", "dark"].includes(theme) &&
    (incomingThemeTs > localThemeTs || (incomingThemeTs === localThemeTs && localThemeTs === 0));
  const incomingModel = typeof model === "string" && model.trim() && !RETIRED_MODELS.has(model.trim()) ? model.trim() : "";
  const incomingModelTs = Number(modelUpdatedAt) || 0;
  const localModelTs = Number(cur.modelUpdatedAt) || 0;
  const shouldTakeIncomingModel =
    incomingModel &&
    (incomingModelTs > localModelTs || (incomingModelTs === localModelTs && localModelTs === 0));
  const incomingApiKey = typeof apiKey === "string" ? apiKey.trim() : "";
  const incomingApiKeyTs = Number(apiKeyUpdatedAt) || 0;
  const localApiKeyTs = Number(cur.apiKeyUpdatedAt) || 0;
  const shouldTakeIncomingApiKey =
    incomingApiKey && (incomingApiKeyTs > localApiKeyTs || !cur.apiKey);
  saveSettings({
    ...cur,
    language: shouldTakeIncomingLang ? language : cur.language,
    languageUpdatedAt: shouldTakeIncomingLang ? incomingLangTs : localLangTs,
    theme: shouldTakeIncomingTheme ? theme : cur.theme,
    themeUpdatedAt: shouldTakeIncomingTheme ? incomingThemeTs : localThemeTs,
    model: shouldTakeIncomingModel ? incomingModel : cur.model,
    modelUpdatedAt: shouldTakeIncomingModel ? incomingModelTs : localModelTs,
    apiKey: shouldTakeIncomingApiKey ? incomingApiKey : cur.apiKey,
    apiKeyUpdatedAt: shouldTakeIncomingApiKey ? incomingApiKeyTs : localApiKeyTs,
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
    targetsUpdatedAt: Math.max(Number(targetsUpdatedAt) || 0, Number(cur.targetsUpdatedAt) || 0),
    restTargets: targets?.rest || cur.restTargets,
    trainingTargets: targets?.training || cur.trainingTargets,
  });
}
