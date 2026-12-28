import { Ajv, type ErrorObject } from 'ajv';
import { LineCounter, parseDocument, isNode } from 'yaml';
import { resolvePin, type Library, type PartDef, type PowerRole } from './parts.ts';
import schema from '../schema/build.schema.json' with { type: 'json' };
import { parseResistance, parseResistanceRange, parseCapacitance } from './values.ts';
import { placePart, connectLayout, legNode, type Placement } from './breadboard.ts';
import { parseHole, parseEnd, holeInRange } from './holes.ts';

export type Level = 'error' | 'warning';

export interface Issue {
  code: string;
  level: Level;
  /** What the issue is about: a pin (R1.2), ref (R1), net (GND) or path. */
  subject: string;
  message: string;
  line?: number;
}

/** Every code the checker can emit. The skill quotes this table, so keep it in sync. */
export const CODES: Record<string, { level: Level; summary: string }> = {
  E001: { level: 'error', summary: 'File is not valid YAML' },
  E002: { level: 'error', summary: 'Does not match the build.yaml schema' },
  E010: { level: 'error', summary: 'Unknown part id' },
  E011: { level: 'error', summary: 'Duplicate ref' },
  E012: { level: 'error', summary: 'Required pin not on any net' },
  E013: { level: 'error', summary: 'Pin does not exist on that part' },
  E014: { level: 'error', summary: 'Pin is on more than one net' },
  E015: { level: 'error', summary: 'Net uses a ref that is not in board or parts' },
  E018: { level: 'error', summary: 'Duplicate net name' },
  E019: { level: 'error', summary: 'Board power pin on a net not named GND, 3V3 or 5V' },
  E020: { level: 'error', summary: 'Breadboards go in layout, not parts' },
  E021: { level: 'error', summary: 'board must be a dev board part' },
  E022: { level: 'error', summary: 'Required property missing' },
  E023: { level: 'error', summary: 'Invalid property value' },
  E024: { level: 'error', summary: 'Invalid accept range' },
  E030: { level: 'error', summary: 'Layout places a ref that is not in board or parts' },
  E032: { level: 'error', summary: 'Hole is off the breadboard' },
  E033: { level: 'error', summary: 'Wrong number of holes for the part' },
  E034: { level: 'error', summary: 'Two legs or wire ends in one hole' },
  E035: { level: 'error', summary: 'Part legs miss the breadboard (centre gap or edge)' },
  E036: { level: 'error', summary: 'Wire clipped onto a pin of a part that sits in the breadboard' },
  E037: { level: 'error', summary: 'Wire end names an unknown part or pin' },
  E038: { level: 'error', summary: 'Off-board part overlaps the breadboard' },
  E040: { level: 'error', summary: '5 V output wired straight into a GPIO' },
  E041: { level: 'error', summary: 'GPIO is wired to the flash chip' },
  E042: { level: 'error', summary: 'Input-only GPIO wired to a pin it must drive' },
  E043: { level: 'error', summary: 'Internal pull on a GPIO that has none' },
  E044: { level: 'error', summary: 'Two I2C devices share an address on one bus' },
  E045: { level: 'error', summary: '3.3 V-only part on the 5V net' },
  E050: { level: 'error', summary: 'Net is split on the breadboard' },
  E051: { level: 'error', summary: 'Two nets are shorted on the breadboard' },
  W001: { level: 'warning', summary: 'Ref prefix does not match the part type' },
  W002: { level: 'warning', summary: 'Unknown property for this part' },
  W003: { level: 'warning', summary: 'Value is outside its own accept range' },
  W005: { level: 'warning', summary: 'Pin listed twice in one net' },
  W006: { level: 'warning', summary: 'Net has only one pin' },
  W007: { level: 'warning', summary: 'Power net does not reach the board' },
  W008: { level: 'warning', summary: 'Board pin order not yet verified against the datasheet' },
  W010: { level: 'warning', summary: 'Part not placed on the breadboard' },
  W011: { level: 'warning', summary: 'Wire starts and ends in the same hole' },
  W020: { level: 'warning', summary: 'Strapping pin in use' },
  W021: { level: 'warning', summary: 'LED driven from a GPIO with no series resistor' },
  W022: { level: 'warning', summary: '5 V part powered from 3V3' },
  W050: { level: 'warning', summary: 'Unused leg sits in a strip that carries a net' },
  W051: { level: 'warning', summary: 'Wire connects no part legs' },
};

