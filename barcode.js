// Copyright (c) 2026 Daniel Granström. All rights reserved.
// Barcode scanning (@ericblade/quagga2) + Open Food Facts v2 API lookup for MacroScale

const BARCODE_CACHE_KEY = "macroscale_barcode_cache_v5";
const RECENT_BARCODES_KEY = "macroscale_recent_barcodes_v1";
const QUAGGA_CDN = "https://cdn.jsdelivr.net/npm/@ericblade/quagga2@1.8.4/dist/quagga.min.js";
const BARCODE_DETECTOR_PONYFILL_CDN = "https://cdn.jsdelivr.net/npm/barcode-detector@3/dist/es/ponyfill.min.js";

let scriptPromise = null;
let wasmDetectorPromise = null;
let isRunning = false;
let currentContainerId = null;
let detectedHandler = null;

async function getFastBarcodeDetector() {
  const wanted = ["ean_13", "ean_8", "upc_a", "upc_e"];
  if (typeof window.BarcodeDetector === "function") {
    try {
      const supported = await window.BarcodeDetector.getSupportedFormats?.();
      const formats = Array.isArray(supported) ? wanted.filter((f) => supported.includes(f)) : wanted;
      if (formats.length > 0) {
        return { detector: new window.BarcodeDetector({ formats }), engine: "native" };
      }
    } catch {
      // fall through to WASM ponyfill
    }
  }
  if (!wasmDetectorPromise) {
    wasmDetectorPromise = import(BARCODE_DETECTOR_PONYFILL_CDN)
      .then((mod) => {
        const Ctor = mod?.BarcodeDetector || mod?.default;
        if (typeof Ctor !== "function") throw new Error("No BarcodeDetector export");
        return new Ctor({ formats: wanted });
      })
      .catch(() => {
        wasmDetectorPromise = null;
        return null;
      });
  }
  const wasmDet = await wasmDetectorPromise;
  if (wasmDet) return { detector: wasmDet, engine: "wasm" };
  return { detector: null, engine: "quagga" };
}

function loadQuaggaLib() {
  if (window.Quagga) return Promise.resolve(window.Quagga);
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = QUAGGA_CDN;
    script.async = true;
    script.onload = () => {
      if (window.Quagga) {
        resolve(window.Quagga);
      } else {
        scriptPromise = null;
        reject(new Error("Streckkodsläsaren kunde inte initieras."));
      }
    };
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error("Kunde inte hämta streckkodsläsaren (kontrollera internetanslutningen)."));
    };
    document.head.appendChild(script);
  });

  return scriptPromise;
}

function readCache() {
  try {
    return JSON.parse(localStorage.getItem(BARCODE_CACHE_KEY) || "{}");
  } catch {
    return {};
  }
}

