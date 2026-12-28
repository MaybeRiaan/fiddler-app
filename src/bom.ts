// Inventory-first bill of materials: what a spec needs, matched against inventory.yaml.
// Shared by `proto bom` and the viewer, so no Node imports here.

import type { PartDef } from './parts.ts';
import { parseEnd } from './holes.ts';
import { parseCapacitance, parseResistance, parseResistanceRange } from './values.ts';

/** One line of inventory.yaml, as written. */
export interface InventoryEntry {
  part?: string;
  kit?: string;
  range?: string;
  qty?: number | string;
  bin?: string;
  note?: string;
  supplier?: string;
  placeholder?: boolean;
  new?: boolean;
  [prop: string]: unknown;
}

export type Status = 'owned' | 'substitute' | 'partial' | 'buy';

/** Stock taken from one inventory entry for one BOM line. */
export interface Take {
  /** Index of the entry in inventory.yaml. */
  entry: number;
  /** What the entry is, e.g. "resistor-e12 kit 10R-1M" or "led red, green". */
  label: string;
  bin?: string;
  count: number;
  /** Set when this is not an exact match: why it still works. */
  substitute?: string;
  /** The entry's own note (untested, damaged…). */
  note?: string;
}

export interface BomLine {
  key: string;
  partId: string;
  name: string;
  detail: string;
  refs: string[];
  qty: number;
  status: Status;
  takes: Take[];
  /** How many still to buy. */
  short: number;
  supplier?: string;
  sku?: string;
  price?: number;
}

export interface Bom {
  lines: BomLine[];
  /** Real (non-placeholder) inventory entries considered. */
  stockEntries: number;
  /** Placeholder entries that were skipped. */
  placeholders: number;
}

// Props that say what a part is, rather than how it is used.
const NON_PROPS = new Set(['ref', 'part', 'accept', 'note']);
const ENTRY_META = new Set(['part', 'kit', 'range', 'qty', 'bin', 'note', 'supplier', 'placeholder', 'new', 'value', 'photo']);

interface Need {
  key: string;
  partId: string;
  name: string;
  detail: string;
  refs: string[];
  qty: number;
  props: Record<string, unknown>;
  accept?: unknown;
  sourcing?: { supplier?: string; sku?: string; price?: number };
}

/** "~20" → 20, "some" → Infinity (enough for anything), numbers as is; unreadable → 0. */
export function stockCount(qty: unknown): number {
  if (typeof qty === 'number') return qty;
  if (qty === 'some') return Infinity;
  const m = typeof qty === 'string' ? /^~?\s*(\d+)$/.exec(qty.trim()) : null;
  return m ? Number(m[1]) : 0;
}

// Preferred-value series, as mantissas from 10 to 99.
const SERIES: Record<string, number[]> = {
  e6: [10, 15, 22, 33, 47, 68],
  e12: [10, 12, 15, 18, 22, 27, 33, 39, 47, 56, 68, 82],
  e24: [10, 11, 12, 13, 15, 16, 18, 20, 22, 24, 27, 30, 33, 36, 39, 43, 47, 51, 56, 62, 68, 75, 82, 91],
};

function seriesOf(kit: string): number[] | undefined {
  const m = /-(e6|e12|e24)\b/i.exec(kit);
  return m ? SERIES[m[1].toLowerCase()] : undefined;
}

function inSeries(value: number, series: number[]): boolean {
  const exp = Math.floor(Math.log10(value)) - 1;
  const mantissa = value / 10 ** exp;
  return series.some((s) => Math.abs(s - mantissa) < 0.01);
}

/** Series values between lo and hi, for picking a kit value inside an accept range. */
function seriesValues(series: number[], lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let exp = -1; exp <= 7; exp++) for (const s of series) {
    const v = s * 10 ** exp;
    if (v >= lo * 0.999 && v <= hi * 1.001) out.push(v);
  }
  return out;
}

function formatOhms(v: number): string {
  if (v >= 1e6) return `${+(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${+(v / 1e3).toFixed(2)}k`;
  return `${+v.toFixed(2)}R`;
}

/** Parses a value of the given kind (resistance or capacitance). */
function parseValue(kind: string | undefined, v: unknown): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (kind === 'resistance') return parseResistance(v as string);
  if (kind === 'capacitance') return parseCapacitance(v as string);
  return undefined;
}

