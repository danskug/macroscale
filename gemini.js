// Copyright (c) 2026 Daniel Granström. All rights reserved.
// Image compression & Gemini Vision API integration for MacroScale

export function compressImage(file, maxDim = 1280, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width >= height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL("image/jpeg", quality);
        const base64 = dataUrl.split(",")[1];
        URL.revokeObjectURL(url);
        resolve({ base64, mimeType: "image/jpeg", dataUrl, width, height });
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Kunde inte läsa bilden."));
    };
    img.src = url;
  });
}

export async function createThumbnail(file, maxDim = 240, quality = 0.65) {
  const { dataUrl } = await compressImage(file, maxDim, quality);
  return dataUrl;
}

export function captureVideoFrame(videoEl, maxDim = 1280, quality = 0.84) {
  const vw = videoEl.videoWidth || 1280;
  const vh = videoEl.videoHeight || 960;
  let w = vw;
  let h = vh;
  if (w > maxDim || h > maxDim) {
    if (w >= h) {
      h = Math.round((h * maxDim) / w);
      w = maxDim;
    } else {
      w = Math.round((w * maxDim) / h);
      h = maxDim;
    }
  }
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(videoEl, 0, 0, w, h);
  const dataUrl = canvas.toDataURL("image/jpeg", quality);
  const base64 = dataUrl.split(",")[1];

  // Lightweight thumbnail from same frame
  const tw = w >= h ? 220 : Math.round((w * 220) / h);
  const th = h > w ? 220 : Math.round((h * 220) / w);
  const tCan = document.createElement("canvas");
  tCan.width = tw;
  tCan.height = th;
  tCan.getContext("2d").drawImage(canvas, 0, 0, tw, th);
  const thumbUrl = tCan.toDataURL("image/jpeg", 0.65);

  return { base64, mimeType: "image/jpeg", dataUrl, thumbUrl, width: w, height: h, capturedAt: Date.now() };
}

function parseExifDateString(str) {
  const m = String(str || "").match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  const ts = dt.getTime();
  return Number.isNaN(ts) ? null : ts;
}

function readAscii(view, offset, len) {
  let out = "";
  for (let i = 0; i < len && offset + i < view.byteLength; i++) {
    const c = view.getUint8(offset + i);
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  return out;
}

export async function extractPhotoTimestamp(file) {
  const fallback = file?.lastModified || Date.now();
  try {
    const buf = await file.slice(0, 131072).arrayBuffer();
    const view = new DataView(buf);
    if (view.byteLength < 12 || view.getUint16(0, false) !== 0xffd8) {
      return fallback;
    }

    let offset = 2;
    while (offset + 4 < view.byteLength) {
      const marker = view.getUint16(offset, false);
      offset += 2;
      if (marker === 0xffe1) {
        const segLen = view.getUint16(offset, false);
        if (readAscii(view, offset + 2, 4) !== "Exif") {
          offset += segLen;
          continue;
        }
        const tiffStart = offset + 8;
        if (tiffStart + 8 > view.byteLength) break;
        const little = view.getUint16(tiffStart, false) === 0x4949;
        const firstIfdOffset = view.getUint32(tiffStart + 4, little);
        const ifd0 = tiffStart + firstIfdOffset;
        if (ifd0 + 2 > view.byteLength) break;

        const entries = view.getUint16(ifd0, little);
        let exifIfdPtr = 0;
        let dateTimeIfd0 = null;

        for (let i = 0; i < entries; i++) {
          const e = ifd0 + 2 + i * 12;
          if (e + 12 > view.byteLength) break;
          const tag = view.getUint16(e, little);
          if (tag === 0x8769) {
            exifIfdPtr = view.getUint32(e + 8, little);
          } else if (tag === 0x0132) {
            const valOff = tiffStart + view.getUint32(e + 8, little);
            dateTimeIfd0 = parseExifDateString(readAscii(view, valOff, 19));
          }
        }

        if (exifIfdPtr > 0) {
          const exifIfd = tiffStart + exifIfdPtr;
          if (exifIfd + 2 <= view.byteLength) {
            const exEntries = view.getUint16(exifIfd, little);
            for (let i = 0; i < exEntries; i++) {
              const e = exifIfd + 2 + i * 12;
              if (e + 12 > view.byteLength) break;
              const tag = view.getUint16(e, little);
              if (tag === 0x9003 || tag === 0x9004) {
                const valOff = tiffStart + view.getUint32(e + 8, little);
                const parsed = parseExifDateString(readAscii(view, valOff, 19));
                if (parsed) return parsed;
              }
            }
          }
        }
        if (dateTimeIfd0) return dateTimeIfd0;
        break;
      } else if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) {
        break;
      } else {
        offset += view.getUint16(offset, false);
      }
    }
  } catch {
    // ignore malformed EXIF
  }
  return fallback;
}

const GEMINI_RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
const GEMINI_MAX_RETRIES = 8;

function makeAbortError() {
  try {
    return new DOMException("Aborted", "AbortError");
  } catch {
    const err = new Error("Aborted");
    err.name = "AbortError";
    return err;
  }
}

function sleepMs(ms, signal = null) {
  if (signal?.aborted) return Promise.reject(makeAbortError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// fetch with automatic retries (busy model / transient errors). Emits "gemini-retry" events for UI.
async function fetchGemini(url, init = {}) {
  const signal = init?.signal || null;
  let attempt = 0;
  for (;;) {
    if (signal?.aborted) throw makeAbortError();
    let res = null;
    let netErr = null;
    try {
      res = await fetch(url, init);
    } catch (err) {
      if (err?.name === "AbortError" || signal?.aborted) throw err;
      netErr = err;
    }
    const retryable = netErr ? true : GEMINI_RETRY_STATUSES.has(res.status);
    if (!retryable || attempt >= GEMINI_MAX_RETRIES) {
      if (netErr) throw netErr;
      return res;
    }
    attempt += 1;
    const delaySec = Math.min(3 + attempt * 2, 12);
    if (typeof window !== "undefined" && typeof CustomEvent === "function") {
      window.dispatchEvent(
        new CustomEvent("gemini-retry", { detail: { attempt, max: GEMINI_MAX_RETRIES, delaySec } })
      );
    }
    await sleepMs(delaySec * 1000, signal);
  }
}

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    mealTitle: { type: "STRING" },
    scaleSummary: { type: "STRING" },
    confidence: { type: "STRING", enum: ["hög", "medel", "låg"] },
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          name: { type: "STRING" },
          grams: { type: "NUMBER" },
          kcal: { type: "NUMBER" },
          protein: { type: "NUMBER" },
          carbs: { type: "NUMBER" },
          fat: { type: "NUMBER" },
          fiber: { type: "NUMBER" },
          basis: { type: "STRING", enum: ["våg", "etikett", "streckkod", "uppskattning"] },
          nutriscore: { type: "STRING" },
          picadeliId: { type: "STRING" },
        },
        required: ["name", "grams", "kcal", "protein", "carbs", "fat", "fiber", "basis"],
      },
    },
  },
  required: ["mealTitle", "scaleSummary", "confidence", "items"],
};

function formatExifTime(ts) {
  if (!ts) return "";
  try {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return "";
    return d.toTimeString().slice(0, 8);
  } catch {
    return "";
  }
}

function formatAiProfileNote(aiProfile) {
  const clean = typeof aiProfile === "string" ? aiProfile.trim() : "";
  if (!clean) return "";
  return `ANVÄNDARENS PERSONLIGA MATVANOR / AI-MINNE (prioritera dessa vid tvetydiga bilder, t.ex. sås/dressing, mejeri, kaffe):\n${clean}`;
}

