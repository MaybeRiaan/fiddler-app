# fiddler

Plan ESP32 builds as a `build.yaml` spec (parts, nets, breadboard layout), check them, see and refine them in a designer, and match them against the parts you own.

## Use the app

Open `App/fiddler.html` in Chrome or Edge, click **Open the Fiddler folder** and pick this folder. That's all: no server, no build. The browser asks for permission to edit the folder once, and again after a restart (one click on **Reopen**). Brave has folder access switched off by default; use the web version below there.

**On an iPad, or any browser:** open https://mayberiaan.github.io/fiddler-app/. It reads this repo, so anyone can look around; saving needs a GitHub token (tap **Sign in to edit**, which explains how to make one). Changes are committed here a few seconds after you make them. Tap a part to select it and drag to move it, hold a hole and drag to draw a wire, pinch to zoom.

Or use the desktop app for Windows and Mac: installers come from the repo's Releases (built by `.github/workflows/desktop.yml`), or run it from source with `npm run desktop` (needs Rust from rustup.rs). It works the same, picks the folder once and reopens it by itself.

- **Projects** lists every project in `projects/`. **New project** asks for a name, what it does and a board, then writes `projects/<name>/build.yaml` (the board on a breadboard) and opens it. Click a card to open a project; the × next to its name closes it.
- **Design** shows the open project's breadboard, pin map, nets, BOM and check results. Drag parts and wires to change the layout; edits save to its `build.yaml`.
- **Shelf** lists everything in `inventory/inventory.yaml` by bin, drawn from the parts library or shown from its photo, with −/+ buttons that change the quantities in the file.

The app watches the folder, so changes Claude Code makes to any spec, the inventory or the parts library show up within a couple of seconds. Hover a part or net to trace it; click to pin it (kept in the URL: `#net=GND`, `#ref=R1`). Other browsers can open the folder read-only.

## Folder

| Path | What |
| --- | --- |
| `App/fiddler.html` | The app, one self-contained file |
| `src-tauri/` | The desktop app: a Tauri shell around `App/fiddler.html` |
| `projects/<name>/` | One project: its `build.yaml`, and its firmware code alongside |
| `inventory/inventory.yaml` | Parts on hand, by bin; edited by hand, by Claude, or from the Shelf |
| `inventory/photos/` | Reference photos of the stock, named by each entry's `photo` |
| `parts/*/part.yaml` | Parts library: pins, legs, footprints, aliases, properties, GPIO constraints |
| `schema/build.schema.json` | Spec schema (VS Code autocomplete via the `$schema` comment) |
| `.claude/skills/proto-spec/` | Rules Claude follows when writing a spec, plus the generated catalogue |
| `src/`, `viewer/`, `test/` | The checker, BOM and CLI; the app's source; tests |

## Command line

Needs Node 22.18 or newer (`npm install`, then optionally `npm link` to put `proto` on your PATH).

```sh
proto check projects/night-light/build.yaml   # or: npm run proto -- check <file>
proto bom projects/night-light/build.yaml     # what comes from which bin, what's left to buy
proto view <file> --export out.html --photos  # standalone read-only snapshot, e.g. to share
proto view projects/night-light/build.yaml    # the old way: the app served by a local server
proto parts                                   # list part ids
npm run build                                 # rebuild App/fiddler.html after changing viewer/
npm run desktop                               # run the desktop app; desktop:build makes installers
npm run catalogue                             # regenerate the skill's parts catalogue
npm test && npm run typecheck
```

Check output is one line per issue, `file:line  CODE SUBJECT: message`; `E` codes fail the check, `W` codes are warnings.