const RESERVED_PART_KEYS = new Set(['ref', 'part', 'accept', 'note']);
const POWER_NET: Record<PowerRole, string> = { gnd: 'GND', 'out-3v3': '3V3', 'in-out-5v': '5V' };

let validateSchema: ReturnType<Ajv['compile']> | undefined;
function schemaValidator() {
  if (!validateSchema) {
    validateSchema = new Ajv({ allErrors: true, strict: false, verbose: true }).compile(schema);
  }
  return validateSchema;
}

interface Placed { ref: string; partId: string; def?: PartDef; path: (string | number)[] }

export function checkSpec(text: string, lib: Library): Issue[] {
  const issues: Issue[] = [];
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, prettyErrors: false });

  const lineOf = (path: (string | number)[]): number | undefined => {
    // Walk up until a node exists, so a missing key still points at its parent.
    for (let p = path; ; p = p.slice(0, -1)) {
      const node = p.length ? doc.getIn(p, true) : doc.contents;
      if (isNode(node) && node.range) return lineCounter.linePos(node.range[0]).line;
      if (!p.length) return undefined;
    }
  };
  const add = (code: string, subject: string, message: string, path: (string | number)[] = []) => {
    issues.push({ code, level: CODES[code].level, subject, message, line: lineOf(path) });
  };

  if (doc.errors.length) {
    for (const err of doc.errors) {
      issues.push({ code: 'E001', level: 'error', subject: 'yaml', message: err.message.split('\n')[0], line: err.linePos?.[0].line });
    }
    return issues;
  }

  const spec = doc.toJS();
  const validate = schemaValidator();
  if (!validate(spec)) {
    for (const err of validate.errors ?? []) schemaIssue(err, add);
    return sortIssues(dedupe(issues));
  }

  // Parts, including the board
  const placed = new Map<string, Placed>();
  const all: Placed[] = [
    { ref: spec.board.ref, partId: spec.board.part, path: ['board'] },
    ...(spec.parts ?? []).map((p: any, i: number) => ({ ref: p.ref, partId: p.part, path: ['parts', i] })),
  ];
  for (const p of all) {
    p.def = lib.get(p.partId);
    if (placed.has(p.ref)) add('E011', p.ref, `ref ${p.ref} is used more than once`, [...p.path, 'ref']);
    else placed.set(p.ref, p);
    if (!p.def) {
      add('E010', p.ref, `unknown part "${p.partId}"; see the parts catalogue`, [...p.path, 'part']);
      continue;
    }
    if (p.def.category === 'breadboard') {
      add('E020', p.ref, `${p.partId} is a breadboard; set layout.breadboard.board instead`, [...p.path, 'part']);
    }
    if (p.path[0] === 'board' && p.def.category !== 'board') {
      add('E021', p.ref, `"${p.partId}" is not a dev board`, [...p.path, 'part']);
    }
    const prefix = /^[A-Z]+/.exec(p.ref)![0];
    if (p.def.refPrefix && prefix !== p.def.refPrefix) {
      add('W001', p.ref, `${p.def.name} refs normally start with ${p.def.refPrefix}`, [...p.path, 'ref']);
    }
    if (p.path[0] === 'board' && !p.def.verified) {
      add('W008', p.ref, `${p.def.name} pin order is unverified; check pins against the board before building`, [...p.path, 'part']);
    }
    if (p.path[0] === 'parts') checkProps(spec.parts[p.path[1] as number], p, add);
  }

  // Nets
  const netOfPin = new Map<string, string>();
  const members = new Map<number, Member[]>();
  const netNames = new Set<string>();
  for (const [i, net] of (spec.nets as any[]).entries()) {
    const netPath = ['nets', i];
    if (netNames.has(net.name)) add('E018', net.name, `net ${net.name} is defined more than once`, [...netPath, 'name']);
    netNames.add(net.name);
    const seen = new Set<string>();
    for (const [j, pinRef] of (net.pins as string[]).entries()) {
      const pinPath = [...netPath, 'pins', j];
      const [ref, pinName] = splitPinRef(pinRef);
      const p = placed.get(ref);
      if (!p) { add('E015', pinRef, `no part with ref ${ref}`, pinPath); continue; }
      if (!p.def) continue; // already reported as E010
      const pin = resolvePin(p.def, pinName);
      if (pin === undefined) {
        add('E013', pinRef, `${p.def.name} has no pin "${pinName}" (pins: ${p.def.pins.join(', ')})`, pinPath);
        continue;
      }
      const key = `${ref}.${pin}`;
      if (seen.has(key)) { add('W005', pinRef, `listed twice in net ${net.name}`, pinPath); continue; }
      seen.add(key);
      const other = netOfPin.get(key);
      if (other !== undefined) {
        add('E014', pinRef, `already on net ${other}; one net per electrical node, so merge them`, pinPath);
        continue;
      }
      netOfPin.set(key, net.name);
      if (!members.has(i)) members.set(i, []);
      members.get(i)!.push({ p, pin, path: pinPath });
      const role = p.def.power[pin];
      if (role && p.path[0] === 'board' && net.name !== POWER_NET[role]) {
        add('E019', pinRef, `net containing the board's ${pin} must be named ${POWER_NET[role]}`, [...netPath, 'name']);
      }
    }
    if (net.pins.length === 1) add('W006', net.name, 'net has only one pin, so it connects nothing', [...netPath, 'pins']);
  }

  // Power nets must reach the board, or the parts on them float relative to it.
  const board = placed.get(spec.board.ref);
  if (board?.def) {
    for (const [i, net] of (spec.nets as any[]).entries()) {
      const role = Object.entries(POWER_NET).find(([, name]) => name === net.name)?.[0] as PowerRole | undefined;
      if (!role || !Object.values(board.def.power).includes(role)) continue;
      const reaches = [...netOfPin].some(([key, n]) => n === net.name && key.startsWith(`${board.ref}.`));
      const boardPin = Object.keys(board.def.power).find((k) => board.def!.power[k] === role);
      if (!reaches) add('W007', net.name, `net ${net.name} has no ${board.ref} pin; add ${board.ref}.${boardPin}`, ['nets', i, 'pins']);
    }
  }

  // Required pins
  for (const p of all) {
    if (!p.def || p.path[0] === 'board') continue;
    for (const pin of p.def.pins) {
      if (!p.def.optionalPins.includes(pin) && !netOfPin.has(`${p.ref}.${pin}`)) {
        add('E012', `${p.ref}.${pin}`, 'pin not on any net', p.path);
      }
    }
  }

  if (board?.def) checkDesign(spec, board, members, add);
  if (spec.layout?.breadboard) checkBreadboard(spec, placed, lib, netOfPin, add);

  return sortIssues(issues);
}