function buildPrompt({ mealType, userNote, imageCount, previousItems, correctionNote, scannedProducts, buckets, stagedRecipeNames = [], picadeliCatalog = [], tableware = [], aiProfile = "", lang = "sv" }) {
  const aiProfileNote = formatAiProfileNote(aiProfile);
  const outLangLine = lang === "fi"
    ? "- SVARSSPRÅK / VASTAUSKIELI: Skriv ALL text för användaren ('mealTitle', 'scaleSummary', och varje 'items[].name') på naturlig finska! Behåll dock exakt JSON-schemats enum-värden ('basis': 'våg'/'etikett'/'streckkod'/'uppskattning' och 'confidence': 'hög'/'medel'/'låg')."
    : "- Svara alltid på svenska med korta, tydliga ingrediensnamn och avrunda makron rimligt (kcal som heltal, övriga med max 1 decimal).";

  if (Array.isArray(buckets) && buckets.length > 0) {
    const isSingleSession = buckets.length === 1;
    const lines = [
      "Du är en mycket noggrann dietist och livsmedelsexpert med specialkunskap om finska och svenska livsmedel (bl.a. Valio, PROfeel, Arla, Kotimaista, Pirkka, Rainbow, Fazer, Vaasan, Lidl High Protein, Atria, HK samt Fineli näringsdatabas).",
      isSingleSession
        ? `Analysera användarens skanningssession för denna måltid (${mealType}).`
        : `Analysera användarens måltid (${mealType}) som är uppdelad i ${buckets.length} st separata skålar / tallrikar.`,
      "",
      "GRUNDREGLER FÖR SKANNING:",
      isSingleSession
        ? "- Alla bilder i sessionen hör till samma skanningssession i kronologisk ordning. Läs vågsiffrorna noggrant utan att blanda ihop dem eller dubbelräkna samma vara."
        : "- Varje del nedan är en egen tallrik/skål. Blanda aldrig ihop vågsiffror mellan olika tallrikar, och kombinera allt i 'items'.",
      "- STRIKT TITELREGEL ('mealTitle'): Skriv en kort, aptitlig rubrik på 2–5 ord (t.ex. 'Laxsallad med grynost'), utan måltidstyp (Frukost/Lunch/Middag) och utan varumärken. Nämn ENDAST råvaror som faktiskt finns i 'items' — hitta ALDRIG på ingredienser som inte ingår i 'items'!",
      "- I 'scaleSummary': sammanfatta kort vad vågen visade per steg.",
      "- BUTIKSVÅG & SALLADSBAR (t.ex. Prisma Bizerba / Picadeli):",
      "  * Läs kilogram med decimal som gram (t.ex. '0,032 kg' = 32 g, '0,300 kg' = 300 g, '0,576 kg' = 576 g, '0,594 kg' = 594 g).",
      "  * Läs tryckt/visad 'PT Taara' (t.ex. '0,036 kg' = 36 g) och 'NET' / 'Nettopaino' (t.ex. '0,594 kg' = 594 g). Om tom skål vägts separat i bild 1 (t.ex. 32 g) eller PT Taara visas, dra av skålens vikt EN gång så summan av 'items[].grams' exakt motsvarar slutlig Nettopaino.",
      "  * När flera vågbilder visar stigande totalvikt (Steg 1 grönsaksbas -> Steg 2 protein/ost -> Steg 3 dressing), räkna viktökningen mellan stegen (Steg N minus Steg N-1) och sätt basis = 'våg' på de vägda lagren!",
      "  * När närbilder utan vågdisplay förekommer (ofta sekunder före/efter en vågbild), använd dem enbart för att identifiera ingredienser som sedan täcks av senare lager — DUBBELRÄKNA ALDRIG dem.",
      "  * KRITISKT OM PICADELI VS VANLIG TALLRIK: Tolka ALDRIG en vanlig lunchbuffé eller porslinstallrik som Picadeli bara för att det finns isbergssallad, riven morot, grynost, tomat eller gurka! Tolka som Picadeli ENDAST om det finns med en bild som visar streckkodsetiketten från själva salladsvägningen (eller om en skannad butiksvågsstreckkod/Picadeli-anteckning finns med). Saknas streckkodsbild från salladsvägningen ska ALLA rätter identifieras utifrån vad som faktiskt ligger på tallriken.",
      "  * Skilj noga på grynost/keso/raejuusto (små mjuka vita gryn) och fetaost (fyrkantiga kuber).",
      "- Om en bild visar näringsdeklaration/förpackning: använd exakt värdena per 100 g och sätt basis = 'etikett'.",
      "- Dela alltid upp sammansatta drycker/rätter i separata rader i 'items' (t.ex. 'Kaffe' och 'Mjölk' var för sig, aldrig sammanslaget som 'Kaffe med mjölk').",
      "- Avrunda makron rimligt (kcal som heltal, övriga med max 1 decimal).",
      outLangLine,
    ];

    if (aiProfileNote) {
      lines.push("", aiProfileNote);
    }

    if (Array.isArray(stagedRecipeNames) && stagedRecipeNames.length > 0) {
      lines.push(
        "",
        `REDAN INLAGDA RECEPTPORTIONER I SAMMA MÅLTID: ${stagedRecipeNames.join(", ")}.`,
        "DUBBELRÄKNA INTE dessa recept i 'items'-listan (de läggs till automatiskt efter analysen), men ta gärna med dem när du föreslår 'mealTitle' (t.ex. 'Makaronilåda med mjölk')."
      );
    }

    buckets.forEach((b, bIdx) => {
      const lbl = b.label || `Omgång ${bIdx + 1}`;
      lines.push(
        "",
        `=== ${lbl.toUpperCase()} (Tallrik/skål TARAD före: ${b.plateTared ? "JA" : "NEJ — EJ TARAD!"}) ===`
      );
      if (b.plateTared) {
        lines.push(
          `- Tallriken/skålen var nollställd (tarad) innan första saken lades på (${b.images?.length || 0} bild(er)).`,
          "- Om flera bilder finns i denna omgång: hantera tare mellan stegen eller ackumulerad diff (Bild N minus Bild N-1) så ingenting dubbelräknas."
        );
      } else {
        lines.push(
          "- VIKTIGT — EJ TARAD TALLRIK/SKÅL: Tallriken eller skålen nollställdes INTE före vägning. Vågdisplayen på första bilden innehåller därför tallrikens egen vikt (ofta 250–600 g för porslin/keramik).",
          "- Räkna ALDRIG in tallrikens/skålens egen vikt som mat! Om endast 1 bild finns och displayen bara visar totalvikt inkl. tallrik: uppskatta matens vikt visuellt (basis = 'uppskattning'). Om flera bilder lägger till ingredienser på samma ej tarade tallrik: räkna viktökningen (Bild N minus Bild N-1) för nytillagda ingredienser (basis = 'våg'), och uppskatta bottenlagret visuellt."
        );
      }

      if (b.scannedProducts && b.scannedProducts.length > 0) {
        lines.push("Skannade streckkodsprodukter som ingår i måltiden (basis = 'streckkod'):");
        for (const sp of b.scannedProducts) {
          const mode = sp.amountMode || (sp.userGrams ? "g" : "ai-context");
          const val = Number(sp.amountValue ?? sp.userGrams) || 0;
          let gInfo = "Mängd EJ angiven — dessa produkter INGÅR i måltiden, läs av vikt från vågen eller uppskatta mängden ur bilderna + identifiera även alla övriga råvaror/ingredienser som syns!";
          if (mode === "pkt") {
            const count = val > 0 ? val : 1;
            const pkgG = sp.packageGrams || (sp.defaultGrams && sp.defaultGrams !== 100 ? sp.defaultGrams : null);
            gInfo = pkgG
              ? `${count} helt paket (= ${Math.round(count * pkgG)} g exakt)`
              : `${count} helt paket (använd förpackningens vikt om den syns på bild eller rimlig svensk/finsk förpackningsvikt)`;
          } else if (mode === "port") {
            const count = val > 0 ? val : 1;
            const portG = sp.servingGrams || sp.pieceGrams;
            gInfo = portG
              ? `${count} portion(er) (1 port = ${portG} g → ${Math.round(count * portG)} g)`
              : `${count} portion(er)${sp.servingLabel ? ` (${sp.servingLabel})` : ""} — använd förpackningens portionsstorlek eller bedöm ur bilderna`;
          } else if (mode === "st") {
            const count = val > 0 ? val : 1;
            gInfo = sp.pieceGrams
              ? `${count} st (= ${Math.round(count * sp.pieceGrams)} g exakt)`
              : `${count} st (använd rimlig svensk/finsk styckvikt, t.ex. ~60 g/ägg, ~10 g/buljongtärning)`;
          } else if (val > 0) {
            gInfo = `Användarens vikt: ${val} g`;
          }
          lines.push(
            `  * ${sp.name} (${gInfo}) | Per 100 g: ${sp.per100g.kcal} kcal, P ${sp.per100g.protein} g, K ${sp.per100g.carbs} g, F ${sp.per100g.fat} g, Fiber ${sp.per100g.fiber} g`
          );
        }
      }

      if (b.weighedItems && b.weighedItems.length > 0) {
        lines.push("Vägda / manuella ingredienser i denna omgång:");
        for (const wi of b.weighedItems) {
          const unit = wi.unit || "g";
          const amt = Number(wi.amount ?? wi.grams) || 0;
          let desc = "mängd ej angiven i siffror — läs från bild/uppskatta";
          if (unit === "pkt") {
            desc = `${amt > 0 ? amt : 1} helt paket (basis = 'etikett')`;
          } else if (unit === "st") {
            desc = `${amt > 0 ? amt : 1} st (använd standardvikt per styck, t.ex. ägg ~60 g, buljongtärning ~10 g, basis = 'våg')`;
          } else if (amt > 0) {
            desc = `${amt} g (exakt vågvikt, basis = 'våg')`;
          }
          lines.push(`  * ${wi.name}: ${desc}`);
        }
      }
    });

    if (previousItems && previousItems.length > 0 && correctionNote && correctionNote.trim()) {
      lines.push(
        "",
        "KORRIGERING AV TIDIGARE ANALYS:",
        `Tidigare lista var: ${JSON.stringify(previousItems)}`,
        `Användarens rättelse: "${correctionNote.trim()}"`,
        "Uppdatera och räkna om listan utifrån omgångarna och denna rättelse."
      );
    } else if (correctionNote && correctionNote.trim()) {
      lines.push(
        "",
        "ANVÄNDARENS INSTRUKTION / KONTEXT TILL ANALYSEN:",
        `"${correctionNote.trim()}"`
      );
    }

    if (Array.isArray(tableware) && tableware.length > 0) {
      lines.push(
        "",
        "ANVÄNDARENS SPARADE TALLRIKAR, SKÅLAR & GLAS (EXAKTA TARAVIKTER):",
        "Nedan (och i bifogade referensbilder före måltidsbilderna) finns användarens egna kärl med deras uppmätta tomma vikt (taravikt). Om vågen i en måltidsbild INTE är tarerad (plateTared = NEJ) och du känner igen något av dessa kärl: dra exakt bort kärlets taravikt från vågens bruttovikt för att få matens nettovikt (basis = 'våg'), och ange vilket kärl som kändes igen i 'scaleSummary'. Använd också kärlens storlek som visuell referens vid volymuppskattning."
      );
      tableware.slice(0, 8).forEach((tw, i) => {
        const notePart = tw.note ? ` (${tw.note})` : "";
        lines.push(`  * Kärl #${i + 1}: ${tw.name}${notePart} — tom taravikt exakt ${Math.round(tw.tareGrams || 0)} g`);
      });
    }

    if (Array.isArray(picadeliCatalog) && picadeliCatalog.length > 0) {
      lines.push(
        "",
        "VALFRI PICADELI-KATALOG (Finland, värden per 100 g — id|namn|kcal|P|K|F|NS):",
        "STRIKT REGEL — KRÄVER STRECKKODSBILD FRÅN SALLADSVÄGNINGEN: Använd denna katalog ENDAST om det finns med en bild som tydligt visar den tryckta streckkods-/prisetiketten från själva salladsvägningen (eller om användarens kommentar/skannade vara uttryckligen anger Picadeli). För vanliga tallrikar, lunchrestauranger, bufféer på porslinstallrik, hemlagat eller måltider UTAN bild på streckkod från salladsvägningen: IGNORERA katalogen helt, lämna 'picadeliId' tomt och gissa ALDRIG rätter från katalogen!",
        "När det VERKLIGEN finns en bild med streckkod från salladsvägningen (Picadeli): matcha varje salladsbaringrediens mot exakt rätt id från listan nedan, sätt 'picadeliId' till id:t, sätt 'nutriscore' till katalogens NS, och räkna makron exakt från katalogens värden per 100 g:"
      );
      for (const p of picadeliCatalog) {
        const aliasPart = p.alias ? ` (${p.alias})` : "";
        lines.push(`${p.id}|${p.name}${aliasPart}|${p.kcal}|${p.protein}|${p.carbs}|${p.fat}|${p.nutriscore || ""}`);
      }
    }

    return lines.join("\n");
  }

  if (previousItems && previousItems.length > 0 && correctionNote && correctionNote.trim()) {
    const recalcLines = [
      "Du är en mycket noggrann dietist och livsmedelsexpert med specialkunskap om finska och svenska livsmedel.",
      `Användaren vill uppdatera en befintlig måltid (${mealType}) utifrån en rättelse/kommentar.`,
      `Tidigare ingredienslista: ${JSON.stringify(previousItems)}`,
      `Användarens rättelse: "${correctionNote.trim()}"`,
      "",
      "- Returnera hela den uppdaterade ingredienslistan i 'items' med kcal och makron.",
      "- Skriv ENBART matens korta namn i 'mealTitle' (upprepa INTE måltidstypen).",
      outLangLine,
    ];
    if (aiProfileNote) recalcLines.push("", aiProfileNote);
    return recalcLines.join("\n");
  }

  const lines = [
    "Du är en mycket noggrann dietist och livsmedelsexpert med specialkunskap om finska och svenska livsmedel (bl.a. Valio, PROfeel, Arla, Kotimaista, Pirkka, Rainbow, Fazer, Vaasan, Lidl High Protein, Atria, HK samt Fineli näringsdatabas).",
    `Analysera ${imageCount} st bild(er) från användarens måltid (${mealType}).`,
    "",
    "REGLER FÖR KÖKSVÅG & FLERA BILDER:",
    "1. Läs eventuella digitala vågdisplayer i bildordning (Bild 1 → Bild 2 → ...). Var uppmärksam på gram (g) eller ml:",
    "   - Om vågen nollställts (tare) mellan stegen är varje displayvikt direkt vikten av det nya livsmedlet.",
    "   - Om vikten ökar ackumulerat (t.ex. Bild 1 = 220 g kyckling/ris, Bild 2 = 340 g med ny sås/ingrediens), räkna differensen (+120 g) som vikt för det nytillagda livsmedlet och DUBBELRÄKNA ALDRIG samma mat från tidigare bild.",
    "   - Om flera bilder bara visar samma tallrik från olika vinklar eller närbild + översikt, räkna varje livsmedel ENDAST EN GÅNG.",
    "2. Om en bild visar en näringsdeklaration/förpackning (t.ex. 'Ravintosisältö / Näringsvärde per 100 g'): använd exakt de värdena multiplicerat med vägd/uppskattad mängd, och sätt basis = 'etikett'.",
    "3. Sätt basis = 'våg' när vikten lästs av från vågdisplay eller angivits tydligt i användarens text, annars 'uppskattning'.",
    "4. Var realistisk kring tillagningsfett/såser om de syns tydligt (t.ex. stekyta, olja, smör, dressing), men hitta inte på stora mängder fett som inte syns eller nämns.",
    "5. Svara alltid på svenska med korta, tydliga ingrediensnamn och avrunda makron rimligt (kcal som heltal, övriga med max 1 decimal).",
    "6. Dela alltid upp sammansatta drycker/rätter i separata rader i 'items' (t.ex. 'Kaffe' och 'Mjölk' var för sig, aldrig sammanslaget som 'Kaffe med mjölk').",
  ];

  if (scannedProducts && scannedProducts.length > 0) {
    lines.push(
      "",
      "SKANNADE STRECKKODSPRODUKTER SOM INGÅR I MÅLTIDEN:",
      "Matcha följande skannade produkter mot det som syns/vägs på vågen i bilderna, använd exakt deras näringsvärden per 100 g multiplicerat med den avlästa vikten på vågen (eller användarens angivna gram), och sätt basis = 'streckkod' för dessa rader:"
    );
    for (const sp of scannedProducts) {
      const gInfo = sp.userGrams ? `Användarens vikt: ${sp.userGrams} g` : "Vikt: läs av från vågbild/bilderna";
      lines.push(
        `- ${sp.name} (${gInfo}) | Per 100 g: ${sp.per100g.kcal} kcal, P ${sp.per100g.protein} g, K ${sp.per100g.carbs} g, F ${sp.per100g.fat} g, Fiber ${sp.per100g.fiber} g`
      );
    }
  }

  if (aiProfileNote) {
    lines.push("", aiProfileNote);
  }

  if (userNote && userNote.trim()) {
    lines.push("", `ANVÄNDARENS KOMMENTAR: "${userNote.trim()}"`);
  }

  if (previousItems && previousItems.length > 0 && correctionNote && correctionNote.trim()) {
    lines.push(
      "",
      "KORRIGERING AV TIDIGARE ANALYS:",
      `Tidigare lista var: ${JSON.stringify(previousItems)}`,
      `Användarens rättelse: "${correctionNote.trim()}"`,
      "Uppdatera och räkna om listan utifrån bilderna och denna rättelse."
    );
  }

  return lines.join("\n");
}

