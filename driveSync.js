// Copyright (c) 2026 Daniel Granström. All rights reserved.
// Google Drive sync module for MacroScale (drive.file scope via Google Identity Services)

const GIS_URL = "https://accounts.google.com/gsi/client";
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const SYNC_FILENAME = "macroscale_sync.json";

let gisPromise = null;
let cachedToken = null;
let tokenExpiresAt = 0;

function loadGisScript() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (gisPromise) return gisPromise;

  gisPromise = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = GIS_URL;
    s.async = true;
    s.onload = () => {
      if (window.google?.accounts?.oauth2) {
        resolve();
      } else {
        gisPromise = null;
        reject(new Error("Google-inloggningen kunde inte laddas."));
      }
    };
    s.onerror = () => {
      gisPromise = null;
      reject(new Error("Kunde inte ansluta till Google Identity Services."));
    };
    document.head.appendChild(s);
  });
  return gisPromise;
}

export async function requestDriveToken(clientId) {
  const cleanId = String(clientId || "").trim();
  if (!cleanId) {
    throw new Error("Lägg in ditt Google OAuth Client ID i Inställningar först.");
  }

  if (cachedToken && Date.now() < tokenExpiresAt - 60000) {
    return cachedToken;
  }

  await loadGisScript();

  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: cleanId,
      scope: DRIVE_SCOPE,
      callback: (resp) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error_description || resp.error || "Google-inloggningen avbröts."));
          return;
        }
        cachedToken = resp.access_token;
        const expiresSec = Number(resp.expires_in) || 3600;
        tokenExpiresAt = Date.now() + expiresSec * 1000;
        resolve(cachedToken);
      },
      error_callback: (err) => {
        reject(new Error(err?.message || "Kunde inte öppna Google-inloggningen."));
      },
    });
    client.requestAccessToken({ prompt: "" });
  });
}

function mergeCollections(localArr, remoteArr, deletedSet) {
  const map = new Map();
  for (const item of [...(localArr || []), ...(remoteArr || [])]) {
    if (!item || !item.id || deletedSet.has(item.id)) continue;
    const prev = map.get(item.id);
    if (!prev) {
      map.set(item.id, item);
    } else {
      const prevT = Math.max(Number(prev.updatedAt) || 0, Number(prev.archivedAt) || 0, Number(prev.createdAt) || 0);
      const curT = Math.max(Number(item.updatedAt) || 0, Number(item.archivedAt) || 0, Number(item.createdAt) || 0);
      if (curT >= prevT) {
        // Keep local thumbnail if remote lacks it (sync payload omits photos by default)
        const merged = { ...item };
        if ((!merged.thumbnails || merged.thumbnails.length === 0) && prev.thumbnails?.length) {
          merged.thumbnails = prev.thumbnails;
        }
        map.set(item.id, merged);
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

async function fetchWithRetry(url, options, retries = 1) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fetch(url, options);
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 700));
      }
    }
  }
  throw lastErr;
}

async function findSyncFile(token) {
  const q = encodeURIComponent(`name='${SYNC_FILENAME}' and trashed=false`);
  const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)&spaces=drive`;
  const res = await fetchWithRetry(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error(`Drive-sökning misslyckades (HTTP ${res.status}).`);
  }
  const data = await res.json();
  return data.files?.[0] || null;
}

async function createSyncFile(token, jsonText) {
  const boundary = `macroscale_${Date.now()}`;
  const metadata = JSON.stringify({
    name: SYNC_FILENAME,
    mimeType: "application/json",
  });
  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${metadata}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${jsonText}\r\n` +
    `--${boundary}--`;

  const res = await fetchWithRetry("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": `multipart/related; boundary=${boundary}`,
    },
    body,
  });
  if (!res.ok) {
    throw new Error(`Kunde inte skapa ${SYNC_FILENAME} på Drive (HTTP ${res.status}).`);
  }
  return res.json();
}

async function updateSyncFile(token, fileId, jsonText) {
  const res = await fetchWithRetry(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=UTF-8",
    },
    body: jsonText,
  });
  if (!res.ok) {
    throw new Error(`Kunde inte uppdatera ${SYNC_FILENAME} på Drive (HTTP ${res.status}).`);
  }
  return res.json();
}