function parseRange(kind: string | undefined, text: unknown): [number, number] | undefined {
  if (typeof text !== 'string') return undefined;
  if (kind === 'resistance') return parseResistanceRange(text);
  const i = text.indexOf('-', 1);
  if (i < 0) return undefined;
  const lo = parseValue(kind, text.slice(0, i)), hi = parseValue(kind, text.slice(i + 1));
  return lo !== undefined && hi !== undefined && lo <= hi ? [lo, hi] : undefined;
}

function entryLabel(e: InventoryEntry): string {
  if (e.kit) return `${e.kit} kit${e.range ? ` ${e.range}` : ''}`;
  const props = Object.entries(e)
    .filter(([k]) => !ENTRY_META.has(k) || k === 'value')
    .map(([, v]) => (Array.isArray(v) ? v.join(', ') : String(v)));
  return [e.part, ...props].join(' ');
}

type Match = { exact: true } | { exact: false; why: string };

/** Can this inventory entry fill this need, and is it the real thing or a stand-in? */
function match(need: Need, e: InventoryEntry, def: PartDef | undefined): Match | undefined {
  const alternatives = Array.isArray(need.accept) ? (need.accept as string[]) : [];
  const isKit = !!e.kit && (e.kit === need.partId || e.kit.startsWith(`${need.partId}-`));
  const same = e.part === need.partId || isKit;
  if (!same) {
    return e.part && alternatives.includes(e.part) ? { exact: false, why: `${e.part} instead of ${need.partId}` } : undefined;
  }
  const reasons: string[] = [];

  // The value: exact, a kit that holds it, or anything inside the spec's accept range.
  const kind = def?.props.value?.type;
  const want = parseValue(kind, need.props.value);
  if (want !== undefined) {
    const accept = parseRange(kind, need.accept);
    if (isKit) {
      const range = parseRange(kind, e.range);
      const series = seriesOf(e.kit!);
      const holds = (v: number) => (!range || (v >= range[0] * 0.999 && v <= range[1] * 1.001)) && (!series || inSeries(v, series));
      if (!holds(want)) {
        const options = accept && series ? seriesValues(series, accept[0], accept[1]).filter(holds) : [];
        if (!options.length) return undefined;
        const best = options.sort((a, b) => Math.abs(a - want) - Math.abs(b - want))[0];
        reasons.push(`${kind === 'resistance' ? formatOhms(best) : best} from the kit, inside accept ${need.accept}`);
      }
    } else {
      const have = parseValue(kind, e.value);
      if (have === undefined) reasons.push('value not recorded; check it');
      else if (Math.abs(have - want) > want * 0.001) {
        if (!accept || have < accept[0] * 0.999 || have > accept[1] * 1.001) return undefined;
        reasons.push(`${String(e.value)} instead of ${String(need.props.value)}, inside accept ${need.accept}`);
      }
    }
  }

  // Everything else that affects wiring or fit.
  for (const [key, want] of Object.entries(need.props)) {
    if (key === 'value') continue;
    const have = e[key];
    if (have === undefined) continue; // not recorded: assume it fits
    if (Array.isArray(have)) {
      if (have.map(String).includes(String(want))) continue;
    } else if (key === 'leds' && Number(have) >= Number(want)) {
      if (Number(have) > Number(want)) reasons.push(`strip of ${have}; cut to ${want}`);
      continue;
    } else if (String(have) === String(want)) continue;
    // Some differences are workable; the rest mean a different part.
    if (key === 'i2c') reasons.push(`address ${String(have)}, not ${String(want)}; change the spec or the address jumper`);
    else if (key === 'size') reasons.push(`${String(have)} rather than ${String(want)}`);
    else return undefined;
  }
  return reasons.length ? { exact: false, why: reasons.join('; ') } : { exact: true };
}