function parseGeminiError(status, bodyText) {
  let msg = `API-fel (${status})`;
  try {
    const j = JSON.parse(bodyText);
    const apiMsg = j?.error?.message || "";
    if (status === 400 && apiMsg.toLowerCase().includes("api key")) {
      return "Ogiltig Gemini API-nyckel. Kontrollera nyckeln i Inställningar.";
    }
    if (status === 403) {
      return "Åtkomst nekad (403). Kontrollera att Gemini API-nyckeln är aktiv.";
    }
    if (status === 429) {
      return "Tillfällig kvot-/hastighetsgräns (429). Vänta en liten stund och försök igen.";
    }
    if (status === 404) {
      return `Vald modell hittades inte (404). Testa att byta modell i Inställningar. (${apiMsg})`;
    }
    if (apiMsg) msg = `${msg}: ${apiMsg}`;
  } catch {
    // ignore parse failure
  }
  return msg;
}

function normFoodTokens(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function findKnownSource(itemName, sources) {
  if (!Array.isArray(sources) || sources.length === 0) return null;
  const target = normFoodTokens(itemName);
  if (!target) return null;
  for (const s of sources) {
    if (normFoodTokens(s.name) === target) return s;
  }
  for (const s of sources) {
    const sn = normFoodTokens(s.name);
    if (sn.length >= 4 && (target.includes(sn) || sn.includes(target))) return s;
  }
  const tWords = target.split(" ").filter((w) => w.length >= 3);
  if (tWords.length === 0) return null;
  let best = null;
  let bestScore = 0;
  for (const s of sources) {
    const sWords = new Set(normFoodTokens(s.name).split(" ").filter((w) => w.length >= 3));
    if (sWords.size === 0) continue;
    const matches = tWords.filter((w) => sWords.has(w)).length;
    const ratio = matches / Math.max(tWords.length, sWords.size);
    if (ratio >= 0.6 && ratio > bestScore) {
      best = s;
      bestScore = ratio;
    }
  }
  return best;
}

export async function analyzeMealImages({
  apiKey,
  model,
  images = [],
  buckets = null,
  stagedRecipeNames = [],
  picadeliCatalog = [],
  tableware = [],
  aiProfile = "",
  lang = "sv",
  mealType = "Måltid",
  userNote = "",
  previousItems = null,
  correctionNote = "",
  scannedProducts = [],
  signal = null,
}) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("Ingen Gemini API-nyckel inlagd. Öppna Inställningar för att lägga in din nyckel.");
  }

  const activeBuckets = Array.isArray(buckets)
    ? buckets.filter(
        (b) =>
          (b.images && b.images.length > 0) ||
          (b.scannedProducts && b.scannedProducts.length > 0) ||
          (b.weighedItems && b.weighedItems.length > 0)
      )
    : null;
  const hasRecalc =
    Array.isArray(previousItems) &&
    previousItems.length > 0 &&
    Boolean(correctionNote && correctionNote.trim());

  if (activeBuckets && !hasRecalc) {
    if (activeBuckets.length === 0) {
      throw new Error("Lägg till minst en bild, skannad vara eller vägd ingrediens innan du analyserar.");
    }
  } else if (!activeBuckets && !hasRecalc && (!images || images.length === 0)) {
    throw new Error("Lägg till minst en bild innan du kör AI-analys.");
  }

  const prompt = buildPrompt({
    mealType,
    userNote,
    imageCount: images.length,
    previousItems,
    correctionNote,
    scannedProducts,
    buckets: activeBuckets && activeBuckets.length > 0 ? activeBuckets : null,
    stagedRecipeNames,
    picadeliCatalog,
    tableware,
    aiProfile,
    lang,
  });

  const parts = [{ text: prompt }];
  if (Array.isArray(tableware) && tableware.length > 0 && activeBuckets && activeBuckets.some((b) => !b.plateTared)) {
    tableware.slice(0, 8).forEach((tw, i) => {
      if (!tw?.imageDataUrl || !tw.imageDataUrl.includes(",")) return;
      const [meta, b64] = tw.imageDataUrl.split(",");
      if (!b64) return;
      const mimeMatch = meta.match(/data:([^;]+);base64/);
      parts.push({
        text: `Referensbild kärl #${i + 1}: ${tw.name}${tw.note ? ` (${tw.note})` : ""} — tom taravikt exakt ${Math.round(tw.tareGrams || 0)} g.`,
      });
      parts.push({
        inline_data: {
          mime_type: mimeMatch?.[1] || "image/jpeg",
          data: b64,
        },
      });
    });
  }
  if (activeBuckets && activeBuckets.length > 0) {
    activeBuckets.forEach((b, bIdx) => {
      const lbl = b.label || `Omgång ${bIdx + 1}`;
      (b.images || []).forEach((img, idx) => {
        const tStr = formatExifTime(img.capturedAt);
        const timePart = tStr ? `kl ${tStr}, ` : "";
        parts.push({ text: `${lbl}, Bild ${idx + 1} av ${b.images.length} (${timePart}tarad: ${b.plateTared ? "JA" : "NEJ"}):` });
        parts.push({
          inline_data: {
            mime_type: img.mimeType || "image/jpeg",
            data: img.base64,
          },
        });
      });
    });
  } else {
    images.forEach((img, idx) => {
      const tStr = formatExifTime(img.capturedAt);
      parts.push({ text: `Bild ${idx + 1} av ${images.length}${tStr ? ` (kl ${tStr})` : ""}:` });
      parts.push({
        inline_data: {
          mime_type: img.mimeType || "image/jpeg",
          data: img.base64,
        },
      });
    });
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;

  const res = await fetchGemini(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    ...(signal ? { signal } : {}),
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: "application/json",
        responseSchema: RESPONSE_SCHEMA,
      },
    }),
  });

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(parseGeminiError(res.status, rawText));
  }

  const data = JSON.parse(rawText);
  const partsOut = data?.candidates?.[0]?.content?.parts || [];
  const answerPart = partsOut.find((p) => p?.text && !p.thought) || [...partsOut].reverse().find((p) => p?.text);
  const candidateText = answerPart?.text;
  if (!candidateText) {
    throw new Error("Inget användbart svar från Gemini. Försök med en tydligare bild eller kommentar.");
  }

  const picadeliById = new Map(
    (Array.isArray(picadeliCatalog) ? picadeliCatalog : []).map((p) => [String(p.id), p])
  );
  const knownSources = [
    ...(Array.isArray(previousItems) ? previousItems : []),
    ...(Array.isArray(scannedProducts) ? scannedProducts : []),
    ...(Array.isArray(activeBuckets) ? activeBuckets.flatMap((b) => b.scannedProducts || []) : []),
  ].filter((s) => s && (s.imageUrl || s.picadeliId || s.nutriscore));
  const r1 = (n) => Math.max(0, Math.round((Number(n) || 0) * 10) / 10);

  const parsed = JSON.parse(candidateText);
  const cleanItems = (parsed.items || []).map((it) => {
    const grams = Math.max(0, Number(it.grams) || 0);
    const pMatch = it.picadeliId ? picadeliById.get(String(it.picadeliId).trim()) : null;
    if (pMatch && grams > 0) {
      const ratio = grams / 100;
      const fallbackSrc = !pMatch.imageUrl ? findKnownSource(it.name || pMatch.name, knownSources) : null;
      return {
        name: String(it.name || pMatch.name || "Livsmedel"),
        grams,
        kcal: Math.max(0, Math.round((Number(pMatch.kcal) || 0) * ratio)),
        protein: r1((Number(pMatch.protein) || 0) * ratio),
        carbs: r1((Number(pMatch.carbs) || 0) * ratio),
        fat: r1((Number(pMatch.fat) || 0) * ratio),
        fiber: Number(pMatch.fiber) > 0 ? r1(Number(pMatch.fiber) * ratio) : r1(it.fiber),
        basis: it.basis || "våg",
        nutriscore: pMatch.nutriscore || String(it.nutriscore || "").toLowerCase(),
        picadeliId: String(pMatch.id),
        imageUrl: pMatch.imageUrl || fallbackSrc?.imageUrl || "",
      };
    }
    const src = findKnownSource(it.name, knownSources);
    const nsRaw = String(it.nutriscore || src?.nutriscore || "").toLowerCase();
    const ns = ["a", "b", "c", "d", "e"].includes(nsRaw) ? nsRaw : "";
    return {
      name: String(it.name || "Livsmedel"),
      grams,
      kcal: Math.max(0, Math.round(Number(it.kcal) || 0)),
      protein: r1(it.protein),
      carbs: r1(it.carbs),
      fat: r1(it.fat),
      fiber: r1(it.fiber),
      basis: it.basis || "uppskattning",
      ...(ns ? { nutriscore: ns } : {}),
      ...(src?.picadeliId ? { picadeliId: String(src.picadeliId) } : {}),
      ...(src?.imageUrl ? { imageUrl: src.imageUrl } : {}),
    };
  });

  return {
    mealTitle: parsed.mealTitle || mealType,
    scaleSummary: parsed.scaleSummary || "",
    confidence: parsed.confidence || "medel",
    items: cleanItems,
  };
}

