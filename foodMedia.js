// Copyright (c) 2026 Daniel Granström. All rights reserved.
// Generic food image & studio tile resolver for MacroScale v4.1

const PRODUCE_TO_PICADELI_ID = [
  { re: /(tomaatt|tomat|kirsikkatomaat|körsbärstomat)/i, id: "13763" },
  { re: /(gurka|kurkku)/i, id: "13818" },
  { re: /(paprika|peperoni)/i, id: "13433" },
  { re: /(broccoli|parsakaal)/i, id: "10725" },
  { re: /(blomkål|kukkakaal)/i, id: "11515" },
  { re: /(morot|morötter|porkkan)/i, id: "10730" },
  { re: /(rödlök|lök|sipul)/i, id: "10728" },
  { re: /(sallad|salaat|grönsak|vihannek|spenat|pinaatt|rucola)/i, id: "10729" },
  { re: /(vindruv|viinirypäl)/i, id: "10744" },
  { re: /(avokado|avocado)/i, id: "10791" },
  { re: /\b(majs|maissi)\b/i, id: "10708" },
  { re: /(mango)/i, id: "10711" },
  { re: /(vattenmelon|vesimelon|melon)/i, id: "10773" },
  { re: /(ananas)/i, id: "13762" },
  { re: /(lax|lohi|kirjoloh|fisk|kala)/i, id: "12829" },
  { re: /(kyckling|kana|broiler)/i, id: "11650" },
  { re: /(tonfisk|tonnikal)/i, id: "12053" },
  { re: /(räk|katkarap)/i, id: "10666" },
  { re: /(äggrör|ägg|muna|kananmuna)/i, id: "13143" },
  { re: /(grynost|keso|raejuusto)/i, id: "12973" },
  { re: /(feta|salaattijuusto)/i, id: "12496" },
  { re: /(mozzarella)/i, id: "10839" },
  { re: /(ost|juusto|gouda|cheddar|oltermann|edam)/i, id: "10699" },
  { re: /(tzatziki|zaziki)/i, id: "12502" },
  { re: /(hummus)/i, id: "13849" },
  { re: /(edamame|sojabön|soijapap)/i, id: "12507" },
  { re: /(bönor|böna|linser|lins|kikärt|papu|linss|kikherne)/i, id: "13654" },
  { re: /(rödbet|punajuur)/i, id: "12509" },
  { re: /(oliv|oliiv)/i, id: "11141" },
  { re: /\b(ris|riisi|basmati|jasminris)\b/i, id: "13825" },
  { re: /(pasta|makaron|spaghetti|spagetti|penne|fusilli)/i, id: "10596" },
  { re: /(couscous|bulgur|quinoa|kvinoa)/i, id: "13216" },
  { re: /(falafel)/i, id: "10705" },
  { re: /(krutong|krutonk)/i, id: "13115" },
];

const STAPLE_TILES = [
  { re: /(kaffe|kahvi|espresso|latte|cappuccino)/i, emoji: "☕", bg: "rgba(180, 120, 70, 0.16)" },
  { re: /\b(te|tee|örtte)\b/i, emoji: "🍵", bg: "rgba(52, 211, 153, 0.14)" },
  { re: /(mjölk|maito|havredryck|kaurajuoma)/i, emoji: "🥛", bg: "rgba(100, 210, 255, 0.14)" },
  { re: /(kvarg|rahka|yoghurt|jogurt|skyr)/i, emoji: "🥣", bg: "rgba(56, 189, 248, 0.15)" },
  { re: /(gröt|havre|kaura|puuro|mysli|granola)/i, emoji: "🌾", bg: "rgba(251, 191, 36, 0.16)" },
  { re: /(bröd|smörgås|macka|toast|råg|leipä|sämpyl)/i, emoji: "🍞", bg: "rgba(217, 119, 6, 0.16)" },
  { re: /(potatis|perun)/i, emoji: "🥔", bg: "rgba(217, 119, 6, 0.14)" },
  { re: /(banan|banaan)/i, emoji: "🍌", bg: "rgba(251, 191, 36, 0.18)" },
  { re: /(äpple|omena)/i, emoji: "🍎", bg: "rgba(255, 69, 58, 0.15)" },
  { re: /(apelsin|appelsiin|mandarin|citrus)/i, emoji: "🍊", bg: "rgba(255, 159, 10, 0.16)" },
  { re: /(blåbär|mustikk)/i, emoji: "🫐", bg: "rgba(99, 102, 241, 0.16)" },
  { re: /(jordgubb|mansikk|hallon|vadelm|bär|marja)/i, emoji: "🍓", bg: "rgba(244, 63, 94, 0.15)" },
  { re: /(köttfärs|nöt|biff|fläsk|skinka|korv|makkara|kinkku|jauheliha|liha)/i, emoji: "🥩", bg: "rgba(255, 69, 58, 0.14)" },
  { re: /(svamp|champinjon|sieni|herkkusien)/i, emoji: "🍄", bg: "rgba(180, 140, 100, 0.15)" },
  { re: /(smör|margarin|voi|olja|öljy)/i, emoji: "🧈", bg: "rgba(251, 191, 36, 0.16)" },
  { re: /(bärsoppa|soppa|keitt|kräm)/i, emoji: "🍲", bg: "rgba(191, 90, 242, 0.15)" },
  { re: /(proteinbar|proteinshake|whey|proteiin)/i, emoji: "💪", bg: "rgba(48, 209, 88, 0.15)" },
  { re: /(choklad|suklaa|kakao|kaakao)/i, emoji: "🍫", bg: "rgba(160, 100, 60, 0.16)" },
  { re: /(semla|bulle|pulla|kaka|wiener|muffin)/i, emoji: "🥐", bg: "rgba(217, 119, 6, 0.16)" },
  { re: /(nötter|nöt|mandel|frön|pähkin|mantel)/i, emoji: "🥜", bg: "rgba(180, 130, 80, 0.16)" },
  { re: /(ketchup|sås|dressing|majonnäs|kastike|majonees|pesto)/i, emoji: "🥫", bg: "rgba(255, 99, 71, 0.15)" },
  { re: /(vatten|vesi|dryck|juice|mehu|cola|läsk)/i, emoji: "💧", bg: "rgba(56, 189, 248, 0.15)" },
];

export function resolveGenericFoodVisual(name, picadeliImageMap = null) {
  const clean = String(name || "").trim();
  if (!clean) return null;

  if (picadeliImageMap && typeof picadeliImageMap.get === "function" && picadeliImageMap.size > 0) {
    for (const entry of PRODUCE_TO_PICADELI_ID) {
      if (entry.re.test(clean)) {
        const url = picadeliImageMap.get(entry.id);
        if (url) return { type: "image", url };
      }
    }
  }

  for (const tile of STAPLE_TILES) {
    if (tile.re.test(clean)) {
      return { type: "tile", emoji: tile.emoji, bg: tile.bg };
    }
  }

  return null;
}