type Add = (code: string, subject: string, message: string, path?: (string | number)[]) => void;
interface Member { p: Placed; pin: string; path: (string | number)[] }

/** Electrical rules: mistakes that are well-formed but would damage parts or stop the board booting. */
function checkDesign(spec: any, board: Placed, members: Map<number, Member[]>, add: Add) {
  const gpio = board.def!.gpio ?? {};
  const has = (list: string, n: number) => gpio[list]?.includes(n) ?? false;
  const busAddress = new Map<string, string>();

  for (const [i, pins] of members) {
    const net = spec.nets[i];
    const others = pins.filter((m) => m.p !== board);
    for (const m of pins) {
      const n = m.p === board ? /^GPIO(\d+)$/.exec(m.pin) : null;
      if (!n) continue;
      const num = Number(n[1]);
      const name = `${board.ref}.${m.pin}`;
      if (has('flash', num)) {
        add('E041', name, `GPIO${num} is wired to the module's flash chip; using it crashes the board, so pick another pin`, m.path);
      }
      if (has('strapping', num)) {
        add('W020', name, `GPIO${num} is a strapping pin: whatever it drives must leave it at its boot level during reset, or the board may not start; prefer another pin`, m.path);
      }
      if (has('input_only', num)) {
        for (const o of others) {
          if (o.p.def?.driven?.includes(o.pin)) {
            add('E042', name, `GPIO${num} is input-only, so it cannot drive ${o.p.ref}.${o.pin}; use an output-capable GPIO`, m.path);
          }
        }
        if (net.pull) {
          add('E043', name, `GPIO${num} has no internal pull resistors, so ${net.pull} does nothing; fit an external 10k instead`, ['nets', i, 'pull']);
        }
      }
      for (const o of others) {
        if (o.p.def?.pinLevels?.[o.pin] === '5V') {
          add('E040', `${o.p.ref}.${o.pin}`, `outputs 5 V, which can damage ${name} (3.3 V max); divide it down first, e.g. 1k over 2k to GND`, o.path);
        }
        if ((o.p.partId === 'led' || o.p.partId === 'led-rgb') && o.pin !== 'COM') {
          add('W021', `${o.p.ref}.${o.pin}`, `driven straight from ${name}; put a resistor (220R-1k) in series to limit the current`, o.path);
        }
      }
    }

    // Supply voltage against what each part on a power net accepts.
    if (net.name === '3V3' || net.name === '5V') {
      for (const o of others) {
        const supply = o.p.def?.supply;
        if (!supply) continue;
        const takes5 = /5V/.test(supply), takes33 = /3\.3V/.test(supply);
        if (net.name === '3V3' && takes5 && !takes33) {
          add('W022', o.p.ref, `${o.p.def!.name} needs 5 V but ${o.p.ref}.${o.pin} is on 3V3; move it to the 5V net`, o.path);
        }
        if (net.name === '5V' && takes33 && !takes5) {
          add('E045', o.p.ref, `${o.p.def!.name} takes 3.3 V only, but ${o.p.ref}.${o.pin} is on 5V; move it to 3V3`, o.path);
        }
      }
    }

    // I2C devices on one SDA net need different addresses.
    for (const o of others) {
      const def = o.p.def;
      if (!def?.i2c || o.pin !== 'SDA') continue;
      const raw = o.p.path[0] === 'parts' ? spec.parts[o.p.path[1] as number] : {};
      const address = String(raw.i2c ?? def.i2c[0]);
      const key = `${net.name}|${address}`;
      const first = busAddress.get(key);
      if (first) {
        add('E044', o.p.ref, `${o.p.ref} and ${first} both answer at ${address} on ${net.name}; set a different i2c address on one of them`, o.p.path);
      } else busAddress.set(key, o.p.ref);
    }
  }
}