export async function testApiKey(apiKey, model = "gemini-3.5-flash-lite") {
  if (!apiKey || !apiKey.trim()) {
    return { ok: false, message: "Klistra in din Gemini API-nyckel först." };
  }
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: "Svara endast: OK" }] }],
      generationConfig: { maxOutputTokens: 64 },
    }),
  });
  const text = await res.text();
  if (!res.ok) {
    return { ok: false, message: parseGeminiError(res.status, text) };
  }
  return { ok: true, message: `Anslutning fungerar (${model})!` };
}

export async function readBarcodeDigitsFromImage({ apiKey, model = "gemini-3.5-flash-lite", image }) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("Lägg in din Gemini API-nyckel i Inställningar först.");
  }
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;
  const res = await fetchGemini(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [
            {
              text: "Läs av siffrorna under streckkoden (EAN/UPC, oftast 8 till 13 siffror) i bilden. Returnera bara JSON {\"ean\": \"...\"}. Om ingen streckkod syns tydligt, returnera {\"ean\": \"\"}.",
            },
            {
              inline_data: {
                mime_type: image.mimeType || "image/jpeg",
                data: image.base64,
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: { ean: { type: "STRING" } },
          required: ["ean"],
        },
      },
    }),
  });

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(parseGeminiError(res.status, rawText));
  }
  const data = JSON.parse(rawText);
  const partsOut = data?.candidates?.[0]?.content?.parts || [];
  const answerPart = partsOut.find((p) => p?.text && !p.thought) || [...partsOut].reverse().find((p) => p?.text);
  const parsed = JSON.parse(answerPart?.text || "{}");
  return String(parsed.ean || "").replace(/\D/g, "");
}

