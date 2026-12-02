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
        },
        required: ["name", "grams", "kcal", "protein", "carbs", "fat", "fiber", "basis"],
      },
    },
  },
  required: ["mealTitle", "scaleSummary", "confidence", "items"],
};

function buildPrompt({ mealType, userNote, imageCount, previousItems, correctionNote, scannedProducts }) {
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

export async function analyzeMealImages({
  apiKey,
  model,
  images,
  mealType = "Måltid",
  userNote = "",
  previousItems = null,
  correctionNote = "",
  scannedProducts = [],
}) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("Ingen Gemini API-nyckel inlagd. Öppna Inställningar för att lägga in din nyckel.");
  }
  if (!images || images.length === 0) {
    throw new Error("Lägg till minst en bild innan du kör AI-analys.");
  }

  const prompt = buildPrompt({
    mealType,
    userNote,
    imageCount: images.length,
    previousItems,
    correctionNote,
    scannedProducts,
  });

  const parts = [{ text: prompt }];
  images.forEach((img, idx) => {
    parts.push({ text: `Bild ${idx + 1} av ${images.length}:` });
    parts.push({
      inline_data: {
        mime_type: img.mimeType || "image/jpeg",
        data: img.base64,
      },
    });
  });

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;

  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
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

  const parsed = JSON.parse(candidateText);
  const cleanItems = (parsed.items || []).map((it) => ({
    name: String(it.name || "Livsmedel"),
    grams: Math.max(0, Number(it.grams) || 0),
    kcal: Math.max(0, Math.round(Number(it.kcal) || 0)),
    protein: Math.max(0, Math.round((Number(it.protein) || 0) * 10) / 10),
    carbs: Math.max(0, Math.round((Number(it.carbs) || 0) * 10) / 10),
    fat: Math.max(0, Math.round((Number(it.fat) || 0) * 10) / 10),
    fiber: Math.max(0, Math.round((Number(it.fiber) || 0) * 10) / 10),
    basis: it.basis || "uppskattning",
  }));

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
