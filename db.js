// IndexedDB + Settings storage for MacroScale (100% local in browser)

const DB_NAME = "macroscale_db";
const DB_VERSION = 2;
const SETTINGS_KEY = "macroscale_settings_v1";
const DELETED_KEY = "macroscale_deleted_v1";
const SEED_MAKARONI_KEY = "macroscale_seeded_makaroni_v1";
const SEED_RECIPES_V2_KEY = "macroscale_seeded_recipes_v2";
const RETIRED_MODELS = new Set(["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"]);

export const EXAMPLE_RECIPE_ID = "recipe_example_makaronilada_20261202";

const STARTER_RECIPES = [
  {
    id: EXAMPLE_RECIPE_ID,
    title: "Stor makaronilåda (nöt & kyckling)",
    titleFi: "Iso makaronilaatikko (nauta & kana)",
    notes: "Utan ost · 200 °C i 45–55 min (2 ugnsformar). Ca 4,5 kg färdig mat, 8–10 port.",
    notesFi: "Ilman juustoa · 200 °C 45–55 min (2 uunivuokaa). Noin 4,5 kg valmista ruokaa, 8–10 ann.",
    imageUrl: "./images/recipes/makaronilada.jpg",
    description: "Klassiskt svenskt/finskt storkok på kyckling- och nötfärs samt hälften fullkornsmakaroner utan osttäcke.",
    descriptionFi: "Klassinen uunimakaronilaatikko kanan- ja naudan jauhelihasta sekä puoliksi täysjyvämakaronista ilman juustokuorrutetta.",
    healthPros: "Hög proteinhalt (~47 g/port.), mindre mättat fett tack vare kycklingfärs och utelämnad ost, bra fibrer från mörka makaroner.",
    healthProsFi: "Runsaasti proteiinia (~47 g/ann.), vähemmän tyydyttynyttä rasvaa kanajauhelihan ansiosta ja hyvin kuitua tummasta makaronista.",
    healthCons: "Snabbare kolhydrater från ljusa makaroner och nästan inga grönsaker — komplettera med sallad eller broccoli.",
    healthConsFi: "Vaalea makaroni nostaa hiilihydraattikuormaa eikä seassa ole juuri kasviksia — lisää kylkeen salaattia tai parsakaalia.",
    cookedWeightGrams: 4500,
    servings: 9,
    createdAt: 1796210000000,
    updatedAt: 1796210000000,
    useCount: 0,
    items: [
      { name: "Nötfärs 10 % (Atria)", grams: 400, kcal: 680, protein: 80.0, carbs: 0, fat: 40.0, fiber: 0, basis: "etikett" },
      { name: "Kycklingfärs 4 % (Kotimaista)", grams: 800, kcal: 928, protein: 156.0, carbs: 0, fat: 32.0, fiber: 0, basis: "etikett" },
      { name: "Ljusa makaroner (okokta)", grams: 400, kcal: 1400, protein: 50.0, carbs: 276.0, fat: 7.2, fiber: 14.0, basis: "etikett" },
      { name: "Mörka makaroner (Tumma, okokta)", grams: 400, kcal: 1368, protein: 54.0, carbs: 256.0, fat: 8.8, fiber: 28.0, basis: "etikett" },
      { name: "Lättmjölk 1,5 % (Kevytmaito)", grams: 1000, kcal: 460, protein: 33.0, carbs: 48.0, fat: 15.0, fiber: 0, basis: "etikett" },
      { name: "Ägg, 6 st L", grams: 360, kcal: 497, protein: 45.0, carbs: 1.1, fat: 34.9, fiber: 0, basis: "etikett" },
      { name: "Gul lök (2–3 st)", grams: 390, kcal: 125, protein: 3.9, carbs: 21.5, fat: 0.4, fiber: 7.0, basis: "våg" },
      { name: "Rypsolja (1,5 msk)", grams: 18, kcal: 162, protein: 0, carbs: 0, fat: 18.0, fiber: 0, basis: "etikett" },
      { name: "Tomatpuré (2–3 msk)", grams: 40, kcal: 33, protein: 1.7, carbs: 5.6, fat: 0.2, fiber: 1.2, basis: "etikett" },
      { name: "Köttbuljong (2 tärn.) & sojasås", grams: 40, kcal: 25, protein: 1.0, carbs: 2.0, fat: 0.6, fiber: 0, basis: "uppskattning" },
    ],
    totals: { kcal: 5678, protein: 424.6, carbs: 610.2, fat: 157.1, fiber: 50.2 },
  },
  {
    id: "recipe_starter_lingonkvarg",
    title: "Lingonkvarg (storsats)",
    titleFi: "Puolukkarahka (iso erä)",
    notes: "Håller 4–5 dagar i kylen. Vispa Flora 24 %, mosa hälften av lingonen, krydda med kardemumma och kanel.",
    notesFi: "Säilyy jääkaapissa 4–5 päivää. Vatkaa Flora 24 %, survo puolet puolukoista ja mausta kardemummalla sekä kanelilla.",
    imageUrl: "./images/recipes/lingonkvarg.jpg",
    description: "Luftig och syrlig lingonkvarg med kardemumma och kanel som håller 4–5 dagar i kylen.",
    descriptionFi: "Kuohkea ja raikas puolukkarahka kardemummalla ja kanelilla — säilyy jääkaapissa 4–5 päivää.",
    healthPros: "Rik på långsamt kaseinprotein (~30 g/port.), gott om antioxidanter och fiber från 400 g lingon.",
    healthProsFi: "Runsaasti hitaasti imeytyvää kaseiiniproteiinia (~30 g/ann.) sekä antioksidantteja ja kuitua 400 g puolukoista.",
    healthCons: "Flora 24 % och vaniljsocker ger en del extra fett och socker — mer efterrättslik än ren lättkvarg.",
    healthConsFi: "Flora 24 % ja vaniljasokeri tuovat ylimääräistä rasvaa ja sokeria — jälkiruokamaisempi kuin pelkkä maitorahka.",
    cookedWeightGrams: 1665,
    servings: 4,
    createdAt: 1796210001000,
    updatedAt: 1796210001000,
    useCount: 0,
    items: [
      { name: "Lättkvarg (0,2–0,3 %)", grams: 1000, kcal: 650, protein: 110.0, carbs: 40.0, fat: 3.0, fiber: 0, basis: "etikett" },
      { name: "Flora 24 % visp", grams: 250, kcal: 575, protein: 5.0, carbs: 10.0, fat: 60.0, fiber: 0, basis: "etikett" },
      { name: "Lingon (frysta/färska)", grams: 400, kcal: 184, protein: 3.2, carbs: 30.8, fat: 2.0, fiber: 10.4, basis: "etikett" },
      { name: "Vaniljsocker & kryddor", grams: 15, kcal: 60, protein: 0, carbs: 15.0, fat: 0, fiber: 0, basis: "uppskattning" },
    ],
    totals: { kcal: 1469, protein: 118.2, carbs: 95.8, fat: 65.0, fiber: 10.4 },
  },
  {
    id: "recipe_starter_lins_kycklinggryta",
    title: "Daniels MEGA-Låda: Lins- & Kycklingfärsgryta",
    titleFi: "Danielin MEGA-laatikko: Linssi- & kanajauhelihapata",
    notes: "Storkok ca 30 min · 9 matlådor som fryser utmärkt. 4 msk curry ger fin smak.",
    notesFi: "Valmistuu ~30 min · 9 pakastuksen kestävää eväsrasiaa. 4 rkl currya antaa täyteläisen maun.",
    imageUrl: "./images/recipes/lins_kycklinggryta.jpg",
    description: "Mustig currygryta på kycklingfärs, röda linser och tomat — gjord för 9 frysvänliga matlådor.",
    descriptionFi: "Täyteläinen currypata kanajauhelihasta, punaisista linsseistä ja tomaatista — 9 pakastusta kestävää annosta.",
    healthPros: "Grym kombination av magert protein (~45 g/port.) och hela ~10 g mättande fibrer/port. från röda linser.",
    healthProsFi: "Erinomainen yhdistelmä vähärasvaista proteiinia (~45 g/ann.) ja lähes 10 g täyttävää kuitua per annos linsseistä.",
    healthCons: "Kokosmjölk bidrar med lite mättat fett och buljongtärningarna ger relativt hög salthalt.",
    healthConsFi: "Kookosmaito lisää hieman tyydyttynyttä rasvaa ja liemikuutiot nostavat suolapitoisuutta.",
    cookedWeightGrams: 4100,
    servings: 9,
    createdAt: 1796210002000,
    updatedAt: 1796210002000,
    useCount: 0,
    items: [
      { name: "Kycklingfärs (4–7 %)", grams: 1200, kcal: 1488, protein: 234.0, carbs: 0, fat: 60.0, fiber: 0, basis: "etikett" },
      { name: "Röda linser (torra)", grams: 600, kcal: 2058, protein: 144.0, carbs: 312.0, fat: 9.0, fiber: 66.0, basis: "etikett" },
      { name: "Kokosmjölk Light", grams: 400, kcal: 260, protein: 4.0, carbs: 10.0, fat: 24.0, fiber: 0, basis: "etikett" },
      { name: "Krossade tomater", grams: 1200, kcal: 312, protein: 14.4, carbs: 48.0, fat: 2.4, fiber: 14.4, basis: "etikett" },
      { name: "Gul lök (2 st) & vitlök", grams: 260, kcal: 95, protein: 3.2, carbs: 19.0, fat: 0.3, fiber: 4.5, basis: "våg" },
      { name: "Rapsolja (2 msk)", grams: 27, kcal: 243, protein: 0, carbs: 0, fat: 27.0, fiber: 0, basis: "etikett" },
      { name: "Kycklingbuljong (3 tärn.) & curry", grams: 50, kcal: 70, protein: 2.0, carbs: 8.0, fat: 2.5, fiber: 3.0, basis: "uppskattning" },
    ],
    totals: { kcal: 4526, protein: 401.6, carbs: 397.0, fat: 125.2, fiber: 87.9 },
  },
  {
    id: "recipe_starter_ranch_quinoa",
    title: "Kyckling, Ranch-biff, Quinoa & Rostade rotfrukter",
    titleFi: "Kana, Ranch-pihvi, kvinoa & paahdetut juurekset",
    notes: "8 matlådor (~650–670 kcal, >50 g P). Rosta rotfrukterna 30–40 min i 200–225 °C.",
    notesFi: "8 eväsrasiaa (~650–670 kcal, >50 g P). Paahda juureksia 30–40 min 200–225 °C:ssa.",
    imageUrl: "./images/recipes/ranch_quinoa_rotfrukter.jpg",
    description: "Komplett 8-lådors meal prep med grillad kyckling, ranch-grisfilé, buljongkokt quinoa och ugnsrostade rotfrukter.",
    descriptionFi: "Täysipainoinen 8 rasian meal prep: grillattua kanaa, ranch-porsaanfileetä, kvinoaa ja uunijuureksia.",
    healthPros: "Toppklass på protein (~56 g/port.), fullvärdiga kolhydrater & hela ~12 g fibrer från quinoa, rödbetor och morötter.",
    healthProsFi: "Huippuluokan proteiinimäärä (~56 g/ann.), laadukkaat hiilihydraatit ja ~12 g kuitua kvinoasta ja juureksista.",
    healthCons: "Färdigmarinerad ranch-biff innehåller lite tillsatt socker och salt — välj omärkt kryddning om du vill minimera natrium.",
    healthConsFi: "Valmiiksi marinoitu ranch-pihvi sisältää hieman lisättyä sokeria ja suolaa.",
    cookedWeightGrams: 4400,
    servings: 8,
    createdAt: 1796210003000,
    updatedAt: 1796210003000,
    useCount: 0,
    items: [
      { name: "Kotimaista kycklingfilébiff naturell", grams: 1060, kcal: 1166, protein: 243.8, carbs: 0, fat: 18.0, fiber: 0, basis: "etikett" },
      { name: "Snellman grisfilébiff sweet ranch", grams: 460, kcal: 667, protein: 92.0, carbs: 13.8, fat: 25.3, fiber: 0, basis: "etikett" },
      { name: "Risella Quinoa (okokt)", grams: 640, kcal: 2355, protein: 90.2, carbs: 384.0, fat: 39.0, fiber: 44.8, basis: "etikett" },
      { name: "Rödbetor (skalade)", grams: 1000, kcal: 430, protein: 16.0, carbs: 88.0, fat: 2.0, fiber: 28.0, basis: "våg" },
      { name: "Morötter (skalade)", grams: 800, kcal: 328, protein: 7.2, carbs: 64.0, fat: 1.6, fiber: 22.4, basis: "våg" },
      { name: "Raps-/olivolja (3 msk)", grams: 40, kcal: 360, protein: 0, carbs: 0, fat: 40.0, fiber: 0, basis: "etikett" },
      { name: "Grönsaksbuljong (3 tärn.)", grams: 30, kcal: 45, protein: 1.5, carbs: 6.0, fat: 1.5, fiber: 0, basis: "uppskattning" },
    ],
    totals: { kcal: 5351, protein: 450.7, carbs: 555.8, fat: 127.4, fiber: 95.2 },
  },
  {
    id: "recipe_starter_tomatsoppa_grynost",
    title: "Proteinrik tomatsoppa med röda linser & grynost",
    titleFi: "Proteiinipitoinen tomaatti-linssikeitto & raejuusto",
    notes: "6 stora matlådor (ca 750 g soppbas + 250 g kall grynost vid servering).",
    notesFi: "6 isoa annosta (~750 g keittoa + 250 g kylmää raejuustoa tarjoiluvaiheessa).",
    imageUrl: "./images/recipes/tomatsoppa_grynost.jpg",
    description: "Silkeslen mixad tomat- och linssoppa som toppas med 250 g kall grynost vid servering (6 matlådor).",
    descriptionFi: "Samettinen soseutettu tomaatti-linssikeitto, jonka päälle lisätään 250 g kylmää raejuustoa (6 annosta).",
    healthPros: "Enorm volym och mättnad (1 kg/låda), ~50 g fullvärdigt protein, lykopen från 3 kg tomat och ~12 g fibrer.",
    healthProsFi: "Valtava annoskoko ja kylläisyys (1 kg/ann.), ~50 g täysipainoista proteiinia, lykopeenia ja ~12 g kuitua.",
    healthCons: "Grädden och osten ger en del mättat fett samt relativt mycket salt från buljong + 14 g salt.",
    healthConsFi: "Kerma ja juusto tuovat hieman tyydyttynyttä rasvaa, ja liemi + suola nostavat suolamäärää.",
    cookedWeightGrams: 6000,
    servings: 6,
    createdAt: 1796210004000,
    updatedAt: 1796210004000,
    useCount: 0,
    items: [
      { name: "Krossade tomater (6 förp.)", grams: 3000, kcal: 780, protein: 36.0, carbs: 120.0, fat: 6.0, fiber: 36.0, basis: "etikett" },
      { name: "Röda linser (torra)", grams: 200, kcal: 686, protein: 48.0, carbs: 104.0, fat: 3.0, fiber: 22.0, basis: "etikett" },
      { name: "Grynost / keso (250 g/låda)", grams: 1500, kcal: 1470, protein: 195.0, carbs: 30.0, fat: 60.0, fiber: 0, basis: "etikett" },
      { name: "Gul lök & vitlök", grams: 485, kcal: 185, protein: 6.2, carbs: 38.0, fat: 0.6, fiber: 8.6, basis: "våg" },
      { name: "Matlagningsgrädde 15 %", grams: 280, kcal: 476, protein: 7.0, carbs: 11.2, fat: 42.0, fiber: 0, basis: "etikett" },
      { name: "Oliv-/rapsolja (3 msk)", grams: 45, kcal: 405, protein: 0, carbs: 0, fat: 45.0, fiber: 0, basis: "etikett" },
      { name: "Tomatpuré", grams: 75, kcal: 62, protein: 3.2, carbs: 10.5, fat: 0.4, fiber: 2.3, basis: "etikett" },
      { name: "Honung / socker", grams: 30, kcal: 95, protein: 0, carbs: 24.0, fat: 0, fiber: 0, basis: "uppskattning" },
      { name: "Grönsaksbuljong & färsk basilika", grams: 75, kcal: 55, protein: 2.5, carbs: 7.0, fat: 1.5, fiber: 1.5, basis: "uppskattning" },
    ],
    totals: { kcal: 4214, protein: 297.9, carbs: 344.7, fat: 158.5, fiber: 70.4 },
  },
  {
    id: "recipe_starter_kottfarslimpa",
    title: "Ugnsrostade rotfrukter & köttfärslimpa",
    titleFi: "Uunijuurekset & mureke (9,5 % jauheliha)",
    notes: "225 °C varmluft i 30–40 min. Stek potatis & rödbetor på skilda plåtar.",
    notesFi: "225 °C kiertoilmalla 30–40 min. Paahda perunat ja punajuuret eri pelleillä.",
    imageUrl: "./images/recipes/kottfarslimpa_rotfrukter.jpg",
    description: "Allt-i-ett-husmanskost i ugn med saftig mager köttfärslimpa, rosmarinpotatis och rödbetsklyftor.",
    descriptionFi: "Vaivaton uuniruoka: mehevä vähärasvainen lihamureke sekä rosmariiniperunoita ja punajuurilohkoja.",
    healthPros: "Rejält med protein (~51 g/port.), kalium- och fiberrika rotfrukter (12 g fiber/port.) och bra fetter från olivolja.",
    healthProsFi: "Runsaasti proteiinia (~51 g/ann.), kalium- ja kuitupitoiset juurekset (12 g kuitua/ann.) sekä hyvää rasvaa oliiviöljystä.",
    healthCons: "Löksoppspulvret tillför en hel del salt och lite processade tillsatser — och 4 msk olja drar upp kalorierna något.",
    healthConsFi: "Sipulikeittojauhe lisää suolaa ja lisäaineita, ja 4 rkl öljyä nostaa hieman energiamäärää.",
    cookedWeightGrams: 2900,
    servings: 4,
    createdAt: 1796210005000,
    updatedAt: 1796210005000,
    useCount: 0,
    items: [
      { name: "Blandfärs / nötfärs 9,5 %", grams: 800, kcal: 1120, protein: 160.0, carbs: 0, fat: 56.0, fiber: 0, basis: "etikett" },
      { name: "Coop Löksoppspulver (1 påse)", grams: 40, kcal: 120, protein: 3.0, carbs: 21.0, fat: 2.0, fiber: 2.0, basis: "etikett" },
      { name: "Ägg (1 st)", grams: 55, kcal: 75, protein: 7.0, carbs: 0.2, fat: 5.3, fiber: 0, basis: "etikett" },
      { name: "Potatis (Annabelle)", grams: 1000, kcal: 760, protein: 18.0, carbs: 160.0, fat: 1.0, fiber: 18.0, basis: "våg" },
      { name: "Rödbetor", grams: 1000, kcal: 430, protein: 16.0, carbs: 88.0, fat: 2.0, fiber: 28.0, basis: "våg" },
      { name: "Olivolja / matolja (4 msk)", grams: 55, kcal: 485, protein: 0, carbs: 0, fat: 55.0, fiber: 0, basis: "etikett" },
    ],
    totals: { kcal: 2990, protein: 204.0, carbs: 269.2, fat: 121.3, fiber: 48.0 },
  },
  {
    id: "recipe_starter_lasagne",
    title: "Klassisk Lasagne (1 kg Nauta-Viljapossu)",
    titleFi: "Klassinen lasagne (1 kg nauta-viljapossu)",
    notes: "2 stora ugnsformar (5 lager). Räknat med att ~60 g avrunnet fett hälls bort efter bryning.",
    notesFi: "2 isoa uunivuokaa (5 kerrosta). Laskennassa mukana ~60 g pois kaadettua paistorasvaa.",
    imageUrl: "./images/recipes/lasagne.jpg",
    description: "Två stora formar mustig hemlagad lasagne med långkokt ragù, béchamelsås och riven ost.",
    descriptionFi: "Kaksi isoa vuoallista mehevää kotitekoista lasagnea pitkään haudutetulla ragù-kastikkeella ja juustolla.",
    healthPros: "Bra proteinmängd (~35 g/port.), kalcium och gömda grönsaker (tomater, morot och lök) i ragùn.",
    healthProsFi: "Hyvä proteiinimäärä (~35 g/ann.), kalsiumia ja runsaasti kasviksia (tomaatti, porkkana, sipuli) kastikkeessa.",
    healthCons: "Hög andel mättat fett från blandfärs, smör, 3%-mjölk och ost samt vita pastaplattor — bra njutmat men mindre mager till vardags.",
    healthConsFi: "Runsaasti tyydyttynyttä rasvaa jauhelihasta, voista, täysmaidosta ja juustosta sekä vaaleasta pastasta.",
    cookedWeightGrams: 3900,
    servings: 10,
    createdAt: 1796210006000,
    updatedAt: 1796210006000,
    useCount: 0,
    items: [
      { name: "Nauta-viljapossu 20 % (efter 60 g avrunnet fett)", grams: 940, kcal: 1960, protein: 175.0, carbs: 0, fat: 140.0, fiber: 0, basis: "etikett" },
      { name: "Lasagneplattor (torkade)", grams: 375, kcal: 1313, protein: 45.0, carbs: 262.5, fat: 7.5, fiber: 11.3, basis: "etikett" },
      { name: "Krossade tomater (2 burkar)", grams: 800, kcal: 208, protein: 9.6, carbs: 32.0, fat: 1.6, fiber: 9.6, basis: "etikett" },
      { name: "Morötter, gul lök & vitlök", grams: 508, kcal: 215, protein: 5.5, carbs: 41.0, fat: 0.8, fiber: 12.2, basis: "våg" },
      { name: "Standardmjölk 3 %", grams: 1030, kcal: 618, protein: 34.0, carbs: 49.4, fat: 30.9, fiber: 0, basis: "etikett" },
      { name: "Smör & vetemjöl (béchamel)", grams: 100, kcal: 575, protein: 4.4, carbs: 29.6, fat: 49.5, fiber: 1.2, basis: "etikett" },
      { name: "Riven ost & parmesan", grams: 260, kcal: 915, protein: 72.8, carbs: 1.5, fat: 68.5, fiber: 0, basis: "etikett" },
      { name: "Tomatpuré, vin & buljong", grams: 200, kcal: 145, protein: 3.2, carbs: 12.0, fat: 0.5, fiber: 1.5, basis: "uppskattning" },
    ],
    totals: { kcal: 5949, protein: 349.5, carbs: 428.0, fat: 299.3, fiber: 35.8 },
  },
  {
    id: "recipe_starter_proteinkvarg_bar",
    title: "Snabb Protein-kvargskål (bär & havre)",
    titleFi: "Nopea proteiini-rahkakulho (marjat & kaura)",
    notes: "Klar på 2 min. Perfekt vardagsfrukost eller kvällsmål med mycket protein och fiber.",
    notesFi: "Valmis 2 minuutissa. Täydellinen arjen aamu- tai iltapala runsaalla proteiinilla ja kuidulla.",
    imageUrl: "./images/recipes/proteinkvarg_bar.jpg",
    description: "Snabb, mättande frukost- eller mellanmålsskål på mager kvarg, bär, havre och frön utan tillsatt socker.",
    descriptionFi: "Nopea ja täyttävä rahkakulho vähärasvaisesta rahkasta, marjoista, kaurasta ja siemenistä ilman lisättyä sokeria.",
    healthPros: "35 g protein och hela 12 g fiber på bara ~377 kcal, omega-3 från frön, lågt mättat fett och noll tillsatt socker.",
    healthProsFi: "35 g proteiinia ja 12 g kuitua vain ~377 kilokalorilla, omega-3-rasvahappoja siemenistä eikä lainkaan lisättyä sokeria.",
    healthCons: "Ganska mager på kalorier som ensam huvudmåltid — lägg gärna till nötter, banan eller extra havre på träningsdagar.",
    healthConsFi: "Melko kevyt pääateriaksi yksinään — treenipäivänä voit lisätä pähkinöitä, banaania tai kauraa.",
    cookedWeightGrams: 395,
    servings: 1,
    createdAt: 1796210007000,
    updatedAt: 1796210007000,
    useCount: 0,
    items: [
      { name: "Lättkvarg / Rahka (0,2–0,3 %)", grams: 250, kcal: 150, protein: 27.5, carbs: 10.0, fat: 0.5, fiber: 0, basis: "etikett" },
      { name: "Blåbär & hallon (frysta/färska)", grams: 100, kcal: 48, protein: 1.1, carbs: 7.5, fat: 0.4, fiber: 4.8, basis: "etikett" },
      { name: "Havregryn", grams: 35, kcal: 130, protein: 4.6, carbs: 20.5, fat: 2.4, fiber: 3.8, basis: "etikett" },
      { name: "Chia- eller linfrön", grams: 10, kcal: 49, protein: 1.7, carbs: 0.8, fat: 3.1, fiber: 3.4, basis: "etikett" },
    ],
    totals: { kcal: 377, protein: 34.9, carbs: 38.8, fat: 6.4, fiber: 12.0 },
  },
];