const RECIPE_ITEMS_SCHEMA = {
  type: "OBJECT",
  properties: {
    items: RESPONSE_SCHEMA.properties.items,
  },
  required: ["items"],
};

export async function analyzeRecipeIngredients({
  apiKey,
  model = "gemini-3.5-flash-lite",
  text = "",
  images = [],
  aiProfile = "",
  lang = "sv",
  signal = null,
}) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("Ingen Gemini API-nyckel inlagd. Öppna Inställningar för att lägga in din nyckel.");
  }
  const cleanText = String(text || "").trim();
  const imgs = Array.isArray(images) ? images : [];
  if (!cleanText && imgs.length === 0) {
    throw new Error("Skriv ingredienser eller lägg till minst en bild först.");
  }

  const promptLines = [
    "Du är en noggrann dietist och livsmedelsexpert med specialkunskap om finska och svenska livsmedel (bl.a. Valio, PROfeel, Arla, Kotimaista, Pirkka, Rainbow, Fazer, Vaasan, Atria, HK samt Fineli).",
    "Användaren lägger till ingredienser till ett recept / storkok (i råvikt eller uppmätt mängd).",
    "Tolka alla ingredienser från texten och/eller bilderna och returnera deras näringsvärde:",
    "1. Om en bild visar en digital köksvåg i följd: hantera tare vs ackumulerad vikt utan att dubbelräkna samma vara.",
    "2. Om en bild visar näringsdeklaration/förpackning: använd exakt värdena på etiketten (basis = 'etikett').",
    "3. Sätt basis = 'våg' när vikten lästs av från våg eller angivits tydligt med gram/kg/dl/msk/st i texten, annars 'uppskattning'.",
    lang === "fi"
      ? "4. Skriv 'items[].name' på naturlig finska (behåll dock exakt schema-enum för 'basis')."
      : "4. Svara på svenska med korta tydliga ingrediensnamn, kcal som heltal och makron med max 1 decimal.",
    "5. Dela alltid upp sammansatta rätter och drycker i separata ingredienser i 'items' (t.ex. 'kaffe med mjölk' → två rader: 'Kaffe' och 'Mjölk'; 'gröt med bär' → 'Havregrynsgröt' och 'Bär').",
  ];
  const aiProfileNote = formatAiProfileNote(aiProfile);
  if (aiProfileNote) {
    promptLines.push("", aiProfileNote);
  }
  if (cleanText) {
    promptLines.push("", `INGREDIENSER ATT TOLKA: "${cleanText}"`);
  }

  const parts = [{ text: promptLines.join("\n") }];
  imgs.forEach((img, idx) => {
    parts.push({ text: `Bild ${idx + 1} av ${imgs.length}:` });
    parts.push({
      inline_data: {
        mime_type: img.mimeType || "image/jpeg",
        data: img.base64,
      },
    });
  });

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;
  const res = await fetchGemini(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    ...(signal ? { signal } : {}),
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: {
        temperature: 0.15,
        responseMimeType: "application/json",
        responseSchema: RECIPE_ITEMS_SCHEMA,
      },
    }),
  });

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(parseGeminiError(res.status, rawText));
  }

  const data = JSON.parse(rawText);
  const partsOut = data?.candidates?.[0]?.content?.parts || [];
  const answerPart = partsOut.find((p) => p?.text && !p.thought) || [...partsOut].reverse().find((p) => p?.text);
  const candidateText = answerPart?.text;
  if (!candidateText) {
    throw new Error("Inget användbart svar från Gemini. Försök igen eller lägg till raden manuellt.");
  }

  const parsed = JSON.parse(candidateText);
  return (parsed.items || []).map((it) => ({
    name: String(it.name || "Ingrediens"),
    grams: Math.max(0, Number(it.grams) || 0),
    kcal: Math.max(0, Math.round(Number(it.kcal) || 0)),
    protein: Math.max(0, Math.round((Number(it.protein) || 0) * 10) / 10),
    carbs: Math.max(0, Math.round((Number(it.carbs) || 0) * 10) / 10),
    fat: Math.max(0, Math.round((Number(it.fat) || 0) * 10) / 10),
    fiber: Math.max(0, Math.round((Number(it.fiber) || 0) * 10) / 10),
    basis: it.basis || "uppskattning",
  }));
}