function writeCache(cache) {
  try {
    const keys = Object.keys(cache);
    if (keys.length > 200) {
      delete cache[keys[0]];
    }
    localStorage.setItem(BARCODE_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // ignore storage quota error
  }
}

function parseWeightGrams(str) {
  if (!str) return null;
  const m = String(str).match(/(\d+(?:[.,]\d+)?)\s*(kg|g|ml|l)\b/i);
  if (!m) return null;
  const val = parseFloat(m[1].replace(",", "."));
  const unit = m[2].toLowerCase();
  if (Number.isNaN(val) || val <= 0) return null;
  if (unit === "kg" || unit === "l") return Math.round(val * 1000);
  return Math.round(val);
}

function parsePieceCount(str) {
  if (!str) return null;
  const m = String(str).match(/(\d+)\s*(st|kpl|pcs|pack|-pack|st\.|x)\b/i);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return n >= 2 && n <= 200 ? n : null;
}

function r1(n) {
  return Math.round((Number(n) || 0) * 10) / 10;
}

function formatProductName(rawName, firstBrand) {
  const r = String(rawName || "").trim();
  if (!r) return "";
  return firstBrand && !r.toLowerCase().includes(firstBrand.toLowerCase())
    ? `${firstBrand} ${r}`
    : r;
}

function resolveCachedProductName(prod, lang = "sv") {
  if (!prod) return "";
  return lang === "fi"
    ? (prod.nameFi || prod.nameSv || prod.name)
    : (prod.nameSv || prod.nameFi || prod.name);
}

function normalizeNutriscore(val) {
  const s = String(val || "").trim().toLowerCase();
  return ["a", "b", "c", "d", "e"].includes(s) ? s : "";
}

export function isValidGtin(raw) {
  const code = String(raw || "").replace(/\D/g, "");
  if (![8, 12, 13, 14].includes(code.length)) return false;
  if (/^(\d)\1+$/.test(code)) return false;
  let sum = 0;
  for (let i = code.length - 2, pos = 0; i >= 0; i--, pos++) {
    const d = code.charCodeAt(i) - 48;
    sum += pos % 2 === 0 ? d * 3 : d;
  }
  const expected = (10 - (sum % 10)) % 10;
  return expected === code.charCodeAt(code.length - 1) - 48;
}

export function recordRecentBarcode(prod, opts = {}) {
  if (!prod?.ean) return;
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_BARCODES_KEY) || "[]");
    const list = Array.isArray(raw) ? raw : [];
    const prev = list.find((x) => x && x.ean === prod.ean) || {};
    const mealTypes = { ...(prev.mealTypes && typeof prev.mealTypes === "object" ? prev.mealTypes : {}) };
    if (opts.mealType) {
      mealTypes[opts.mealType] = Date.now();
    }
    const mode = opts.amountMode ?? prod.lastAmountMode ?? prev.lastAmountMode ?? "pkt";
    const valRaw = opts.amountValue ?? prod.lastAmountValue ?? prev.lastAmountValue ?? "1";
    const entry = {
      ean: prod.ean,
      name: prod.name || prod.nameSv || prod.nameFi || prev.name || "",
      nameSv: prod.nameSv || prod.name || prev.nameSv || "",
      nameFi: prod.nameFi || prod.name || prev.nameFi || "",
      imageUrl: prod.imageUrl || prev.imageUrl || "",
      nutriscore: normalizeNutriscore(prod.nutriscore) || normalizeNutriscore(prev.nutriscore),
      packageGrams: prod.packageGrams ?? prev.packageGrams ?? null,
      packageCount: prod.packageCount ?? prev.packageCount ?? null,
      pieceGrams: prod.pieceGrams ?? prev.pieceGrams ?? null,
      servingLabel: prod.servingLabel || prev.servingLabel || "",
      servingGrams: prod.servingGrams ?? prev.servingGrams ?? null,
      quantityLabel: prod.quantityLabel || prev.quantityLabel || "",
      defaultGrams: prod.defaultGrams || prev.defaultGrams || 100,
      per100g: prod.per100g || prev.per100g || { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 },
      lastAmountMode: mode,
      lastAmountValue: String(valRaw),
      mealTypes,
      lastScannedAt: Date.now(),
    };
    const filtered = list.filter((x) => x && x.ean !== entry.ean);
    filtered.unshift(entry);
    localStorage.setItem(RECENT_BARCODES_KEY, JSON.stringify(filtered.slice(0, 20)));
  } catch {
    // ignore storage error
  }
}

export function getRecentBarcodes(lang = "sv") {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_BARCODES_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((p) => p && p.ean)
      .map((p) => ({
        ...p,
        nutriscore: normalizeNutriscore(p.nutriscore),
        name: resolveCachedProductName(p, lang),
      }));
  } catch {
    return [];
  }
}

export function getRecentBarcodesForMealType(mealType, lang = "sv", limit = 6) {
  const all = getRecentBarcodes(lang);
  if (all.length === 0) return { items: [], isMealSpecific: false };
  const specific = mealType
    ? all
        .filter((p) => Number(p.mealTypes?.[mealType]) > 0)
        .sort((a, b) => (b.mealTypes[mealType] || 0) - (a.mealTypes[mealType] || 0))
    : [];
  if (specific.length > 0) {
    return { items: specific.slice(0, limit), isMealSpecific: true };
  }
  return { items: all.slice(0, limit), isMealSpecific: false };
}