export const DEFAULT_SETTINGS = {
  language: "sv",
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
      language: parsed.language === "fi" ? "fi" : "sv",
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
    language: next.language === "fi" ? "fi" : "sv",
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
      recipes: Array.isArray(raw.recipes) ? raw.recipes : [],
    };
  } catch {
    return { meals: [], favorites: [], recipes: [] };
  }
}

function saveDeletedIds(obj) {
  localStorage.setItem(
    DELETED_KEY,
    JSON.stringify({
      meals: (obj.meals || []).slice(-300),
      favorites: (obj.favorites || []).slice(-100),
      recipes: (obj.recipes || []).slice(-100),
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
  if (localStorage.getItem(SEED_RECIPES_V2_KEY)) return;
  try {
    const del = getDeletedIds();
    const existing = await getRecipes();
    const existingMap = new Map(existing.map((r) => [r.id, r]));
    const metaKeys = [
      "imageUrl",
      "titleFi",
      "notesFi",
      "description",
      "descriptionFi",
      "healthPros",
      "healthProsFi",
      "healthCons",
      "healthConsFi",
    ];

    for (const starter of STARTER_RECIPES) {
      if (del.recipes.includes(starter.id)) continue;
      const prev = existingMap.get(starter.id);
      if (!prev) {
        await saveRecipe(starter, { preserveUpdatedAt: true });
      } else {
        let changed = false;
        const updated = { ...prev };
        for (const k of metaKeys) {
          if (!updated[k] && starter[k]) {
            updated[k] = starter[k];
            changed = true;
          }
        }
        if (changed) {
          await saveRecipe(updated, { preserveUpdatedAt: true });
        }
      }
    }
    localStorage.setItem(SEED_MAKARONI_KEY, "1");
    localStorage.setItem(SEED_RECIPES_V2_KEY, "1");
  } catch {
    // ignore seed errors on restricted storage
  }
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
    deletedMealIds: del.meals,
    deletedFavIds: del.favorites,
    deletedRecipeIds: del.recipes,
    targets: {
      rest: settings.restTargets,
      training: settings.trainingTargets,
    },
  };
}

export async function applySyncedState({ meals, favorites, recipes, dayModes, deletedMealIds, deletedFavIds, deletedRecipeIds, targets, syncedAt }) {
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
  });

  const cur = getSettings();
  saveSettings({
    ...cur,
    lastDriveSync: syncedAt || new Date().toISOString(),
    restTargets: targets?.rest || cur.restTargets,
    trainingTargets: targets?.training || cur.trainingTargets,
  });
}