const PRODUCT_PACKAGE_SCHEMA = {
  type: "OBJECT",
  properties: {
    name: { type: "STRING" },
    packageGrams: { type: "NUMBER" },
    pieceGrams: { type: "NUMBER" },
    kcal100g: { type: "NUMBER" },
    protein100g: { type: "NUMBER" },
    carbs100g: { type: "NUMBER" },
    fat100g: { type: "NUMBER" },
    fiber100g: { type: "NUMBER" },
    nutriscore: { type: "STRING" },
  },
  required: ["name", "packageGrams", "pieceGrams", "kcal100g", "protein100g", "carbs100g", "fat100g", "fiber100g", "nutriscore"],
};

export async function analyzeProductPackage({
  apiKey,
  model = "gemini-3.5-flash-lite",
  images = [],
  ean = "",
  lang = "sv",
  signal = null,
}) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("Ingen Gemini API-nyckel inlagd. Öppna Inställningar för att lägga in din nyckel.");
  }
  const imgs = Array.isArray(images) ? images : [];
  if (imgs.length === 0) {
    throw new Error("Fota produkten eller näringsetiketten först.");
  }

  const cleanEan = String(ean || "").replace(/\D/g, "");
  const r1 = (n) => Math.max(0, Math.round((Number(n) || 0) * 10) / 10);
  const promptLines = [
    "Du är en mycket noggrann livsmedelsexpert med specialkunskap om nordiska/finska/svenska livsmedel (Valio, Arla, Kotimaista, Pirkka, Fazer, Atria, HK, Lidl m.fl.).",
    "Användaren fotade en livsmedelsprodukt (burk, förpackning och/eller näringsvärdetabell) eftersom streckkoden inte hittades eller inte gick att skanna.",
    cleanEan ? `Produktens EAN-kod är: ${cleanEan}.` : "",
    "- Läs av exakt näringsvärde PER 100 g / 100 ml om näringstabell syns på bild (kcal100g, protein100g, carbs100g, fat100g, fiber100g). Om tabellen bara visar per portion, räkna om till per 100 g.",
    "- Om endast framsidan syns, identifiera produkten så exakt som möjligt och ge korrekta näringsvärden per 100 g.",
    "- Ange total förpackningsvikt i gram i 'packageGrams' (t.ex. 200 för 200 g eller 250 för 250 ml, eller 0 om okänd). Ange styckvikt i 'pieceGrams' (t.ex. 55 för en bar, annars 0).",
    "- Uppskatta 'nutriscore' (a-e) om möjligt eller lämna '' om osäker.",
    lang === "fi"
      ? "- Skriv 'name' på naturlig finska (märke + produktnamn, kort och tydligt)."
      : "- Skriv 'name' på naturlig svenska (märke + produktnamn, kort och tydligt).",
  ].filter(Boolean);

  const parts = [{ text: promptLines.join("\n") }];
  imgs.forEach((img, idx) => {
    parts.push({ text: `Produktbild ${idx + 1} av ${imgs.length}:` });
    parts.push({
      inline_data: {
        mime_type: img.mimeType || "image/jpeg",
        data: img.base64,
      },
    });
  });

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;
  const res = await fetchGemini(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    ...(signal ? { signal } : {}),
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: "application/json",
        responseSchema: PRODUCT_PACKAGE_SCHEMA,
      },
    }),
  });

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(parseGeminiError(res.status, rawText));
  }
  const data = JSON.parse(rawText);
  const partsOut = data?.candidates?.[0]?.content?.parts || [];
  const answerPart = partsOut.find((p) => p?.text && !p.thought) || [...partsOut].reverse().find((p) => p?.text);
  const parsed = JSON.parse(answerPart?.text || "{}");

  const name = String(parsed.name || (cleanEan ? `Produkt ${cleanEan}` : "Skannad produkt")).trim();
  const pkgG = Number(parsed.packageGrams) > 0 ? Math.round(Number(parsed.packageGrams)) : null;
  const pcG = Number(parsed.pieceGrams) > 0 ? Math.round(Number(parsed.pieceGrams)) : null;
  const ns = ["a", "b", "c", "d", "e"].includes(String(parsed.nutriscore || "").toLowerCase())
    ? String(parsed.nutriscore).toLowerCase()
    : "";

  return {
    ean: cleanEan || `ai_${Date.now()}`,
    name,
    nameSv: name,
    nameFi: name,
    imageUrl: imgs[0]?.thumbUrl || imgs[0]?.dataUrl || "",
    nutriscore: ns,
    packageGrams: pkgG,
    packageCount: null,
    pieceGrams: pcG,
    quantityLabel: pkgG ? `${pkgG} g` : "",
    defaultGrams: pkgG || pcG || 100,
    per100g: {
      kcal: Math.max(0, Math.round(Number(parsed.kcal100g) || 0)),
      protein: r1(parsed.protein100g),
      carbs: r1(parsed.carbs100g),
      fat: r1(parsed.fat100g),
      fiber: r1(parsed.fiber100g),
    },
  };
}

const RECIPE_DETAILS_SCHEMA = {
  type: "OBJECT",
  properties: {
    suggestedTitle: { type: "STRING" },
    description: { type: "STRING" },
    healthPros: { type: "STRING" },
    healthCons: { type: "STRING" },
    notes: { type: "STRING" },
    categories: {
      type: "ARRAY",
      items: {
        type: "STRING",
        enum: ["storkok", "varmratt", "soppa", "frukost", "mellanmal", "snabbt"],
      },
    },
  },
  required: ["suggestedTitle", "description", "healthPros", "healthCons", "notes", "categories"],
};

