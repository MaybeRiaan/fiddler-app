import { placePart, connectLayout, legNode, type Placement, type Connectivity, type PlacementProblem } from '../src/breadboard.ts';
import { resolvePin, type PartDef } from '../src/parts.ts';
import type { ViewModel } from '../src/model.ts';

export interface SpecPart { ref: string; part: string; [key: string]: any }

export interface Wire { from: string; to: string; color?: string; index: number }

export interface Derived {
  parts: SpecPart[];
  board?: SpecPart;
  columns: number;
  hasLayout: boolean;
  placements: Map<string, Placement>;
  problems: PlacementProblem[];
  unplaced: string[];
  wires: Wire[];
  conn: Connectivity;
  /** Net name for each REF.PIN (canonical pin name). */
  pinNet: Map<string, string>;
  /** Nets each ref touches. */
  refNets: Map<string, Set<string>>;
  /** Breadboard nodes (strip/rail roots, or off-board pins) each net reaches through part legs. */
  netRoots: Map<string, Set<string>>;
  /** Canonical pin name for REF.PIN written with an alias, for wire ends like U1.TX. */
  resolve: (ref: string, pin: string) => string | undefined;
}

export function derive(model: ViewModel): Derived {
  const spec = model.spec ?? {};
  const board: SpecPart | undefined = spec.board?.ref && spec.board?.part ? spec.board : undefined;
  const parts: SpecPart[] = [
    ...(board ? [board] : []),
    ...(Array.isArray(spec.parts) ? spec.parts.filter((p: any) => p?.ref && p?.part) : []),
  ];
  const bb = spec.layout?.breadboard;
  const hasLayout = !!bb && typeof bb === 'object';
  const columns = model.defs[`breadboard-${bb?.board}`]?.breadboard?.columns ?? (bb?.board === 'half' ? 30 : 63);

  const placements = new Map<string, Placement>();
  const problems: PlacementProblem[] = [];
  const place: Record<string, any> = (hasLayout && bb.place) || {};
  for (const p of parts) {
    const def: PartDef | undefined = model.defs[p.part];
    const spot = place[p.ref];
    if (!def || (spot?.at === undefined && spot?.off === undefined)) continue;
    const result = placePart(p.ref, def, spot, columns);
    problems.push(...result.problems);
    if (result.placement) placements.set(p.ref, result.placement);
  }
  const unplaced = hasLayout ? parts.filter((p) => !placements.has(p.ref)).map((p) => p.ref) : [];

  const wires: Wire[] = (hasLayout && Array.isArray(bb.wires) ? bb.wires : [])
    .map((w: any, index: number) => ({ ...w, index }))
    .filter((w: Wire) => typeof w.from === 'string' && typeof w.to === 'string');
  const defOf = new Map(parts.map((p) => [p.ref, model.defs[p.part]]));
  const resolve = (ref: string, pin: string) => {
    const def = defOf.get(ref);
    return def && resolvePin(def, pin);
  };
  const conn = connectLayout(wires, placements.values(), resolve);

  const pinNet = new Map<string, string>();
  const refNets = new Map<string, Set<string>>();
  for (const net of model.nets) {
    for (const { ref, pin } of net.pins) {
      pinNet.set(`${ref}.${pin}`, net.name);
      if (!refNets.has(ref)) refNets.set(ref, new Set());
      refNets.get(ref)!.add(net.name);
    }
  }

  const netRoots = new Map<string, Set<string>>();
  for (const placement of placements.values()) {
    for (const leg of placement.legs) {
      const net = pinNet.get(`${placement.ref}.${leg.pin}`);
      const node = legNode(placement, leg);
      const root = node && conn.find(node);
      if (!net || !root) continue;
      if (!netRoots.has(net)) netRoots.set(net, new Set());
      netRoots.get(net)!.add(root);
    }
  }

  return { parts, board, columns, hasLayout, placements, problems, unplaced, wires, conn, pinNet, refNets, netRoots, resolve };
}

