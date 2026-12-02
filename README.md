# MacroScale

Privat mobilapp (PWA utan byggsteg) för iPhone och webben som loggar måltider och makron via streckkod, AI-analys av våg-/tallriksbilder, fritext samt egna storkoksrecept. All data lagras lokalt i `IndexedDB` / `localStorage` och kan synkas mellan enheter via en egen JSON-fil på Google Drive (`macroscale_sync.json`).

## Filstruktur

- `index.html` – Appens UI-struktur, flikar (`Idag`, `Vecka`, `Logga`, `Recept`, `Inställn.`) och modaler
- `styles.css` – Designsystem med automatiskt ljust/mörkt tema (`Auto` / `Ljust` / `Mörkt`) och färgkodade måltidstyper
- `app.js` – Applikationslogik, rendering, händelsehantering, svep-borttagning och beräknad recept-Nutri-Score
- `db.js` – `IndexedDB` (`meals`, `favorites`, `recipes`, `dayModes`) samt inställningar, idé-/buggfeedback och saniterad fellogg
- `driveSync.js` – Tvåvägssynk mot användarens privata Google Drive via OAuth-popup (`macroscale_sync.json`)
- `gemini.js` – Direktklient mot Google Gemini (`generateContent`) för våg-/tallriksanalys och texttolkning
- `barcode.js` – Kameraskanning med Quagga2 + produktuppslag via Open Food Facts v2 inkl. Nutri-Score
- `i18n.js` – Tvåspråkigt gränssnitt (`sv` / `fi`)
- `sw.js` & `manifest.json` – Offline-cache (`CACHE_NAME`) och PWA-ikoner i `icons/`

## Google Drive-synk (`macroscale_sync.json`)

Appen skapar och uppdaterar `macroscale_sync.json` i användarens Google Drive med:
- `userName`, `userNameUpdatedAt`, `targets` (vilodag / träningsdag) och `dayModes`
- `meals`, `favorites`, `recipes` (inkl. bilder/metadata) och raderade ID:n för säker sammanslagning
- `feedbackItems` (idéer/buggar med `status: "open" | "done"`) och `errorLog` (saniterad utan nycklar eller tokens)

## Drift & uppdatering

- **GitHub Pages (`danskug/macroscale`):** Publiceras direkt från `main` / `/(root)` utan byggsteg.
- **PWA-cache:** Öka `CACHE_NAME` i `sw.js` och versionsnumret i `index.html` vid varje release, och tryck **Uppdatera & ladda om appen** under **Inställn.** i telefonen.
- **Säkerhet:** API-nycklar och OAuth Client ID anges enbart i appen lokalt på enheten och committas aldrig till git.