export async function generateRecipeDetails({
  apiKey,
  model = "gemini-3.5-flash-lite",
  title = "",
  items = [],
  totals = {},
  cookedWeightGrams = 0,
  servings = 4,
  lang = "sv",
  signal = null,
}) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("Ingen Gemini API-nyckel inlagd. Öppna Inställningar för att lägga in din nyckel.");
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("Lägg till minst en ingrediens först.");
  }

  const ingList = items.map((it) => `- ${it.name}: ${Math.round(it.grams || 0)} g (${Math.round(it.kcal || 0)} kcal, P ${it.protein || 0} g, K ${it.carbs || 0} g, F ${it.fat || 0} g, Fib ${it.fiber || 0} g)`).join("\n");
  const prompt = [
    "Du är en kunnig nordisk kostrådgivare och matskribent.",
    "Skriv kort, tydlig och hjälpsam recepttext baserat STRIKT på följande ingredienser och näringsvärden:",
    title ? `Nuvarande titel: "${title}"` : "Titel saknas – föreslå ett bra kort receptnamn.",
    `Färdig vikt: ${Math.round(cookedWeightGrams || 0)} g · Portioner: ${servings || 4}`,
    `Hela satsen: ${Math.round(totals.kcal || 0)} kcal, Protein ${totals.protein || 0} g, Kolhydrater ${totals.carbs || 0} g, Fett ${totals.fat || 0} g, Fiber ${totals.fiber || 0} g`,
    "Ingredienser:",
    ingList,
    "",
    "- 'suggestedTitle': Kort aptitligt receptnamn.",
    "- 'description': 1–2 korta meningar om rätten och vad den passar till (t.ex. matlådor/vardag/snabbt mellanmål).",
    "- 'healthPros': Kort punktlista/kommatecken-text om det hälsosamma (t.ex. protein, fibrer, grönsaker, mineraler).",
    "- 'healthCons': Kort saklig notering om ev. svagheter (t.ex. lite grönsaker, mättat fett, salt eller energiinnehåll).",
    "- 'notes': Kort praktiskt tips (t.ex. förvaring i kylskåp/matlådor eller enkel tillagning).",
    "- 'categories': Välj 1–2 passande kategorier ur: storkok, varmratt, soppa, frukost, mellanmal, snabbt.",
    lang === "fi"
      ? "- Skriv ALLA textfält (suggestedTitle, description, healthPros, healthCons, notes) på naturlig finska!"
      : "- Skriv ALLA textfält (suggestedTitle, description, healthPros, healthCons, notes) på naturlig svenska!",
  ].join("\n");

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;
  const res = await fetchGemini(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    ...(signal ? { signal } : {}),
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.3,
        responseMimeType: "application/json",
        responseSchema: RECIPE_DETAILS_SCHEMA,
      },
    }),
  });

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(parseGeminiError(res.status, rawText));
  }
  const data = JSON.parse(rawText);
  const partsOut = data?.candidates?.[0]?.content?.parts || [];
  const answerPart = partsOut.find((p) => p?.text && !p.thought) || [...partsOut].reverse().find((p) => p?.text);
  const parsed = JSON.parse(answerPart?.text || "{}");

  return {
    suggestedTitle: String(parsed.suggestedTitle || "").trim(),
    description: String(parsed.description || "").trim(),
    healthPros: String(parsed.healthPros || "").trim(),
    healthCons: String(parsed.healthCons || "").trim(),
    notes: String(parsed.notes || "").trim(),
    categories: Array.isArray(parsed.categories) ? parsed.categories.slice(0, 3) : [],
  };
}

export async function generateMealTitle({
  apiKey,
  model = "gemini-3.5-flash-lite",
  items = [],
  mealType = "",
  lang = "sv",
}) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("Ingen Gemini API-nyckel inlagd.");
  }
  if (!Array.isArray(items) || items.length === 0) return "";

  const list = items.map((it) => `- ${it.name} (${Math.round(it.grams || 0)} g)`).join("\n");
  const prompt = [
    "Skapa en kort, naturlig och aptitlig måltidsrubrik (2–4 ord) för följande måltid.",
    "REGLER:",
    "- Utelämna långa varumärken och märkningar (t.ex. Kotimaista, Valio, Arla, Pirkka, sokeroimaton, laktoositon, rasvaton).",
    "- Upprepa INTE måltidstypen (Frukost/Lunch/Mellanmål/Middag/Kvällsmål).",
    "- Nämn ENDAST livsmedel som faktiskt finns i listan nedan.",
    "- Exempel: 'Kvarg med mysli & kaffe', 'Laxsallad med grynost', 'Makaronilåda med ketchup'.",
    lang === "fi"
      ? "- Skriv 'mealTitle' på naturlig finska."
      : "- Skriv 'mealTitle' på naturlig svenska.",
    mealType ? `Måltidstyp (upprepa ej): ${mealType}` : "",
    "Ingredienser:",
    list,
  ]
    .filter(Boolean)
    .join("\n");

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;
  const res = await fetchGemini(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: { mealTitle: { type: "STRING" } },
          required: ["mealTitle"],
        },
      },
    }),
  });

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(parseGeminiError(res.status, rawText));
  }
  const data = JSON.parse(rawText);
  const partsOut = data?.candidates?.[0]?.content?.parts || [];
  const answerPart = partsOut.find((p) => p?.text && !p.thought) || [...partsOut].reverse().find((p) => p?.text);
  const parsed = JSON.parse(answerPart?.text || "{}");
  return String(parsed.mealTitle || "").trim();
}

const COACH_SCHEMA = {
  type: "OBJECT",
  properties: {
    headline: { type: "STRING" },
    summary: { type: "STRING" },
    tips: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          title: { type: "STRING" },
          detail: { type: "STRING" },
          kcal: { type: "NUMBER" },
          protein: { type: "NUMBER" },
        },
        required: ["title", "detail", "kcal", "protein"],
      },
    },
  },
  required: ["headline", "summary", "tips"],
};