export async function lookupBarcode(rawCode, lang = "sv") {
  const ean = String(rawCode || "").replace(/\D/g, "");
  if (!ean || ean.length < 7) {
    throw new Error(
      lang === "fi"
        ? "Virheellinen viivakoodi. Kirjoita tai skannaa koko EAN-koodi."
        : "Ogiltig streckkod. Skriv eller skanna hela EAN-koden."
    );
  }

  // Nordic in-store variable weight / price barcodes (prefix 20, 23, 24, 25 in 13-digit EAN)
  if (ean.length === 13 && /^(20|23|24|25)/.test(ean)) {
    const err = new Error(
      lang === "fi"
        ? `Kaupan oma punnituskoodi (${ean}) – kuvaa etiketti tai tuote niin tekoäly lukee sen.`
        : `Butikens egen viktkod (${ean}) – fota etiketten eller varan så läser AI av den.`
    );
    err.code = "NOT_FOUND";
    err.isStoreWeightCode = true;
    throw err;
  }

  const cache = readCache();
  if (cache[ean]) {
    const resolved = {
      ...cache[ean],
      nutriscore: normalizeNutriscore(cache[ean].nutriscore),
      name: resolveCachedProductName(cache[ean], lang),
    };
    recordRecentBarcode(resolved);
    return resolved;
  }

  const fields = "product_name,product_name_sv,product_name_fi,brands,nutriments,quantity,serving_size,product_quantity,serving_quantity,image_front_small_url,image_front_thumb_url,image_small_url,nutriscore_grade";
  const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(ean)}.json?fields=${fields}`;
  const res = await fetch(url);
  if (res.status === 404) {
    const err = new Error(
      lang === "fi"
        ? `Viivakoodia (${ean}) ei löytynyt Open Food Factsista – kuvaa purkki tai ravintoarvomerkintä niin tekoäly lukee sen.`
        : `Streckkoden (${ean}) hittades inte i Open Food Facts – fota burken eller näringsetiketten så läser AI av den.`
    );
    err.code = "NOT_FOUND";
    throw err;
  }
  if (!res.ok) {
    throw new Error(
      lang === "fi"
        ? `Viivakoodin haku epäonnistui (HTTP ${res.status}). Yritä uudelleen.`
        : `Kunde inte slå upp streckkoden (HTTP ${res.status}). Försök igen eller fota etiketten.`
    );
  }

  const data = await res.json();
  if (data.status !== 1 || !data.product) {
    const err = new Error(
      lang === "fi"
        ? `Viivakoodia (${ean}) ei löytynyt Open Food Factsista – kuvaa purkki tai ravintoarvomerkintä niin tekoäly lukee sen.`
        : `Streckkoden (${ean}) hittades inte i Open Food Facts – fota burken eller näringsetiketten så läser AI av den.`
    );
    err.code = "NOT_FOUND";
    throw err;
  }

  const p = data.product;
  const firstBrand = (p.brands || "").split(",")[0].trim();
  const fallback = p.product_name || `Produkt ${ean}`;
  const nameSv = formatProductName(p.product_name_sv || p.product_name_fi || fallback, firstBrand);
  const nameFi = formatProductName(p.product_name_fi || p.product_name_sv || fallback, firstBrand);

  const n = p.nutriments || {};
  let kcal = Number(n["energy-kcal_100g"]);
  if (Number.isNaN(kcal) || kcal <= 0) {
    const kj = Number(n["energy-kj_100g"] ?? n["energy_100g"]);
    kcal = !Number.isNaN(kj) && kj > 0 ? Math.round(kj / 4.184) : 0;
  }

  const packageGrams =
    parseWeightGrams(p.quantity) ||
    (Number(p.product_quantity) > 0 ? Math.round(Number(p.product_quantity)) : null);
  const packageCount = parsePieceCount(p.quantity);
  const servingLabel = String(p.serving_size || "").trim();
  const servingGrams =
    parseWeightGrams(p.serving_size) ||
    (Number(p.serving_quantity) > 0 ? Math.round(Number(p.serving_quantity)) : null);
  const pieceGrams =
    servingGrams ||
    (packageGrams && packageCount ? Math.round(packageGrams / packageCount) : null);

  const product = {
    ean,
    name: lang === "fi" ? nameFi : nameSv,
    nameSv,
    nameFi,
    imageUrl: p.image_front_small_url || p.image_front_thumb_url || p.image_small_url || "",
    nutriscore: normalizeNutriscore(p.nutriscore_grade),
    packageGrams,
    packageCount,
    pieceGrams,
    servingLabel,
    servingGrams,
    quantityLabel: String(p.quantity || "").trim(),
    defaultGrams: packageGrams || pieceGrams || 100,
    per100g: {
      kcal: Math.round(kcal),
      protein: r1(n.proteins_100g),
      carbs: r1(n.carbohydrates_100g),
      fat: r1(n.fat_100g),
      fiber: r1(n.fiber_100g),
    },
  };

  cache[ean] = product;
  writeCache(cache);
  recordRecentBarcode(product);
  return product;
}

export function cacheCustomBarcodeProduct(ean, product) {
  if (!product) return;
  const cleanEan = String(ean || "").replace(/\D/g, "");
  const normalized = {
    ...product,
    ean: cleanEan.length >= 7 ? cleanEan : (product.ean || `ai_${Date.now()}`),
    nutriscore: normalizeNutriscore(product.nutriscore),
  };
  if (cleanEan.length >= 7) {
    const cache = readCache();
    cache[cleanEan] = normalized;
    writeCache(cache);
  }
  recordRecentBarcode(normalized);
}

export function getBarcodeVideoEl(elementId = "barcodeReader") {
  return document.querySelector(`#${elementId} video`);
}