export async function syncWithGoogleDrive({ clientId, getLocalState, applyMergedState }) {
  const token = await requestDriveToken(clientId);
  const local = await getLocalState();
  const existing = await findSyncFile(token);

  let remote = null;
  if (existing) {
    const dl = await fetchWithRetry(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(existing.id)}?alt=media`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (dl.ok) {
      try {
        remote = await dl.json();
      } catch {
        remote = null;
      }
    }
  }

  const deletedMealIds = new Set([...(local.deletedMealIds || []), ...(remote?.deletedMealIds || [])]);
  const deletedFavIds = new Set([...(local.deletedFavIds || []), ...(remote?.deletedFavIds || [])]);
  const deletedRecipeIds = new Set([...(local.deletedRecipeIds || []), ...(remote?.deletedRecipeIds || [])]);
  const deletedFeedbackIds = new Set([...(local.deletedFeedbackIds || []), ...(remote?.deletedFeedbackIds || [])]);

  const mergedMeals = mergeCollections(local.meals, remote?.meals, deletedMealIds);
  const mergedFavorites = mergeCollections(local.favorites, remote?.favorites, deletedFavIds);
  const mergedRecipes = mergeCollections(local.recipes, remote?.recipes, deletedRecipeIds);
  const mergedFeedbackAll = mergeCollections(local.feedbackItems, remote?.feedbackItems, deletedFeedbackIds)
    .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  const mergedFeedbackItems = [
    ...mergedFeedbackAll.filter((f) => f.status !== "done" && f.status !== "archived"),
    ...mergedFeedbackAll.filter((f) => f.status === "done" || f.status === "archived").slice(0, 40),
  ];

  const errClearedAt = Math.max(
    Number(local.errorLogClearedAt) || 0,
    Number(remote?.errorLogClearedAt) || 0
  );
  const errMap = new Map();
  for (const e of [...(local.errorLog || []), ...(remote?.errorLog || [])]) {
    if (!e || !e.id) continue;
    const ts = Number(e.ts) || 0;
    if (errClearedAt > 0 && ts <= errClearedAt) continue;
    if (!errMap.has(e.id)) errMap.set(e.id, e);
  }
  const mergedErrorLog = Array.from(errMap.values())
    .sort((a, b) => (b.ts || 0) - (a.ts || 0))
    .slice(0, 120);

  const telClearedAt = Math.max(
    Number(local.editTelemetryClearedAt) || 0,
    Number(remote?.editTelemetryClearedAt) || 0
  );
  const telMap = new Map();
  for (const item of [...(local.editTelemetry || []), ...(remote?.editTelemetry || [])]) {
    if (!item || !item.id) continue;
    const ts = Number(item.ts) || 0;
    if (telClearedAt > 0 && ts <= telClearedAt) continue;
    if (!telMap.has(item.id)) telMap.set(item.id, item);
  }
  const mergedEditTelemetry = Array.from(telMap.values())
    .sort((a, b) => (b.ts || 0) - (a.ts || 0))
    .slice(0, 150);

  const mergedDayModes = { ...(remote?.dayModes || {}), ...(local.dayModes || {}) };
  const mergedDayHealth = { ...(remote?.dayHealth || {}) };
  for (const [dk, entry] of Object.entries(local.dayHealth || {})) {
    const prev = mergedDayHealth[dk];
    if (!prev || (Number(entry?.updatedAt) || 0) >= (Number(prev?.updatedAt) || 0)) {
      mergedDayHealth[dk] = entry;
    }
  }
  const mergedDayNotes = { ...(remote?.dayNotes || {}) };
  for (const [dk, entry] of Object.entries(local.dayNotes || {})) {
    const normEntry = typeof entry === "string" ? { text: entry, updatedAt: 1 } : entry;
    const prevRaw = mergedDayNotes[dk];
    const prev = typeof prevRaw === "string" ? { text: prevRaw, updatedAt: 1 } : prevRaw;
    if (!prev || (Number(normEntry?.updatedAt) || 0) >= (Number(prev?.updatedAt) || 0)) {
      mergedDayNotes[dk] = normEntry;
    }
  }
  const mergedUseHealthTarget = local.useHealthTarget !== undefined ? Boolean(local.useHealthTarget) : (remote?.useHealthTarget !== false);
  const mergedHealthActiveBaselineKcal = Number.isFinite(Number(local.healthActiveBaselineKcal))
    ? Math.max(0, Math.round(Number(local.healthActiveBaselineKcal)))
    : (Number.isFinite(Number(remote?.healthActiveBaselineKcal))
        ? Math.max(0, Math.round(Number(remote.healthActiveBaselineKcal)))
        : 250);
  const mergedHealthDeltaKcal = Number.isFinite(Number(local.healthDeltaKcal))
    ? Math.round(Number(local.healthDeltaKcal))
    : (Number.isFinite(Number(remote?.healthDeltaKcal)) ? Math.round(Number(remote.healthDeltaKcal)) : -300);
  const mergedHealthWebhookUrl = (local.healthWebhookUrl || "").trim() || (remote?.healthWebhookUrl || "").trim();
  const localTargetsTs = Number(local.targetsUpdatedAt) || 0;
  const remoteTargetsTs = Number(remote?.targetsUpdatedAt) || 0;
  const isDefaultTargets = (t) =>
    t?.rest &&
    Number(t.rest.protein) === 125 &&
    Number(t.rest.carbs) === 215 &&
    Number(t.rest.fat) === 64 &&
    Number(t.rest.fiber) === 32;
  let mergedTargets = local.targets || remote?.targets;
  let mergedTargetsUpdatedAt = Math.max(localTargetsTs, remoteTargetsTs);
  if (remote?.targets && remoteTargetsTs > localTargetsTs) {
    mergedTargets = remote.targets;
    mergedTargetsUpdatedAt = remoteTargetsTs;
  } else if (remote?.targets && localTargetsTs === 0 && isDefaultTargets(local.targets) && !isDefaultTargets(remote.targets)) {
    mergedTargets = remote.targets;
  }
  const localAccentTs = Number(local.accentUpdatedAt) || 0;
  const remoteAccentTs = Number(remote?.accentUpdatedAt) || 0;
  let mergedAccentDark = local.accentDark || remote?.accentDark || "";
  let mergedAccentLight = local.accentLight || remote?.accentLight || "";
  let mergedAccentUpdatedAt = Math.max(localAccentTs, remoteAccentTs);
  if (remoteAccentTs > localAccentTs && (remote?.accentDark || remote?.accentLight)) {
    mergedAccentDark = remote.accentDark || mergedAccentDark;
    mergedAccentLight = remote.accentLight || mergedAccentLight;
    mergedAccentUpdatedAt = remoteAccentTs;
  } else if (localAccentTs > remoteAccentTs) {
    mergedAccentDark = local.accentDark || mergedAccentDark;
    mergedAccentLight = local.accentLight || mergedAccentLight;
    mergedAccentUpdatedAt = localAccentTs;
  } else {
    const remoteHasCustomAccent =
      (remote?.accentDark && remote.accentDark.toLowerCase() !== "#f8fafc") ||
      (remote?.accentLight && remote.accentLight.toLowerCase() !== "#111111");
    const localIsDefaultAccent =
      (!local.accentDark || local.accentDark.toLowerCase() === "#f8fafc") &&
      (!local.accentLight || local.accentLight.toLowerCase() === "#111111");
    if (remoteHasCustomAccent && localIsDefaultAccent) {
      mergedAccentDark = remote.accentDark || mergedAccentDark;
      mergedAccentLight = remote.accentLight || mergedAccentLight;
    }
  }
  const localName = (local.userName || "").trim();
  const remoteName = (remote?.userName || "").trim();
  const localNameTs = Number(local.userNameUpdatedAt) || 0;
  const remoteNameTs = Number(remote?.userNameUpdatedAt) || 0;
  let mergedUserName = localName || remoteName;
  let mergedUserNameUpdatedAt = Math.max(localNameTs, remoteNameTs);
  if (remoteName && (!localName || remoteNameTs > localNameTs)) {
    mergedUserName = remoteName;
    mergedUserNameUpdatedAt = remoteNameTs;
  } else if (localName && localNameTs >= remoteNameTs) {
    mergedUserName = localName;
    mergedUserNameUpdatedAt = localNameTs;
  }

  const localAiProfile = (local.aiProfile || "").trim();
  const remoteAiProfile = (remote?.aiProfile || "").trim();
  const localAiTs = Number(local.aiProfileUpdatedAt) || 0;
  const remoteAiTs = Number(remote?.aiProfileUpdatedAt) || 0;
  let mergedAiProfile = localAiProfile || remoteAiProfile;
  let mergedAiProfileUpdatedAt = Math.max(localAiTs, remoteAiTs);
  if (remoteAiTs > localAiTs || (!localAiProfile && remoteAiProfile && localAiTs === 0)) {
    mergedAiProfile = remoteAiProfile;
    mergedAiProfileUpdatedAt = remoteAiTs;
  } else if (localAiTs >= remoteAiTs && (localAiProfile || localAiTs > 0)) {
    mergedAiProfile = localAiProfile;
    mergedAiProfileUpdatedAt = localAiTs;
  }

  const localLang = local.language === "fi" ? "fi" : "sv";
  const remoteLang = remote?.language === "fi" ? "fi" : (remote?.language === "sv" ? "sv" : "");
  const localLangTs = Number(local.languageUpdatedAt) || 0;
  const remoteLangTs = Number(remote?.languageUpdatedAt) || 0;
  let mergedLanguage = localLang;
  let mergedLanguageUpdatedAt = Math.max(localLangTs, remoteLangTs);
  if (remoteLang && (remoteLangTs > localLangTs || (localLangTs === 0 && remoteLangTs === 0 && remoteLang !== "sv"))) {
    mergedLanguage = remoteLang;
    mergedLanguageUpdatedAt = remoteLangTs;
  }

  const validThemes = new Set(["auto", "light", "dark"]);
  const localTheme = validThemes.has(local.theme) ? local.theme : "auto";
  const remoteTheme = validThemes.has(remote?.theme) ? remote.theme : "";
  const localThemeTs = Number(local.themeUpdatedAt) || 0;
  const remoteThemeTs = Number(remote?.themeUpdatedAt) || 0;
  let mergedTheme = localTheme;
  let mergedThemeUpdatedAt = Math.max(localThemeTs, remoteThemeTs);
  if (remoteTheme && (remoteThemeTs > localThemeTs || (localThemeTs === 0 && remoteThemeTs === 0 && remoteTheme !== "auto"))) {
    mergedTheme = remoteTheme;
    mergedThemeUpdatedAt = remoteThemeTs;
  }

  const localModel = (local.model || "").trim();
  const remoteModel = (remote?.model || "").trim();
  const localModelTs = Number(local.modelUpdatedAt) || 0;
  const remoteModelTs = Number(remote?.modelUpdatedAt) || 0;
  let mergedModel = localModel || remoteModel;
  let mergedModelUpdatedAt = Math.max(localModelTs, remoteModelTs);
  if (remoteModel && (remoteModelTs > localModelTs || (!localModel && remoteModel) || (localModelTs === 0 && remoteModelTs === 0 && remoteModel !== "gemini-3.5-flash-lite"))) {
    mergedModel = remoteModel;
    mergedModelUpdatedAt = remoteModelTs;
  }

  const localApiKey = (local.apiKey || "").trim();
  const remoteApiKey = (remote?.apiKey || "").trim();
  const localApiKeyTs = Number(local.apiKeyUpdatedAt) || 0;
  const remoteApiKeyTs = Number(remote?.apiKeyUpdatedAt) || 0;
  let mergedApiKey = localApiKey || remoteApiKey;
  let mergedApiKeyUpdatedAt = Math.max(localApiKeyTs, remoteApiKeyTs);
  if (remoteApiKey && (!localApiKey || remoteApiKeyTs > localApiKeyTs)) {
    mergedApiKey = remoteApiKey;
    mergedApiKeyUpdatedAt = remoteApiKeyTs;
  } else if (localApiKey && localApiKeyTs >= remoteApiKeyTs) {
    mergedApiKey = localApiKey;
    mergedApiKeyUpdatedAt = localApiKeyTs;
  }

  const syncedAt = new Date().toISOString();

  await applyMergedState({
    meals: mergedMeals,
    favorites: mergedFavorites,
    recipes: mergedRecipes,
    feedbackItems: mergedFeedbackItems,
    errorLog: mergedErrorLog,
    errorLogClearedAt: errClearedAt,
    editTelemetry: mergedEditTelemetry,
    editTelemetryClearedAt: telClearedAt,
    dayModes: mergedDayModes,
    dayHealth: mergedDayHealth,
    dayNotes: mergedDayNotes,
    useHealthTarget: mergedUseHealthTarget,
    healthActiveBaselineKcal: mergedHealthActiveBaselineKcal,
    healthDeltaKcal: mergedHealthDeltaKcal,
    healthWebhookUrl: mergedHealthWebhookUrl,
    deletedMealIds: Array.from(deletedMealIds),
    deletedFavIds: Array.from(deletedFavIds),
    deletedRecipeIds: Array.from(deletedRecipeIds),
    deletedFeedbackIds: Array.from(deletedFeedbackIds),
    userName: mergedUserName,
    userNameUpdatedAt: mergedUserNameUpdatedAt,
    language: mergedLanguage,
    languageUpdatedAt: mergedLanguageUpdatedAt,
    theme: mergedTheme,
    themeUpdatedAt: mergedThemeUpdatedAt,
    model: mergedModel,
    modelUpdatedAt: mergedModelUpdatedAt,
    apiKey: mergedApiKey,
    apiKeyUpdatedAt: mergedApiKeyUpdatedAt,
    aiProfile: mergedAiProfile,
    aiProfileUpdatedAt: mergedAiProfileUpdatedAt,
    accentDark: mergedAccentDark,
    accentLight: mergedAccentLight,
    accentUpdatedAt: mergedAccentUpdatedAt,
    targetsUpdatedAt: mergedTargetsUpdatedAt,
    targets: mergedTargets,
    syncedAt,
  });

  const stripHeavyItemImages = (items) =>
    Array.isArray(items)
      ? items.map((it) => {
          if (it && typeof it.imageUrl === "string" && it.imageUrl.startsWith("data:") && it.imageUrl.length > 20000) {
            const { imageUrl, ...rest } = it;
            return rest;
          }
          return it;
        })
      : items;

  const includeRecentPhotos = Boolean(local.debugSyncPhotos);
  const cutoffDate = new Date(Date.now() - 3 * 86400000);
  const cutoffDateKey = `${cutoffDate.getFullYear()}-${String(cutoffDate.getMonth() + 1).padStart(2, "0")}-${String(cutoffDate.getDate()).padStart(2, "0")}`;

  // Upload lightweight payload (without thumbnails, unless debugSyncPhotos is enabled for the last 3 days)
  const uploadPayload = {
    app: "MacroScale",
    syncedAt,
    userName: mergedUserName,
    userNameUpdatedAt: mergedUserNameUpdatedAt,
    language: mergedLanguage,
    languageUpdatedAt: mergedLanguageUpdatedAt,
    theme: mergedTheme,
    themeUpdatedAt: mergedThemeUpdatedAt,
    model: mergedModel,
    modelUpdatedAt: mergedModelUpdatedAt,
    apiKey: mergedApiKey,
    apiKeyUpdatedAt: mergedApiKeyUpdatedAt,
    aiProfile: mergedAiProfile,
    aiProfileUpdatedAt: mergedAiProfileUpdatedAt,
    accentDark: mergedAccentDark,
    accentLight: mergedAccentLight,
    accentUpdatedAt: mergedAccentUpdatedAt,
    targetsUpdatedAt: mergedTargetsUpdatedAt,
    targets: mergedTargets,
    dayModes: mergedDayModes,
    dayHealth: mergedDayHealth,
    dayNotes: mergedDayNotes,
    useHealthTarget: mergedUseHealthTarget,
    healthActiveBaselineKcal: mergedHealthActiveBaselineKcal,
    healthDeltaKcal: mergedHealthDeltaKcal,
    healthWebhookUrl: mergedHealthWebhookUrl,
    deletedMealIds: Array.from(deletedMealIds),
    deletedFavIds: Array.from(deletedFavIds),
    deletedRecipeIds: Array.from(deletedRecipeIds),
    deletedFeedbackIds: Array.from(deletedFeedbackIds),
    meals: mergedMeals.map(({ thumbnails, items, ...rest }) => {
      const keepMealPhotos = includeRecentPhotos && String(rest.dateKey || "") >= cutoffDateKey;
      return {
        ...rest,
        ...(keepMealPhotos && Array.isArray(thumbnails) && thumbnails.length > 0
          ? { thumbnails: thumbnails.slice(0, 2) }
          : {}),
        items: keepMealPhotos ? items : stripHeavyItemImages(items),
      };
    }),
    favorites: mergedFavorites.map(({ thumbnails, items, ...rest }) => ({
      ...rest,
      items: stripHeavyItemImages(items),
    })),
    recipes: mergedRecipes,
    feedbackItems: mergedFeedbackItems,
    errorLog: mergedErrorLog,
    errorLogClearedAt: errClearedAt,
    editTelemetry: mergedEditTelemetry,
    editTelemetryClearedAt: telClearedAt,
  };

  const jsonText = JSON.stringify(uploadPayload, null, 2);
  if (existing) {
    await updateSyncFile(token, existing.id, jsonText);
  } else {
    await createSyncFile(token, jsonText);
  }

  return {
    syncedAt,
    mealCount: mergedMeals.length,
    recipeCount: mergedRecipes.length,
    created: !existing,
  };
}