function checkProps(raw: any, p: Placed, add: Add) {
  const def = p.def!;
  for (const [key, prop] of Object.entries(def.props)) {
    const value = raw[key];
    if (value === undefined) {
      if (prop.required) add('E022', p.ref, `${def.name} needs "${key}"`, p.path);
      continue;
    }
    if (prop.type === 'resistance' && parseResistance(value) === undefined) {
      add('E023', p.ref, `"${value}" is not a resistance; use forms like 220R, 4k7, 10k, 1M`, [...p.path, key]);
    }
    if (prop.type === 'capacitance' && parseCapacitance(value) === undefined) {
      add('E023', p.ref, `"${value}" is not a capacitance; use forms like 100nF, 10uF, 22pF`, [...p.path, key]);
    }
    if (prop.type === 'integer' && !Number.isInteger(value)) {
      add('E023', p.ref, `${key} must be a whole number`, [...p.path, key]);
    }
    if (prop.type === 'enum' && !prop.values.includes(String(value))) {
      add('E023', p.ref, `${key} "${value}" must be one of: ${prop.values.join(', ')}`, [...p.path, key]);
    }
  }
  for (const key of Object.keys(raw)) {
    if (!RESERVED_PART_KEYS.has(key) && !(key in def.props)) {
      add('W002', p.ref, `${def.name} has no property "${key}"`, [...p.path, key]);
    }
  }
  if (typeof raw.accept === 'string') {
    const resistanceProp = Object.entries(def.props).find(([, d]) => d.type === 'resistance')?.[0];
    const range = parseResistanceRange(raw.accept);
    if (!resistanceProp || !range) {
      add('E024', p.ref, `accept "${raw.accept}" must be a value range like 150R-470R, or a list of part ids`, [...p.path, 'accept']);
    } else {
      const v = parseResistance(raw[resistanceProp]);
      if (v !== undefined && (v < range[0] || v > range[1])) {
        add('W003', p.ref, `${raw[resistanceProp]} is outside accept ${raw.accept}`, [...p.path, 'accept']);
      }
    }
  }
}