export async function startLiveScanner(elementId, onDetected, onStatus) {
  await stopLiveScanner();
  const Quagga = await loadQuaggaLib();
  const target = document.getElementById(elementId);
  if (!target) {
    throw new Error("Skanner-element saknas.");
  }

  currentContainerId = elementId;
  target.innerHTML = "";

  const hits = {};
  let handled = false;

  await new Promise((resolve, reject) => {
    Quagga.init(
      {
        inputStream: {
          name: "Live",
          type: "LiveStream",
          target,
          constraints: {
            facingMode: "environment",
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        },
        locator: {
          patchSize: "medium",
          halfSample: true,
        },
        numOfWorkers: 0,
        frequency: 8,
        decoder: {
          readers: ["ean_reader", "ean_8_reader", "upc_reader", "upc_e_reader"],
        },
        locate: true,
      },
      (err) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      }
    );
  }).catch((err) => {
    currentContainerId = null;
    throw new Error(
      err?.name === "NotAllowedError" || err?.message?.includes("Permission")
        ? "Kameraåtkomst nekad. Tillåt kamera eller skriv/fota EAN-koden."
        : "Kunde inte starta skannerkameran – skriv EAN-koden nedan."
    );
  });

  detectedHandler = (result) => {
    if (handled) return;
    const code = result?.codeResult?.code;
    if (!code || code.length < 8) return;
    hits[code] = (hits[code] || 0) + 1;
    if (hits[code] >= 2) {
      handled = true;
      Promise.resolve(onDetected(code)).catch(() => {});
    }
  };

  Quagga.onDetected(detectedHandler);
  Quagga.start();
  isRunning = true;

  // Ensure playsinline + muted on iOS Safari and fade in cleanly once frames arrive
  const vid = getBarcodeVideoEl(elementId);
  if (vid) {
    vid.muted = true;
    vid.playsInline = true;
    vid.setAttribute("playsinline", "");
    const markReady = () => {
      requestAnimationFrame(() => requestAnimationFrame(() => vid.classList.add("is-ready")));
    };
    if (vid.readyState >= 2) markReady();
    else {
      vid.addEventListener("loadeddata", markReady, { once: true });
      vid.addEventListener("playing", markReady, { once: true });
      setTimeout(markReady, 450);
    }
  }

  if (onStatus) onStatus("Håll streckkoden över den röda laserlinjen...");
}

export async function stopLiveScanner() {
  if (window.Quagga && detectedHandler) {
    try {
      window.Quagga.offDetected(detectedHandler);
    } catch {
      // ignore
    }
    detectedHandler = null;
  }

  if (window.Quagga && isRunning) {
    isRunning = false;
    try {
      await window.Quagga.stop();
    } catch {
      // ignore
    }
  }

  if (currentContainerId) {
    const vid = getBarcodeVideoEl(currentContainerId);
    if (vid?.srcObject) {
      try {
        vid.srcObject.getTracks().forEach((t) => t.stop());
      } catch {
        // ignore
      }
      vid.srcObject = null;
    }
    const el = document.getElementById(currentContainerId);
    if (el) el.innerHTML = "";
    currentContainerId = null;
  }
}

let videoLoopActive = false;
let videoLoopTimer = null;
let videoLoopCanvas = null;

export function stopVideoBarcodeLoop() {
  videoLoopActive = false;
  if (videoLoopTimer) {
    clearTimeout(videoLoopTimer);
    videoLoopTimer = null;
  }
}

