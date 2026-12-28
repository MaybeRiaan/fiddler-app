---
name: proto-spec
description: Write or revise an ESP32 project's build.yaml (parts, nets, breadboard layout) and validate it with `proto check`. Use when planning an ESP32 circuit, turning a settled idea into a spec, or changing an existing build.yaml.
---

# Writing build.yaml

A `build.yaml` describes one ESP32 project: which parts, how their pins connect, and where they sit on a breadboard. Claude owns `parts` and `nets`; the user owns `layout` (they drag things in the designer). The file lives at `projects/<project>/build.yaml`.

Valid part ids, their pin names and the check codes are in [catalogue.md](catalogue.md). Use only those ids.

## Workflow

1. **Stay in conversation until the idea is settled.** Agree on what it does, which board, and the main parts. Check `inventory/inventory.yaml` and prefer parts the user owns; skip entries with `placeholder: true`.
2. **Write the spec** to `projects/<project>/build.yaml`, starting with `# yaml-language-server: $schema=../../schema/build.schema.json`.
3. **Run `proto check projects/<project>/build.yaml`** (or `node bin/proto.js check …` from the repo root). Fix every error and re-run until it passes. Fix warnings unless there's a reason not to, and say what that reason is.
4. **Check stock:** `proto bom projects/<project>/build.yaml` matches the spec against `inventory/inventory.yaml`: `have` (in stock, with the bin), `swap` (a stand-in your `accept` allows, an alternative part, or a near kit value), `some` (not enough) and `BUY`. If something is to buy, look for an owned part that would do instead, widen `accept` where another value genuinely works, and re-run. Only what's still `BUY` goes on the shopping list.
5. **Show it:** the user has `App/fiddler.html` open on this folder; it picks up the new or changed spec within a couple of seconds (a new project appears in its project list). Firmware for the project goes in the same `projects/<project>/` folder. To show it inside a chat, run `proto view <file> --export <out>.html` (add `--photos` for the shelf photos) and publish that file as an artifact.
6. **Report** the parts list (what comes from which bin, and what to buy) and anything the user must confirm (e.g. W008 unverified board pins).

## Structure

```yaml
# yaml-language-server: $schema=../../schema/build.schema.json
spec: 1
project: night-light                         # lowercase-hyphenated
description: Warm LED dimmed by a pot, toggled by a button.
board: { ref: U1, part: esp32-s3-devkitc-1 }

parts:
  - { ref: R1, part: resistor, value: 220R, accept: 150R-470R }   # why this value
  - { ref: D1, part: led, color: warm-white }

nets:
  - { name: LED_DRIVE, pins: [U1.GPIO4, R1.1] }
  - { name: LED_A,     pins: [R1.2, D1.A] }
  - { name: BTN,       pins: [U1.GPIO5, SW1.1], pull: internal-up }
  - { name: GND,       pins: [U1.GND, D1.K, SW1.2] }

layout:
  breadboard:
    board: full                               # full (63 columns) or half (30)
    place:
      U1: { at: i1 }                          # boards: one anchor hole (pin 1)
      R1: { at: [g30, g34] }                  # one hole per leg, in leg order
      SW1: { at: e40 }                        # or one anchor hole, using the part's footprint
      U2: { off: [-12, 4] }                   # or beside the breadboard: pin 1 at [x, y] in 0.1" steps
    wires:
      - { from: j20, to: f30, color: yellow }
      - { from: j35, to: bottom-, color: black }
      - { from: U2.DATA, to: j22, color: white } # a jumper clipped onto a pin of a part beside the board
  # perfboard: reserved for final builds; leave it out for now
```

## Rules

- **Refs:** R resistor, C capacitor, D LED, SW switch/button, RV potentiometer, U board/IC/module, J connector. Number from 1 per prefix.
- **Pins** are `REF.PIN` with the pin names from the catalogue. Board aliases (TX, RX, EN, VP…) are accepted, but prefer `GPIOn`.
- **One net per electrical node.** A pin appears in exactly one net. If two nets share a pin, merge them.
- **Power nets are always named `GND`, `3V3` and `5V`**, and each must include the board's pin (`U1.GND`, `U1.3V3`, `U1.5V` or `U1.VIN`).
- **Signal net names** are UPPER_SNAKE and say what the net does (LED_DRIVE, BTN, DIM), not which pin it is.
- **Every required pin is on a net.** Pot ends are optional; everything else on simple parts is required.
- **Buttons** need `pull: internal-up` (or internal-down) on their net, or an external resistor.
- **Values:** resistances as `220R`, `4k7`, `10k`, `1M`. Give `accept` a range wherever another value would work, with a comment saying why, so the BOM can use what the user owns.
- **Alternatives:** `accept: [bme280, sht31]` lists part ids that could replace a part.
- **Placement:** give either one anchor hole (the first leg sits there and the rest follow the part's footprint; add `rotate: 90/180/270` to turn it) or one hole per leg in the catalogue's leg order. Every leg must land in a hole: E035 means a leg fell in the centre gap or off the edge.
- **Boards** are anchored at pin 1 of their first header, with pins running toward higher columns and the second header `header_spacing` rows toward row a. Spacing is 10 for the S3 and DevKitC (anchor on row i or j) and 9 for the DOIT (row i or j, the other header lands on b or a). The board covers every row between its headers, so only the outer rows beside each header are free: route connections from there.
- **Buttons** straddle the centre gap: anchor on row e, and the legs land on e/f two columns apart (each column is one pin).
- **Beside the board:** `off: [x, y]` puts a part next to the breadboard instead of in it, with pin 1 at x columns right of hole a1 (negative = left) and y rows below row a (0.1" steps; the breadboard itself spans about x −2…64, y −5…16 on a full board and must stay clear: E038). Reach its pins with wire ends written `REF.PIN`, one jumper per pin (Dupont female-to-male). Use it when a wide dev board would cover most of the breadboard (the 38-pin DevKitC, the S3), or for modules with header pins; a board 26 columns left of a1 on row i is `off: [-26, 10]`. A part is either in holes or beside the board, never both, and `REF.PIN` wire ends only work on parts beside it (E036): a part in the breadboard is reached through a hole in its strip.
- **Holes:** terminal holes are `a1`–`j63` (rows a–e and f–j are each joined per column; the centre gap separates them). Rails are `top+`, `top-`, `bottom+`, `bottom-`, optionally at a column (`top-@12`).
- **Pin safety** (`proto check` catches most of this as E040–E045 and W020–W022; design for it up front anyway): classic ESP32 GPIO 34–39 are input-only and have no internal pulls; never use flash pins (classic 6–11, S3 26–32, plus 33–37 on octal-PSRAM S3 modules, which the check does not catch); avoid strapping pins (classic 0, 2, 5, 12, 15; S3 0, 3, 45, 46); never feed 5 V into a GPIO; put a resistor in series with every LED; power 5 V parts from 5V; give I2C devices on one bus different addresses; use ADC1 pins for analog reads when Wi-Fi is on (not checked).

## Revising an existing spec

- Edit `parts` and `nets` as needed.
- **Never change `layout` entries for parts that didn't change.** The user arranged them by hand. Add layout entries only for new parts, and remove entries only for deleted parts.
- Re-run `proto check` after every change.

## Reading check output

Each line is `file:line  CODE SUBJECT: message`, e.g. `build.yaml:15  E012 D1.K: pin not on any net`. `E` codes are errors (the check fails); `W` codes are warnings. The full table is at the end of [catalogue.md](catalogue.md).
