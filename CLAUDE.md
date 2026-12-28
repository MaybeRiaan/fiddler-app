# fiddler

ESP32 layout and BOM designer driven by a `build.yaml` spec.

## Decisions (Oct 2026)

- Spec format is YAML; the schema is `schema/build.schema.json`.
- One TypeScript package (Node ≥ 22.18 runs the `.ts` files directly, no build step); the CLI and the later viewer share it.
- Claude proposes breadboard placement. `layout` has one section per mode: `breadboard` (bench testing) and `perfboard` (final builds, reserved for later).
- Both classic DevKits are supported as separate ids: `esp32-devkitc` (38-pin V4) and `esp32-doit-devkit-v1` (30-pin). Board pin orders are `verified: false` until checked against a real board or datasheet.
- Desktop app (2026-10-15): a Tauri 2 shell in `src-tauri/` around the same App/fiddler.html, for Windows and Mac. Builds are unsigned for now.
- Roadmap: Phase 1 spec + validator (done) → Phase 2 read-only web viewer (done) → Phase 3 interactive editing + design rules + breadboard-vs-nets check (done) → Phase 4 inventory-first BOM (done: `proto bom` and the viewer's BOM tab).
- The viewer draws parts itself in SVG on a 0.1" hole grid instead of using wokwi-elements (no breadboard or S3 board there, and its pin positions are in pixels).
- The viewer's canvas works like an infinite whiteboard: scroll pans, Ctrl/⌘+scroll or pinch zooms at the cursor, middle-drag / Space-drag / hand tool (H) pans, Shift+1 fits, Shift+2 or double-click zooms to the selection, and the view is remembered per project. It uses the Console design system: graphite, raised panels, recessed wells, white for selection, amber only for the main action.
- Board pin orders for the S3 DevKitC-1 and the DOIT 30-pin are verified against the user's own boards (2026-10-14). The 38-pin DevKitC is not owned and stays unverified. All `header_spacing` values (S3 10, DevKitC 10, DOIT 9) are still unverified.
- The OLED in stock is VCC-first, so it is its own part id, `ssd1306-vcc`; plain `ssd1306` is GND-first.

## This repo is public

- Never commit Wi-Fi names or passwords, API keys, tokens, IP or MAC addresses of real devices, personal folder paths, or anything about a workplace, client or home address. This covers photos too: cover labels that show MAC addresses, serial numbers or QR codes, and strip EXIF.
- Firmware reads its credentials from a `secrets.h` next to it. That file is git-ignored; commit a `secrets.example.h` with empty strings instead.
- `scripts/check-secrets.js` blocks the common cases: `npm run check:leaks` scans every tracked file, and the pre-commit hook in `.githooks/` scans what is staged (`npm install` switches the hook on). The `checks` workflow repeats the scan after a push. It is a safety net, not proof: read the diff as well. If a real secret is ever pushed, change it straight away; deleting the file does not remove it from history.
- A false alarm on one line can be allowed with a `secrets-ok` comment on that line.

## Layout

- `App/fiddler.html` — the app, one self-contained file that is committed so using it needs no build. The user opens it from disk in Chrome or Edge and picks this folder once; the app then reads and writes the YAML straight on disk (File System Access API, `viewer/workspace.ts`) and polls every 1.5 s, so Claude's edits to any file here appear in it within a couple of seconds. No server. Other browsers (Brave too, by default) get a read-only view of a folder; the desktop app (`src-tauri/`) and the web app (`viewer/github.ts`), both below, can write from any of them.
- `projects/<name>/` — one folder per project: `build.yaml`, plus that project's firmware code next to it (e.g. a PlatformIO or Arduino project in the same folder). The app lists every `projects/*` folder that has a `build.yaml` on its Projects page, and its New project form writes the starter spec from `src/new-project.ts` (board anchored at j2, which fits every board; empty `parts`, `nets` and `wires`). A project Claude creates by writing `projects/<name>/build.yaml` shows up there on its own.
- `inventory/inventory.yaml` and `inventory/photos/` — stock and its reference photos.
- `parts/<id>/part.yaml` — parts library. After adding or changing a part, run `npm run catalogue`.
- `src/` — checker (`check.ts`), breadboard geometry (`breadboard.ts`, shared with the viewer), library loader, CLI, `proto view` server, layout edits (`edit.ts`: the viewer's drags are spliced into `build.yaml` line by line so comments survive). `test/` — `npm test`; also run `npm run typecheck`.
- `viewer/` — Preact app; `npm run build` bundles it into `App/fiddler.html` (rebuild and commit it after changing `viewer/` or the shared `src/` files). The app builds its model in the browser with `src/view-model.ts`; `src/model.ts` is only the Node wrapper. Files under `src/` that the app imports must stay free of Node imports. `viewer/source.ts` picks where the model comes from: the folder (normal), `proto view` (when served over http and `/api/model` answers), or an embedded snapshot.
- `viewer/github.ts` — the web app at https://mayberiaan.github.io/fiddler-app/ (2026-12-28), made so Fiddler runs on an iPad, where no browser can open a folder. The same App/fiddler.html, when its address is `<owner>.github.io/<repo>/`, uses the GitHub repo as its folder: public reads, and saves as commits with the owner's token (kept in that browser's localStorage, sent only to api.github.com). Edits apply at once and are committed after a 2.5 s pause, one commit per file; unsaved ones are mirrored to localStorage. If a file also changed on GitHub, the GitHub version wins and the app's is committed beside it as `<name>.conflict-<time>.yaml`: when you see one, merge it and delete it. So pull before working on `projects/` or `inventory/`, and push afterwards, or the iPad will not see it. `.github/workflows/pages.yml` publishes when `App/fiddler.html` changes. Test locally by serving `App/` on localhost with `?github=owner/repo`.
- Touch (`board.tsx`): one finger pans, a tap selects, a selected part drags, holding a free hole for 320 ms starts a wire, two fingers pinch and pan. A pen or mouse works as on the desktop. Hover handlers ignore touch.
- Parts can sit beside the breadboard (`place: { U1: { off: [x, y] } }`) and wires can end on a pin (`U1.GPIO4`); moving a part on or off the board in the viewer carries its wires along.
- Tests read frozen copies of the example projects in `test/fixtures/`, so editing `projects/` in the viewer never breaks them.
- Editing works in the folder app and under `proto view` (exports are read-only). Both keep undo/redo for their own edits and refuse an edit if the file changed since the page loaded. `proto view` is kept as a fallback and for exports.
- Check the viewer visually: `proto view <spec> --export <scratch>.html`, then screenshot with headless Chrome (`--screenshot`, append `#net=NAME` to pin a net). Don't screenshot the live server: its event stream keeps the page loading forever.
- `inventory/inventory.yaml` — real stock since 2026-10-14, one entry per line, sorted into logical bins A-M (named in the header; the app reads the names from there). `inventory/photos/` holds the reference photos (resized to 1400 px), named by each entry's `photo`. Parts checked against a photo carry `reference:` in their part.yaml.
- The viewer has two pages: Design (the breadboard) and Shelf (`?shelf` opens it). The Shelf draws each part from the library (`PartPreview` in board.tsx) or shows its photo, and its −/+ steppers write `qty` back to the file (`src/inventory-edit.ts` splices one value so comments survive). Quantity helpers are in `src/qty.ts` so the viewer bundle stays free of the yaml library.
- `proto view <spec> --export out.html --photos` puts the photos inside the snapshot (about 11 MB); without `--photos` a snapshot's shelf has drawings only.
- Sessions run on native Windows: `npm run build`, `npm test` and `npm run typecheck` work directly. (From WSL the app build needs `cmd.exe /c "cd /d <repo path on Windows> && npx vite build"`, since node_modules has the win32 rolldown binding.) Headless Chrome cannot give a page a folder, so the folder layer is tested with an in-memory folder (`test/workspace.test.ts`).
- `src-tauri/` — the desktop app. It loads App/fiddler.html and gives it the folder through six Rust commands in `src/lib.rs` (pick_folder, open_folder, stat, read, list, write; paths stay inside the picked folder, and writes go through a temp file and a rename). `viewer/desktop.ts` is the page side: it calls Tauri's `window.__TAURI__` global, so the page has no Tauri dependency and still runs in a browser. The folder path is kept in localStorage and reopened at launch. `npm run desktop` runs it (Rust from rustup, MSVC toolchain); `npm run desktop:build` makes the Windows installers. `.github/workflows/desktop.yml` builds Windows installers and a universal Mac .dmg on a `v*` tag (into a draft release) or by hand from the Actions tab (as run downloads). Icon source: `src-tauri/icons/icon.svg`; regenerate with `npx tauri icon src-tauri/icons/icon.svg`, then delete the android/ and ios/ folders it makes. Fonts still come from Google Fonts, so offline the app falls back to system fonts.
- Writing a `build.yaml`: follow the `proto-spec` skill (`.claude/skills/proto-spec/`).

## Designing circuits

Design from `inventory/inventory.yaml` first (open questions: the RGB LED's common leg, the 3.5in TFT's driver, the LED disc's 12V and wire colours; jumper wires are always in stock); suggest buying only what no owned part (or acceptable substitute) covers. `proto bom <spec>` shows what comes from which bin and what's left to buy (`--inventory FILE` for another stock list). Entries with `placeholder: true` are format examples, not stock — never count them as owned.

## Adding to inventory/inventory.yaml

Intake comes in rounds: photos of a drawer/bag/box, pasted supplier invoices or order emails, or a typed list. After each round, show the drafted entries as a table (part, details, qty, bin, confidence), ask only about low-confidence ones, then write them to the file and commit.

- **Part ids** — use these where they fit: esp32-devkitc (38-pin), esp32-doit-devkit-v1 (30-pin), esp32-s3-devkitc-1, breadboard-full, breadboard-half, jumper, resistor, capacitor-ceramic, capacitor-electrolytic, led, led-rgb, pushbutton, slide-switch, potentiometer, ldr, buzzer, dht22, hc-sr04, ssd1306, ws2812, sg90, relay-module. Otherwise make a lowercase-hyphenated id from the common name or chip number (bme280, mpu6050, tp4056) and add `new: true`.
- **Kits and assortments** are one entry with `kit:` and a `range`, not one line per value.
- **qty** — exact number, `"~N"` or `some`. Ask for exact counts only for boards, modules, sensors and displays.
- **Wiring properties** — always record what affects wiring: `i2c` (quoted, e.g. `"0x3C"`), `voltage` (3.3V/5V), `common` (anode/cathode), buzzer `type` (active/passive), `leds` on strips, `connector`, relay `trigger`.
- **note** — damaged, untested, or "came with a kit, never used". Quote notes that contain commas or colons.
- **Photos** — read markings, colour bands and silkscreen. If something can't be identified, describe it and ask; never guess a chip number.
- **Invoices** — take part, qty and supplier (`supplier:`). Skip shipping lines and tools unless told otherwise.
- **Merge duplicates** — same part + same key properties = one entry with the quantities added.
- **Replace placeholders** — when real entries cover a kind of part, delete the matching placeholder entries.
- **Bins** — the scheme is in the header of `inventory.yaml`; use `unsorted` for parts not yet in a bin.
- **"done for now"** — output the full inventory.yaml and a short list of anything flagged uncertain.

Format: a YAML list, one flow mapping per line where it fits.