function checkBreadboard(spec: any, placed: Map<string, Placed>, lib: Library, netOfPin: Map<string, string>, add: Add) {
  const bb = spec.layout.breadboard;
  const base = ['layout', 'breadboard'];
  const columns = lib.get(`breadboard-${bb.board}`)?.breadboard?.columns ?? (bb.board === 'half' ? 30 : 63);
  const place: Record<string, any> = bb.place ?? {};
  // Each terminal hole takes one leg or wire end.
  const occupied = new Map<string, string>();
  const occupy = (hole: string | undefined, who: string, subject: string, path: (string | number)[]) => {
    if (!hole || parseHole(hole)?.kind !== 'terminal') return;
    const other = occupied.get(hole);
    if (other) add('E034', subject, `hole ${hole} already holds ${other}`, path);
    else occupied.set(hole, who);
  };

  const placements: Placement[] = [];
  for (const [ref, spot] of Object.entries(place)) {
    const path = [...base, 'place', ref];
    const p = placed.get(ref);
    if (!p) { add('E030', ref, `no part with ref ${ref}`, path); continue; }
    if (!p.def) continue;
    if (spot.at !== undefined && spot.off !== undefined) {
      add('E033', ref, 'give either at (holes) or off (beside the board), not both', path);
      continue;
    }
    const { placement, problems } = placePart(ref, p.def, spot, columns);
    if (placement && !problems.length) placements.push(placement);
    const key = spot.off ? 'off' : 'at';
    for (const pr of problems) add(pr.code, ref, pr.message, [...path, key, ...(pr.leg === undefined ? [] : [pr.leg])]);
    placement?.legs.forEach((leg, i) =>
      occupy(leg.hole, `a leg of ${ref}`, ref, [...path, 'at', ...(Array.isArray(spot.at) ? [i] : [])]),
    );
  }

  for (const p of placed.values()) {
    if (p.def && p.def.category !== 'breadboard' && !(p.ref in place)) {
      add('W010', p.ref, 'not placed in layout.breadboard', [...base, 'place']);
    }
  }

  // A header pin takes one jumper, like a hole.
  const clipped = new Map<string, string>();
  for (const [i, wire] of (bb.wires ?? []).entries()) {
    const path = [...base, 'wires', i];
    const subject = `wire ${i + 1}`;
    for (const end of ['from', 'to'] as const) {
      const e = parseEnd(wire[end]);
      if (e && e.kind !== 'pin' && !holeInRange(e, columns)) {
        add('E032', subject, `${wire[end]} is off a ${bb.board} breadboard (columns 1-${columns})`, [...path, end]);
      }
      if (e?.kind !== 'pin') continue;
      const p = placed.get(e.ref);
      const pin = p?.def && resolvePin(p.def, e.pin);
      if (!p?.def || !pin) {
        add('E037', subject, p?.def ? `${p.def.name} has no pin "${e.pin}" (pins: ${p.def.pins.join(', ')})` : `no part with ref ${e.ref}`, [...path, end]);
        continue;
      }
      if (place[e.ref]?.at !== undefined) {
        add('E036', subject, `${e.ref} sits in the breadboard, so its legs are inside the holes; plug ${wire[end]} into a hole in the same strip instead`, [...path, end]);
      }
      const key = `${e.ref}.${pin}`;
      const other = clipped.get(key);
      if (other) add('E034', subject, `pin ${key} already has ${other} on it`, [...path, end]);
      else clipped.set(key, subject);
    }
    if (wire.from === wire.to) { add('W011', subject, `starts and ends at ${wire.from}`, path); continue; }
    occupy(wire.from, subject, subject, [...path, 'from']);
    occupy(wire.to, subject, subject, [...path, 'to']);
  }

  const resolve = (ref: string, pin: string) => {
    const def = placed.get(ref)?.def;
    return def && resolvePin(def, pin);
  };
  checkWiring(spec, placements, netOfPin, resolve, add);
}