export async function generateDailyCoach({
  apiKey,
  model = "gemini-3.5-flash-lite",
  mode = "today",
  todayTotals = {},
  todayTargets = {},
  todayMeals = [],
  yesterdayTotals = null,
  yesterdayTargets = null,
  yesterdayMeals = [],
  dayNote = "",
  aiProfile = "",
  favorites = [],
  recipes = [],
  lang = "sv",
  signal = null,
}) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("Ingen Gemini API-nyckel inlagd. Öppna Inställningar för att lägga in din nyckel.");
  }

  const outLang = lang === "fi" ? "finska" : "svenska";
  const r0 = (n) => Math.round(Number(n) || 0);
  const remKcal = r0((todayTargets.kcal || 0) - (todayTotals.kcal || 0));
  const remProt = r0((todayTargets.protein || 0) - (todayTotals.protein || 0));
  const remCarbs = r0((todayTargets.carbs || 0) - (todayTotals.carbs || 0));
  const remFat = r0((todayTargets.fat || 0) - (todayTotals.fat || 0));
  const remFiber = r0((todayTargets.fiber || 0) - (todayTotals.fiber || 0));

  const favList = (favorites || []).slice(0, 6).map((f) => f.title).filter(Boolean).join(", ");
  const recList = (recipes || []).slice(0, 6).map((r) => r.title).filter(Boolean).join(", ");
  const aiNote = formatAiProfileNote(aiProfile);

  const lines = [
    `Du är en varm, konkret och skarp nordisk kostcoach. Svara alltid på naturlig ${outLang}.`,
    mode === "morning"
      ? "LÄGE: MORGONÅTERKOPPLING (användaren har inte loggat något idag ännu). Sammanfatta gårdagens utfall kort och ge 2–3 enkla, konkreta justeringar inför idag."
      : "LÄGE: DAGENS COACH (användaren vill ha smarta förslag på vad som passar att äta kvar idag utifrån kvarvarande makron/kalorier).",
    "",
    `DAGENS MÅL: ${r0(todayTargets.kcal)} kcal | Protein ${r0(todayTargets.protein)} g | Kolh ${r0(todayTargets.carbs)} g | Fett ${r0(todayTargets.fat)} g | Fiber ${r0(todayTargets.fiber)} g`,
    `INTAG HITILLS IDAG: ${r0(todayTotals.kcal)} kcal | P ${r0(todayTotals.protein)} g | K ${r0(todayTotals.carbs)} g | F ${r0(todayTotals.fat)} g | Fib ${r0(todayTotals.fiber)} g`,
    `KVAR TILL MÅLET IDAG: ${remKcal} kcal | Protein ${remProt} g | Kolh ${remCarbs} g | Fett ${remFat} g | Fiber ${remFiber} g`,
  ];

  if (todayMeals && todayMeals.length > 0) {
    lines.push(`REDAN ÄTIT IDAG: ${todayMeals.map((m) => `${m.title} (${r0(m.totals?.kcal)} kcal)`).join("; ")}`);
  }
  if (yesterdayTotals && yesterdayMeals && yesterdayMeals.length > 0) {
    lines.push(
      `IGÅR TOTALT: ${r0(yesterdayTotals.kcal)} kcal (mål ${r0(yesterdayTargets?.kcal || todayTargets.kcal)}), P ${r0(yesterdayTotals.protein)} g, K ${r0(yesterdayTotals.carbs)} g, F ${r0(yesterdayTotals.fat)} g, Fib ${r0(yesterdayTotals.fiber)} g`,
      `GÅRDAGENS MÅLTIDER: ${yesterdayMeals.map((m) => `${m.title} (${r0(m.totals?.kcal)} kcal)`).join("; ")}`
    );
  }
  if (favList) lines.push(`FAVORITER I APPEN: ${favList}`);
  if (recList) lines.push(`SPARADE RECEPT: ${recList}`);
  if (dayNote && dayNote.trim()) lines.push(`DAGENS ANTECKNING: ${dayNote.trim()}`);
  if (aiNote) lines.push("", aiNote);

  lines.push(
    "",
    "INSTRUKTIONER:",
    "- 'headline': Kort slagkraftig rubrik (3–6 ord).",
    "- 'summary': 1–2 korta, raka meningar med skarp analys (inga floskler).",
    "- 'tips': Ge exakt 2–3 konkreta nordiska förslag med ungefärliga 'kcal' och 'protein' (0 om tipset bara är en justering). Minst 1–2 av förslagen SKA vara inspirerande nya maträtter, mellanmål eller kombos UTANFÖR användarens egna sparade recept/favoriter (t.ex. enkel nordisk vardagsmat som passar kvarstående makron), och högst 1 kan hänvisa till en sparad favorit/recept om det passar extra bra.",
    "- Om användaren redan gått över kalorimålet: föreslå kalorisnåla/proteinrika alternativ eller lätt kvällsstrategi utan pekpinnar."
  );

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;
  const res = await fetchGemini(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    ...(signal ? { signal } : {}),
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: lines.join("\n") }] }],
      generationConfig: {
        temperature: 0.35,
        responseMimeType: "application/json",
        responseSchema: COACH_SCHEMA,
      },
    }),
  });

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(parseGeminiError(res.status, rawText));
  }
  const data = JSON.parse(rawText);
  const partsOut = data?.candidates?.[0]?.content?.parts || [];
  const answerPart = partsOut.find((p) => p?.text && !p.thought) || [...partsOut].reverse().find((p) => p?.text);
  const parsed = JSON.parse(answerPart?.text || "{}");
  return {
    headline: String(parsed.headline || "").trim(),
    summary: String(parsed.summary || "").trim(),
    tips: Array.isArray(parsed.tips)
      ? parsed.tips.slice(0, 3).map((t) => ({
          title: String(t.title || "").trim(),
          detail: String(t.detail || "").trim(),
          kcal: Math.max(0, Math.round(Number(t.kcal) || 0)),
          protein: Math.max(0, Math.round(Number(t.protein) || 0)),
        }))
      : [],
  };
}

const TABLEWARE_SCHEMA = {
  type: "OBJECT",
  properties: {
    name: { type: "STRING" },
    tareGrams: { type: "INTEGER" },
    note: { type: "STRING" },
  },
  required: ["name", "tareGrams"],
};

export async function analyzeTablewarePhoto({ apiKey, model = "gemini-3.5-flash-lite", image, lang = "sv" }) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("Ingen Gemini API-nyckel inlagd.");
  }
  if (!image?.base64) {
    throw new Error("Saknar bild att analysera.");
  }
  const outLang = lang === "fi" ? "finska" : "svenska";
  const prompt = [
    `Analysera bilden av en tom tallrik, skål, bunke eller ett glas (oftast stående på en digital köksvåg). Svara på naturlig ${outLang}.`,
    "- 'name': Kort tydligt namn (2–4 ord, t.ex. 'Vit middagstallrik', 'Djup porslinsskål', 'Högt vattenglas').",
    "- 'tareGrams': Avläs exakt siffra i gram på köksvågens display (t.ex. 485). Om displayen visar kg (t.ex. 0,485 kg) konvertera till gram (485). Om ingen våg syns, uppskatta rimlig tomvikt i gram.",
    "- 'note': Kort kännetecken (färg, material, ungefärlig storlek, t.ex. '26 cm vitt porslin').",
  ].join("\n");

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;
  const res = await fetchGemini(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [
            { text: prompt },
            { inline_data: { mime_type: image.mimeType || "image/jpeg", data: image.base64 } },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: "application/json",
        responseSchema: TABLEWARE_SCHEMA,
      },
    }),
  });

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(parseGeminiError(res.status, rawText));
  }
  const data = JSON.parse(rawText);
  const partsOut = data?.candidates?.[0]?.content?.parts || [];
  const answerPart = partsOut.find((p) => p?.text && !p.thought) || [...partsOut].reverse().find((p) => p?.text);
  const parsed = JSON.parse(answerPart?.text || "{}");
  return {
    name: String(parsed.name || "").trim(),
    tareGrams: Math.max(0, Math.round(Number(parsed.tareGrams) || 0)),
    note: String(parsed.note || "").trim(),
  };
}

function compressBase64Image(base64, mimeType = "image/png", maxDim = 480, quality = 0.74) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width >= height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () => reject(new Error("Kunde inte komprimera AI-bilden."));
    img.src = `data:${mimeType};base64,${base64}`;
  });
}

export async function generateRecipeImage({ apiKey, title = "", description = "", items = [], lang = "sv" }) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error(lang === "fi" ? "Lisää Gemini API-avain Asetuksissa ensin." : "Lägg in din Gemini API-nyckel i Inställningar först.");
  }
  const cleanTitle = String(title || "").trim();
  const ingNames = (items || [])
    .slice(0, 10)
    .map((it) => String(it?.name || "").trim())
    .filter(Boolean)
    .join(", ");
  if (!cleanTitle && !ingNames) {
    throw new Error(lang === "fi" ? "Anna reseptille nimi tai ainesosia ensin." : "Ange receptnamn eller ingredienser först.");
  }

  const prompt = [
    "Appetizing, natural overhead-angled editorial food photography of a freshly prepared Nordic home-cooked dish:",
    cleanTitle ? `Dish name: ${cleanTitle}.` : "",
    description ? `Description: ${description}.` : "",
    ingNames ? `Key ingredients visible: ${ingNames}.` : "",
    "Served cleanly in a matte ceramic bowl or plate on a bright natural wooden or stone kitchen table, soft daylight, shallow depth of field, realistic homemade look, zero text, zero watermark, no logos, no hands, square 4:3 framing.",
  ]
    .filter(Boolean)
    .join(" ");

  const modelsToTry = ["gemini-2.5-flash-image", "gemini-2.0-flash-exp-image-generation"];
  let lastErr = null;
  for (const imgModel of modelsToTry) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(imgModel)}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;
    try {
      const res = await fetchGemini(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            responseModalities: ["IMAGE", "TEXT"],
          },
        }),
      });
      const rawText = await res.text();
      if (!res.ok) {
        lastErr = new Error(parseGeminiError(res.status, rawText));
        if (res.status === 404 || res.status === 400) continue;
        throw lastErr;
      }
      const data = JSON.parse(rawText);
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const imgPart = parts.find((p) => p?.inlineData?.data || p?.inline_data?.data);
      const inline = imgPart?.inlineData || imgPart?.inline_data;
      if (inline?.data) {
        return await compressBase64Image(inline.data, inline.mimeType || inline.mime_type || "image/png", 480, 0.74);
      }
      lastErr = new Error("Modellen returnerade ingen bild.");
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("Kunde inte generera receptbild.");
}