/** What is lit up right now: a set of nets, plus the part being pointed at. */
export interface Focus { nets: Set<string>; ref?: string }

export function focusRoots(d: Derived, focus: Focus | null): Set<string> {
  const roots = new Set<string>();
  if (!focus) return roots;
  for (const net of focus.nets) for (const r of d.netRoots.get(net) ?? []) roots.add(r);
  return roots;
}

// ---- Resistor colour bands ----

const BAND_COLORS = ['#1b1b1b', '#7a4a1c', '#d33a2c', '#ef8a1a', '#f2d22e', '#3d9a3d', '#2f5fd0', '#8a4fc2', '#8c8c8c', '#f4f4f4'];
const BAND_NAMES = ['black', 'brown', 'red', 'orange', 'yellow', 'green', 'blue', 'violet', 'grey', 'white'];
const GOLD = '#c9a43a';
const SILVER = '#b8bcc4';

/** Four-band colours (two digits, multiplier, 5% gold) for a resistance in ohms. */
export function resistorBands(ohms: number | undefined): string[] {
  if (ohms === undefined || !(ohms > 0)) return [];
  let exp = Math.floor(Math.log10(ohms)) - 1;
  let digits = Math.round(ohms / 10 ** exp);
  if (digits >= 100) { digits = Math.round(digits / 10); exp += 1; }
  if (exp < -2 || exp > 9) return [];
  const mult = exp === -1 ? GOLD : exp === -2 ? SILVER : BAND_COLORS[exp];
  return [BAND_COLORS[Math.floor(digits / 10)], BAND_COLORS[digits % 10], mult, GOLD];
}

/** Names for the colours resistorBands returns, for captions. */
export function bandName(color: string): string {
  const i = BAND_COLORS.indexOf(color);
  return i >= 0 ? BAND_NAMES[i] : color === GOLD ? 'gold' : color === SILVER ? 'silver' : color;
}

// ---- Wire kinds, for the canvas filter ----

export type WireKind = 'ground' | 'power' | 'signal' | 'bus' | 'jumper' | 'loose';

export const WIRE_KINDS: { id: WireKind; label: string; title: string }[] = [
  { id: 'ground', label: 'Ground', title: 'Wires on GND' },
  { id: 'power', label: 'Power', title: 'Wires on 3V3 or 5V' },
  { id: 'signal', label: 'Signal', title: 'GPIO and other signal nets' },
  { id: 'bus', label: 'Bus', title: 'I2C and SPI lines (SDA, SCL, MOSI, MISO, SCK, CS)' },
  { id: 'jumper', label: 'Pin jumpers', title: 'Dupont leads clipped onto a pin of a part beside the board' },
  { id: 'loose', label: 'Loose', title: 'Wires that reach no net' },
];

const BUS_PINS = /^(SDA|SCL|MOSI|MISO|SCK|SCLK|CS|SS|CIPO|COPI)$/;

/**
 * What each wire carries, by the nets its strip or pin reaches. A wire can be several kinds at
 * once (a jumper carrying ground is both `jumper` and `ground`).
 */
export function wireKinds(model: ViewModel, d: Derived): Map<number, Set<WireKind>> {
  const busNets = new Set(model.nets.filter((n) => n.pins.some((p) => BUS_PINS.test(p.pin))).map((n) => n.name));
  const out = new Map<number, Set<WireKind>>();
  for (const w of d.wires) {
    const kinds = new Set<WireKind>();
    const root = d.conn.ofEnd(w.from);
    const nets = [...d.netRoots].filter(([, roots]) => root && roots.has(root)).map(([net]) => net);
    for (const net of nets) {
      if (net === 'GND') kinds.add('ground');
      else if (net === '3V3' || net === '5V') kinds.add('power');
      else if (busNets.has(net)) kinds.add('bus');
      else kinds.add('signal');
    }
    if (!nets.length) kinds.add('loose');
    if ([w.from, w.to].some((e) => /\./.test(e))) kinds.add('jumper');
    out.set(w.index, kinds);
  }
  return out;
}
