// Barcode scanning (html5-qrcode) + Open Food Facts v2 API lookup for MacroScale

const BARCODE_CACHE_KEY = "macroscale_barcode_cache_v1";
const HTML5_QRCODE_CDN = "https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js";

let scriptPromise = null;
let activeScanner = null;

function loadScannerLib() {
  if (window.Html5Qrcode) return Promise.resolve(window.Html5Qrcode);
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = HTML5_QRCODE_CDN;
    script.async = true;
    script.onload = () => {
      if (window.Html5Qrcode) {
        resolve(window.Html5Qrcode);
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

function parseDefaultGrams(quantityStr) {
  if (!quantityStr) return 100;
  const m = String(quantityStr).match(/(\d+(?:[.,]\d+)?)\s*(kg|g|ml|l)\b/i);
  if (!m) return 100;
  const val = parseFloat(m[1].replace(",", "."));
  const unit = m[2].toLowerCase();
  if (Number.isNaN(val) || val <= 0) return 100;
  if (unit === "kg" || unit === "l") return Math.round(val * 1000);
  return Math.round(val);
}

function r1(n) {
  return Math.round((Number(n) || 0) * 10) / 10;
}

export async function lookupBarcode(rawCode) {
  const ean = String(rawCode || "").replace(/\D/g, "");
  if (!ean || ean.length < 7) {
    throw new Error("Ogiltig streckkod. Skriv eller skanna hela EAN-koden.");
  }

  const cache = readCache();
  if (cache[ean]) {
    return cache[ean];
  }

  const fields = "product_name,product_name_sv,product_name_fi,brands,nutriments,quantity,serving_size";
  const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(ean)}.json?fields=${fields}`;
  const res = await fetch(url);
  if (res.status === 404) {
    throw new Error(`Streckkoden (${ean}) hittades inte i Open Food Facts – fota näringsetiketten istället så läser AI av den.`);
  }
  if (!res.ok) {
    throw new Error(`Kunde inte slå upp streckkoden (HTTP ${res.status}). Försök igen eller fota etiketten.`);
  }

  const data = await res.json();
  if (data.status !== 1 || !data.product) {
    throw new Error(`Streckkoden (${ean}) hittades inte i Open Food Facts – fota näringsetiketten istället så läser AI av den.`);
  }

  const p = data.product;
  const rawName = p.product_name_sv || p.product_name_fi || p.product_name || `Produkt ${ean}`;
  const firstBrand = (p.brands || "").split(",")[0].trim();
  const fullName =
    firstBrand && !rawName.toLowerCase().includes(firstBrand.toLowerCase())
      ? `${firstBrand} ${rawName}`
      : rawName;

  const n = p.nutriments || {};
  let kcal = Number(n["energy-kcal_100g"]);
  if (Number.isNaN(kcal) || kcal <= 0) {
    const kj = Number(n["energy-kj_100g"] ?? n["energy_100g"]);
    kcal = !Number.isNaN(kj) && kj > 0 ? Math.round(kj / 4.184) : 0;
  }

  const product = {
    ean,
    name: fullName.trim(),
    defaultGrams: parseDefaultGrams(p.quantity || p.serving_size),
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
  return product;
}

export async function startLiveScanner(elementId, onDetected, onStatus) {
  await stopLiveScanner();
  const Html5Qrcode = await loadScannerLib();
  const scanner = new Html5Qrcode(elementId, { verbose: false });
  activeScanner = scanner;

  let handled = false;
  const formats = window.Html5QrcodeSupportedFormats
    ? [
        window.Html5QrcodeSupportedFormats.EAN_13,
        window.Html5QrcodeSupportedFormats.EAN_8,
        window.Html5QrcodeSupportedFormats.UPC_A,
        window.Html5QrcodeSupportedFormats.UPC_E,
        window.Html5QrcodeSupportedFormats.CODE_128,
      ]
    : undefined;

  const config = {
    fps: 10,
    qrbox: { width: 250, height: 130 },
    aspectRatio: 1.333,
    ...(formats ? { formatsToSupport: formats } : {}),
  };

  try {
    await scanner.start(
      { facingMode: "environment" },
      config,
      (decodedText) => {
        if (handled) return;
        handled = true;
        Promise.resolve(onDetected(decodedText)).catch(() => {});
      },
      () => {
        // ignore per-frame decode misses
      }
    );
    if (onStatus) onStatus("Rikta kameran mot streckkoden...");
  } catch (err) {
    activeScanner = null;
    throw new Error(
      err?.message?.includes("Permission") || err?.name === "NotAllowedError"
        ? "Kameraåtkomst nekad. Tillåt kamera i Safari eller skriv EAN-koden nedan."
        : "Kunde inte starta kameran för streckkod. Skriv EAN-koden nedan."
    );
  }
}

export async function stopLiveScanner() {
  if (!activeScanner) return;
  const s = activeScanner;
  activeScanner = null;
  try {
    if (s.isScanning) {
      await s.stop();
    }
    await s.clear();
  } catch {
    // ignore cleanup errors
  }
}