/** The lines a spec needs: its parts grouped by identical properties, then breadboard and jumpers. */
function needs(spec: any, defs: Record<string, PartDef>): Need[] {
  const out = new Map<string, Need>();
  const sourcing: Record<string, any> = spec?.sourcing ?? {};
  const parts: any[] = [
    ...(spec?.board?.ref && spec?.board?.part ? [spec.board] : []),
    ...(Array.isArray(spec?.parts) ? spec.parts.filter((p: any) => p?.ref && p?.part) : []),
  ];
  for (const p of parts) {
    const props = Object.entries(p).filter(([k]) => !NON_PROPS.has(k)).sort(([a], [b]) => a.localeCompare(b));
    const key = `${p.part}|${JSON.stringify(props)}|${JSON.stringify(p.accept ?? null)}`;
    let need = out.get(key);
    if (!need) {
      need = {
        key,
        partId: p.part,
        name: defs[p.part]?.name ?? p.part,
        detail: props.map(([k, v]) => (k === 'value' ? String(v) : `${k} ${v}`)).join(', '),
        refs: [],
        qty: 0,
        props: Object.fromEntries(props),
        accept: p.accept,
      };
      out.set(key, need);
    }
    need.refs.push(p.ref);
    need.qty += 1;
    if (sourcing[p.ref] && !need.sourcing) need.sourcing = sourcing[p.ref];
  }

  const bb = spec?.layout?.breadboard;
  if (bb && typeof bb === 'object') {
    const id = `breadboard-${bb.board === 'half' ? 'half' : 'full'}`;
    out.set(id, { key: id, partId: id, name: defs[id]?.name ?? id, detail: '', refs: [], qty: 1, props: {} });
    // A jumper onto a header pin needs a female end there.
    const counts: Record<string, number> = {};
    for (const w of Array.isArray(bb.wires) ? bb.wires : []) {
      const pins = [w?.from, w?.to].filter((e) => typeof e === 'string' && parseEnd(e)?.kind === 'pin').length;
      const type = ['male-male', 'male-female', 'female-female'][pins];
      counts[type] = (counts[type] ?? 0) + 1;
    }
    for (const [type, n] of Object.entries(counts)) {
      out.set(`jumper|${type}`, { key: `jumper|${type}`, partId: 'jumper', name: 'Jumper wire', detail: type, refs: [], qty: n, props: { type } });
    }
  }
  return [...out.values()];
}

/** Matches what the spec needs against inventory, exact stock first, then stand-ins. */
export function buildBom(spec: any, defs: Record<string, PartDef>, inventory: InventoryEntry[]): Bom {
  const list = Array.isArray(inventory) ? inventory : [];
  const stock = list.map((e) => (e && typeof e === 'object' && !e.placeholder ? stockCount(e.qty) : 0));
  const placeholders = list.filter((e) => e?.placeholder).length;
  const lines: BomLine[] = needs(spec, defs).map((n) => ({
    key: n.key, partId: n.partId, name: n.name, detail: n.detail, refs: n.refs, qty: n.qty,
    status: 'buy', takes: [], short: n.qty,
    supplier: n.sourcing?.supplier, sku: n.sourcing?.sku, price: n.sourcing?.price,
  }));
  const need = needs(spec, defs);

  // Two passes, so a stand-in never uses up stock another line needs exactly.
  for (const exactPass of [true, false]) {
    lines.forEach((line, li) => {
      for (const [i, e] of list.entries()) {
        if (line.short === 0) break;
        if (!e || typeof e !== 'object' || e.placeholder || stock[i] <= 0) continue;
        const m = match(need[li], e, defs[line.partId]);
        if (!m || m.exact !== exactPass) continue;
        const count = Math.min(line.short, stock[i]);
        stock[i] -= count;
        line.short -= count;
        line.takes.push({ entry: i, label: entryLabel(e), bin: e.bin, count, substitute: m.exact ? undefined : m.why, note: e.note });
      }
    });
  }
  for (const line of lines) {
    line.status = line.short === line.qty ? 'buy' : line.short > 0 ? 'partial' : line.takes.some((t) => t.substitute) ? 'substitute' : 'owned';
  }
  return { lines, stockEntries: list.filter((e) => e && !e.placeholder).length, placeholders };
}

/** CSV with what to pull from where and what to buy. */
export function bomCsv(lines: BomLine[]): string {
  const esc = (v: unknown) => {
    const s = v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [['Qty', 'Part', 'Part id', 'Detail', 'Refs', 'Status', 'From', 'To buy', 'Supplier', 'SKU', 'Unit price', 'Line total']];
  for (const l of lines) {
    const from = l.takes.map((t) => `${t.count}× ${t.label}${t.bin ? ` (${t.bin})` : ''}${t.substitute ? ` [${t.substitute}]` : ''}`).join('; ');
    rows.push([
      String(l.qty), l.name, l.partId, l.detail, l.refs.join(' '), l.status, from, String(l.short),
      l.supplier ?? '', l.sku ?? '',
      l.price === undefined ? '' : l.price.toFixed(2),
      l.price === undefined ? '' : (l.price * l.qty).toFixed(2),
    ]);
  }
  return rows.map((r) => r.map(esc).join(',')).join('\n') + '\n';
}