export async function startVideoBarcodeLoop(videoEl, onDetected, onStatus, options = {}) {
  stopVideoBarcodeLoop();
  if (!videoEl) return;

  const passive = Boolean(options.passive);
  const ignoreStoreWeight = Boolean(options.ignoreStoreWeight ?? passive);
  const cooldownMs = Number(options.cooldownMs) || 6000;

  videoLoopActive = true;
  const hits = new Map();
  const recentEmitted = new Map();

  const { detector, engine } = await getFastBarcodeDetector();
  if (!videoLoopActive) return;

  let Quagga = null;
  if (!detector) {
    try {
      Quagga = await loadQuaggaLib();
    } catch (err) {
      if (!videoLoopActive) return;
      if (!passive) onStatus?.(err?.message || "Kunde inte starta streckkodsläsaren.");
      return;
    }
  }

  if (!videoLoopActive) return;
  if (!passive) onStatus?.("Håll streckkoden över den röda laserlinjen...");

  const registerHit = (raw, minConfirm = 1) => {
    const code = String(raw || "").replace(/\D/g, "");
    if (!isValidGtin(code)) return false;
    if (ignoreStoreWeight && code.length === 13 && /^(20|23|24|25)/.test(code)) {
      return false;
    }
    const now = Date.now();
    if (passive) {
      const lastSent = recentEmitted.get(code) || 0;
      if (now - lastSent < cooldownMs) return false;
    }
    const needed = code.length === 8 ? Math.max(2, minConfirm) : minConfirm;
    const prev = hits.get(code);
    const nextCount = prev && now - prev.lastAt <= 2500 ? prev.count + 1 : 1;
    hits.set(code, { count: nextCount, lastAt: now });
    if (nextCount >= needed) {
      hits.delete(code);
      if (passive) {
        recentEmitted.set(code, now);
        Promise.resolve(onDetected?.(code)).catch(() => {});
        return false;
      }
      stopVideoBarcodeLoop();
      Promise.resolve(onDetected?.(code)).catch(() => {});
      return true;
    }
    return false;
  };

  const scanOnce = async () => {
    if (!videoLoopActive) return;
    const vw = videoEl.videoWidth || 0;
    const vh = videoEl.videoHeight || 0;
    if (videoEl.readyState >= 2 && vw > 0 && vh > 0) {
      try {
        if (detector) {
          // Center band crop dramatically speeds up ZXing WASM & avoids background noise
          const cropY = Math.round(vh * (passive ? 0.22 : 0.2));
          const cropH = Math.max(160, Math.round(vh * (passive ? 0.56 : 0.6)));
          const targetW = Math.min(passive ? 720 : 960, vw);
          const targetH = Math.max(160, Math.round((cropH / vw) * targetW));
          if (!videoLoopCanvas) videoLoopCanvas = document.createElement("canvas");
          if (videoLoopCanvas.width !== targetW || videoLoopCanvas.height !== targetH) {
            videoLoopCanvas.width = targetW;
            videoLoopCanvas.height = targetH;
          }
          const ctx = videoLoopCanvas.getContext("2d", { willReadFrequently: true });
          ctx.drawImage(videoEl, 0, cropY, vw, cropH, 0, 0, targetW, targetH);
          const source = engine === "wasm"
            ? ctx.getImageData(0, 0, targetW, targetH)
            : videoLoopCanvas;
          const found = await detector.detect(source);
          if (!videoLoopActive) return;
          const confirmNeeded = passive ? 2 : 1;
          for (const item of found || []) {
            if (registerHit(item?.rawValue, confirmNeeded)) return;
          }
        } else if (Quagga) {
          const cropY = Math.round(vh * 0.25);
          const cropH = Math.max(120, Math.round(vh * 0.5));
          const targetW = Math.min(720, vw);
          const targetH = Math.max(120, Math.round((cropH / vw) * targetW));
          if (!videoLoopCanvas) videoLoopCanvas = document.createElement("canvas");
          if (videoLoopCanvas.width !== targetW || videoLoopCanvas.height !== targetH) {
            videoLoopCanvas.width = targetW;
            videoLoopCanvas.height = targetH;
          }
          const ctx = videoLoopCanvas.getContext("2d", { willReadFrequently: false });
          ctx.drawImage(videoEl, 0, cropY, vw, cropH, 0, 0, targetW, targetH);
          const src = videoLoopCanvas.toDataURL("image/jpeg", 0.8);
          const res = await new Promise((resolve) => {
            Quagga.decodeSingle(
              {
                src,
                numOfWorkers: 0,
                locate: true,
                inputStream: { size: targetW },
                decoder: { readers: ["ean_reader", "ean_8_reader", "upc_reader", "upc_e_reader"] },
              },
              (r) => resolve(r)
            );
          });
          if (!videoLoopActive) return;
          if (res?.codeResult?.code && registerHit(res.codeResult.code, 2)) return;
        }
      } catch {
        // ignore transient frame decode error
      }
    }
    if (videoLoopActive) {
      const interval = detector ? (passive ? 380 : 150) : (passive ? 650 : 280);
      videoLoopTimer = setTimeout(scanOnce, interval);
    }
  };

  videoLoopTimer = setTimeout(scanOnce, passive ? 450 : 90);
}