/** Does the layout make the connections the nets ask for, and no others? */
function checkWiring(
  spec: any,
  placements: Placement[],
  netOfPin: Map<string, string>,
  resolve: (ref: string, pin: string) => string | undefined,
  add: Add,
) {
  const wires: { from: string; to: string }[] = (spec.layout.breadboard.wires ?? [])
    .filter((w: any) => parseEnd(w.from) && parseEnd(w.to));
  const conn = connectLayout(wires, placements, resolve);
  const legs = placements.flatMap((pl) =>
    pl.legs.flatMap((l) => {
      const node = legNode(pl, l);
      if (!node) return [];
      // Off-board pins are named by the pin itself, since they have no hole.
      const hole = l.hole ?? 'its pin, off the board';
      return [{ name: `${pl.ref}.${l.pin}`, hole, root: conn.find(node), net: netOfPin.get(`${pl.ref}.${l.pin}`) }];
    }),
  );
  const netIndex = new Map<string, number>((spec.nets as any[]).map((n, i) => [n.name, i]));
  const unique = (xs: string[]) => [...new Set(xs)];

  // Every placed pin of a net should land in one connected group of strips.
  const groupsByNet = new Map<string, Map<string, typeof legs>>();
  for (const leg of legs) {
    if (!leg.net) continue;
    if (!groupsByNet.has(leg.net)) groupsByNet.set(leg.net, new Map());
    const groups = groupsByNet.get(leg.net)!;
    if (!groups.has(leg.root)) groups.set(leg.root, []);
    groups.get(leg.root)!.push(leg);
  }
  for (const [net, groups] of groupsByNet) {
    if (groups.size < 2) continue;
    const parts = [...groups.values()].map((g) => unique(g.map((l) => `${l.name} (${l.hole})`)).join(', '));
    add('E050', net, `is in ${groups.size} unconnected pieces on the breadboard: ${parts.join(' | ')}; join them with a wire`, ['nets', netIndex.get(net)!, 'pins']);
  }

  // Different nets must never meet in one strip.
  const netsByRoot = new Map<string, Map<string, typeof legs[number]>>();
  for (const leg of legs) {
    if (!leg.net) continue;
    if (!netsByRoot.has(leg.root)) netsByRoot.set(leg.root, new Map());
    const byNet = netsByRoot.get(leg.root)!;
    if (!byNet.has(leg.net)) byNet.set(leg.net, leg);
  }
  for (const byNet of netsByRoot.values()) {
    if (byNet.size < 2) continue;
    const [first, ...rest] = [...byNet.values()];
    const names = [...byNet.keys()];
    add('E051', names.join(' + '), `are shorted together on the breadboard: ${[first, ...rest].map((l) => `${l.name} (${l.hole}) on ${l.net}`).join(', ')}`, ['nets', netIndex.get(rest[0].net!)!, 'pins']);
  }

  // A leg left off every net still touches whatever shares its strip.
  for (const leg of legs) {
    if (leg.net) continue;
    const nets = [...(netsByRoot.get(leg.root)?.keys() ?? [])];
    if (nets.length) add('W050', leg.name, `is on no net but sits at ${leg.hole}, connected to ${nets.join(', ')}; move it to an empty strip`, ['layout', 'breadboard', 'place', leg.name.split('.')[0]]);
  }

  // A wire whose strips hold no legs at all does nothing.
  const usedRoots = new Set(legs.map((l) => l.root));
  for (const [i, w] of (spec.layout.breadboard.wires ?? []).entries()) {
    // A jumper clipped onto a pin always reaches that pin.
    if (parseEnd(w.from)?.kind === 'pin' || parseEnd(w.to)?.kind === 'pin') continue;
    const root = conn.ofEnd(w.from);
    if (root && !usedRoots.has(root)) add('W051', `wire ${i + 1}`, `${w.from} → ${w.to} reaches no part legs`, ['layout', 'breadboard', 'wires', i]);
  }
}

function splitPinRef(pinRef: string): [string, string] {
  const dot = pinRef.indexOf('.');
  return [pinRef.slice(0, dot), pinRef.slice(dot + 1)];
}

function schemaIssue(err: ErrorObject, add: Add) {
  const path = err.instancePath.split('/').slice(1).map((s) => (/^\d+$/.test(s) ? Number(s) : s));
  const where = err.instancePath || '(top level)';
  let message = err.message ?? 'invalid';
  if (err.keyword === 'additionalProperties') message = `unknown key "${(err.params as any).additionalProperty}"`;
  if (err.keyword === 'enum') message = `must be one of: ${(err.params as any).allowedValues.join(', ')}`;
  if (err.keyword === 'pattern') message = `"${String(err.data)}" has the wrong format`;
  // oneOf failures repeat each branch's error; the branch errors already say what's wrong.
  if (err.keyword === 'oneOf') return;
  add('E002', where, message, path);
}

function dedupe(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const key = `${i.code}|${i.subject}|${i.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function sortIssues(issues: Issue[]): Issue[] {
  return issues.sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || a.code.localeCompare(b.code));
}

export function formatIssue(issue: Issue, file?: string): string {
  const where = file ? `${file}:${issue.line ?? 1}  ` : '';
  return `${where}${issue.code} ${issue.subject}: ${issue.message}`;
}
