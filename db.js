// IndexedDB + Settings storage for MacroScale (100% local in browser)

const DB_NAME = "macroscale_db";
const DB_VERSION = 1;
const SETTINGS_KEY = "macroscale_settings_v1";
const DELETED_KEY = "macroscale_deleted_v1";
const RETIRED_MODELS = new Set(["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"]);

export const DEFAULT_SETTINGS = {
  apiKey: "",
  model: "gemini-3.5-flash-lite",
  googleClientId: "",
  lastDriveSync: "",
  restTargets: {
    kcal: 2300,
    protein: 140,
    carbs: 245,
    fat: 75,
    fiber: 30,
  },
  trainingTargets: {
    kcal: 2550,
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
    return {
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
      model,
      googleClientId: typeof parsed.googleClientId === "string" ? parsed.googleClientId : "",
      lastDriveSync: typeof parsed.lastDriveSync === "string" ? parsed.lastDriveSync : "",
      restTargets: { ...DEFAULT_SETTINGS.restTargets, ...(parsed.restTargets || {}) },
      trainingTargets: { ...DEFAULT_SETTINGS.trainingTargets, ...(parsed.trainingTargets || {}) },
    };
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export function saveSettings(next) {
  const merged = {
    apiKey: typeof next.apiKey === "string" ? next.apiKey.trim() : "",
    model: next.model || DEFAULT_SETTINGS.model,
    googleClientId: typeof next.googleClientId === "string" ? next.googleClientId.trim() : "",
    lastDriveSync: typeof next.lastDriveSync === "string" ? next.lastDriveSync : "",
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
    };
  } catch {
    return { meals: [], favorites: [] };
  }
}

function saveDeletedIds(obj) {
  localStorage.setItem(
    DELETED_KEY,
    JSON.stringify({
      meals: (obj.meals || []).slice(-300),
      favorites: (obj.favorites || []).slice(-100),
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
  const [meals, favorites, dayModes] = await Promise.all([
    getAllMeals(),
    getFavorites(),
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
  }

  return payload;
}

export async function importBackup(data) {
  if (!data || data.app !== "MacroScale" || !Array.isArray(data.meals)) {
    throw new Error("Filen ser inte ut att vara en giltig MacroScale-backup.");
  }
  const db = await openDB();
  const tx = db.transaction(["meals", "favorites", "dayModes"], "readwrite");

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
  const [meals, favorites, dayModes] = await Promise.all([
    getAllMeals(),
    getFavorites(),
    getAllDayModes(),
  ]);
  const settings = getSettings();
  const del = getDeletedIds();
  return {
    meals,
    favorites,
    dayModes,
    deletedMealIds: del.meals,
    deletedFavIds: del.favorites,
    targets: {
      rest: settings.restTargets,
      training: settings.trainingTargets,
    },
  };
}

export async function applySyncedState({ meals, favorites, dayModes, deletedMealIds, deletedFavIds, targets, syncedAt }) {
  const db = await openDB();
  const tx = db.transaction(["meals", "favorites", "dayModes"], "readwrite");
  tx.objectStore("meals").clear();
  for (const m of meals || []) {
    tx.objectStore("meals").put(m);
  }
  tx.objectStore("favorites").clear();
  for (const f of favorites || []) {
    tx.objectStore("favorites").put(f);
  }
  tx.objectStore("dayModes").clear();
  for (const [dateKey, mode] of Object.entries(dayModes || {})) {
    tx.objectStore("dayModes").put({ dateKey, mode });
  }

  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });

  saveDeletedIds({ meals: deletedMealIds || [], favorites: deletedFavIds || [] });

  const cur = getSettings();
  saveSettings({
    ...cur,
    lastDriveSync: syncedAt || new Date().toISOString(),
    restTargets: targets?.rest || cur.restTargets,
    trainingTargets: targets?.training || cur.trainingTargets,
  });
}
