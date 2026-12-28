// Tidy wire routing for the breadboard view: every jumper leaves its hole straight,
// runs along a lane in one of the free channels (above row a, the centre gap, below
// row j) and drops straight into its other hole. Short spans take the lanes nearest
// the rows, so longer wires nest outside them instead of crossing. A jumper clipped onto
// the pin of a part beside the board leaves that pin straight out, away from the part's
// body, before turning toward its other end; jumpers leaving one side of a part nest too.

import { RAIL_Y, holePoint, type Point, type Placement } from '../src/breadboard.ts';
import { parseEnd, parseHole } from '../src/holes.ts';

export interface WireSpec { from: string; to: string }
export interface Route { a: Point; b: Point; points: Point[]; path: string }

type Channel = 'top' | 'centre' | 'bottom';

const LANE = 0.26;
const MARGIN = 0.45;
// Lanes fill outward from `start`; a full top or bottom channel spills past the board edge.
const CHANNELS: Record<Channel, { start: number; dir: 1 | -1; count: number; overflow?: number }> = {
  top: { start: -0.45, dir: -1, count: 9, overflow: -5.75 },
  centre: { start: 4.5, dir: 1, count: 8 },
  bottom: { start: 11.45, dir: 1, count: 9, overflow: 16.75 },
};

/** A placed pin a jumper can clip onto, and the way a jumper leaves it. */
export interface PinAnchor { point: Point; exit: Point; ref: string }
export type Resolve = (ref: string, pin: string) => string | undefined;

/** Unit vector of a part's local +y axis after rotation (the side away from a single-row part's body). */
function axisY(rotate: number): Point {
  switch (((rotate % 360) + 360) % 360) {
    case 90: return { x: -1, y: 0 };
    case 180: return { x: 0, y: -1 };
    case 270: return { x: 1, y: 0 };
    default: return { x: 0, y: 1 };
  }
}

/** Pins of every placed part by REF.PIN, with the direction a jumper should leave each one. */
export function pinAnchors(placements: Iterable<Placement>): Map<string, PinAnchor> {
  const out = new Map<string, PinAnchor>();
  for (const pl of placements) {
    const ay = axisY(pl.rotate);
    const cx = pl.legs.reduce((t, l) => t + l.point.x, 0) / pl.legs.length;
    const cy = pl.legs.reduce((t, l) => t + l.point.y, 0) / pl.legs.length;
    for (const leg of pl.legs) {
      const key = `${pl.ref}.${leg.pin}`;
      if (out.has(key)) continue;
      // Two-row boards: leave away from the middle. Single-row parts: leave away from the body.
      const side = (leg.point.x - cx) * ay.x + (leg.point.y - cy) * ay.y;
      const sign = Math.abs(side) < 0.01 ? 1 : Math.sign(side);
      out.set(key, { point: leg.point, exit: { x: ay.x * sign, y: ay.y * sign }, ref: pl.ref });
    }
  }
  return out;
}

/** Where a wire end lands; a rail named without a column drops beside the other end. */
export function wireEnd(text: string, other: string, pins?: Map<string, PinAnchor>, resolve?: Resolve): Point | undefined {
  const end = parseEnd(text);
  if (end?.kind === 'pin') return pinAt(end.ref, end.pin, pins, resolve)?.point;
  const hole = parseHole(text);
  if (!hole) return undefined;
  const p = holePoint(hole);
  if (p) return p;
  const op = wireEnd(other, text, pins, resolve);
  return op && hole.kind === 'rail' ? { x: op.x, y: RAIL_Y[`${hole.side}${hole.polarity}` as keyof typeof RAIL_Y] } : undefined;
}

function pinAt(ref: string, pin: string, pins?: Map<string, PinAnchor>, resolve?: Resolve): PinAnchor | undefined {
  return pins?.get(`${ref}.${resolve?.(ref, pin) ?? pin}`);
}

interface Rect { x0: number; y0: number; x1: number; y1: number }

/** Boxes around each placed part's legs, which wires should rather not run across. */
function obstacles(placements: Iterable<Placement>): Rect[] {
  const out: Rect[] = [];
  for (const pl of placements) {
    const xs = pl.legs.map((l) => l.point.x), ys = pl.legs.map((l) => l.point.y);
    out.push({ x0: Math.min(...xs) - MARGIN, y0: Math.min(...ys) - MARGIN, x1: Math.max(...xs) + MARGIN, y1: Math.max(...ys) + MARGIN });
  }
  return out;
}

function hits(r: Rect, x0: number, y0: number, x1: number, y1: number): boolean {
  return Math.max(x0, x1) > r.x0 && Math.min(x0, x1) < r.x1 && Math.max(y0, y1) > r.y0 && Math.min(y0, y1) < r.y1;
}

function channelCost(a: Point, b: Point, ch: Channel, obs: Rect[]): number {
  const y = CHANNELS[ch].start;
  let cost = Math.abs(a.y - y) + Math.abs(b.y - y);
  for (const r of obs) {
    if (hits(r, a.x, a.y, a.x, y)) cost += 8;
    if (hits(r, b.x, b.y, b.x, y)) cost += 8;
    if (hits(r, a.x, y, b.x, y)) cost += 8;
  }
  return cost;
}

function laneY(ch: Channel, k: number): number {
  const c = CHANNELS[ch];
  if (k < c.count) return c.start + c.dir * k * LANE;
  if (c.overflow === undefined) return c.start + c.dir * (k % c.count) * LANE;
  return c.overflow + c.dir * (k - c.count) * LANE;
}

/** Polyline with rounded corners. */
export function roundedPath(points: Point[], radius = 0.35): string {
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [p, c, n] = [points[i - 1], points[i], points[i + 1]];
    const lin = Math.hypot(c.x - p.x, c.y - p.y), lout = Math.hypot(n.x - c.x, n.y - c.y);
    const r = Math.min(radius, lin / 2, lout / 2);
    if (r < 0.01) { d += ` L ${c.x} ${c.y}`; continue; }
    const s = { x: c.x - ((c.x - p.x) / lin) * r, y: c.y - ((c.y - p.y) / lin) * r };
    const e = { x: c.x + ((n.x - c.x) / lout) * r, y: c.y + ((n.y - c.y) / lout) * r };
    d += ` L ${s.x} ${s.y} Q ${c.x} ${c.y} ${e.x} ${e.y}`;
  }
  const last = points[points.length - 1];
  return `${d} L ${last.x} ${last.y}`;
}

const STUB = 0.7;

/** Routes every wire; the result lines up with `wires` (undefined where an end is unreadable). */
export function routeWires(wires: WireSpec[], placed: Iterable<Placement>, resolve?: Resolve): (Route | undefined)[] {
  const placements = [...placed];
  const obs = obstacles(placements.filter((pl) => !pl.offBoard));
  const pins = pinAnchors(placements);
  const anchorOf = (text: string) => {
    const end = parseEnd(text);
    return end?.kind === 'pin' ? pinAt(end.ref, end.pin, pins, resolve) : undefined;
  };
  const ends = wires.map((w) => {
    const a = wireEnd(w.from, w.to, pins, resolve), b = wireEnd(w.to, w.from, pins, resolve);
    return a && b ? { a, b, pa: anchorOf(w.from), pb: anchorOf(w.to) } : undefined;
  });

  // Jumpers on part pins: stub straight out of the pin, then across, then into the other end.
  // Jumpers leaving one side of one part share out stub lengths so they nest.
  const jumper = new Map<number, Point[]>();
  const bySide = new Map<string, number[]>();
  // A pin beside the breadboard, level with it and leaving up or down, joins the channel on that
  // side (sharing its lanes), so the jumper runs between the rows rather than across holes.
  const forced = new Map<number, Channel>();
  ends.forEach((e, i) => {
    const anchor = e?.pa ?? e?.pb;
    if (!e || !anchor || (e.pa && e.pb) || anchor.exit.y === 0) return;
    if (anchor.point.y > -5 && anchor.point.y < 16) forced.set(i, anchor.exit.y > 0 ? 'bottom' : 'top');
  });
  ends.forEach((e, i) => {
    const anchor = e?.pa ?? e?.pb;
    if (!e || !anchor || forced.has(i)) return;
    const key = `${anchor.ref}|${anchor.exit.x},${anchor.exit.y}`;
    if (!bySide.has(key)) bySide.set(key, []);
    bySide.get(key)!.push(i);
  });
  for (const idx of bySide.values()) {
    const taken: [number, number][][] = [];
    // Spans run across the exit direction: x for pins leaving up or down, y for pins leaving sideways.
    const span = (i: number) => {
      const e = ends[i]!, anchor = (e.pa ?? e.pb)!;
      const [p, q] = e.pa ? [e.a, e.b] : [e.b, e.a];
      const along = anchor.exit.x === 0 ? [p.x, q.x] : [p.y, q.y];
      return [Math.min(...along), Math.max(...along)] as const;
    };
    // Pins nearest the far end take the shortest stubs, so the runs nest without crossing.
    idx.sort((i, j) => (span(i)[1] - span(i)[0]) - (span(j)[1] - span(j)[0]));
    for (const i of idx) {
      const [lo, hi] = span(i);
      let k = 0;
      while (taken[k]?.some(([l, h]) => lo < h + MARGIN && hi > l - MARGIN)) k++;
      (taken[k] ??= []).push([lo, hi]);
      const e = ends[i]!, anchor = (e.pa ?? e.pb)!;
      const [p, q] = e.pa ? [e.a, e.b] : [e.b, e.a];
      const len = STUB + k * LANE;
      const s = { x: p.x + anchor.exit.x * len, y: p.y + anchor.exit.y * len };
      const corner = anchor.exit.x === 0 ? { x: q.x, y: s.y } : { x: s.x, y: q.y };
      const points = [p, s, corner, q];
      jumper.set(i, e.pa ? points : points.reverse());
    }
  }

  // Pick a channel per wire, then share out lanes: shortest spans first, innermost free lane.
  const byChannel = new Map<Channel, number[]>();
  const channelOf: (Channel | undefined)[] = ends.map((e, i) => {
    if (!e || jumper.has(i) || Math.abs(e.a.x - e.b.x) < 0.01) return undefined;
    const ch = forced.get(i) ?? (['bottom', 'top', 'centre'] as Channel[])
      .map((c) => [c, channelCost(e.a, e.b, c, obs)] as const)
      .sort((p, q) => p[1] - q[1])[0][0];
    if (!byChannel.has(ch)) byChannel.set(ch, []);
    byChannel.get(ch)!.push(i);
    return ch;
  });

  const lane: number[] = [];
  for (const [, idx] of byChannel) {
    const taken: [number, number][][] = [];
    const span = (i: number) => [Math.min(ends[i]!.a.x, ends[i]!.b.x), Math.max(ends[i]!.a.x, ends[i]!.b.x)] as const;
    idx.sort((i, j) => (span(i)[1] - span(i)[0]) - (span(j)[1] - span(j)[0]) || span(i)[0] - span(j)[0]);
    for (const i of idx) {
      const [lo, hi] = span(i);
      let k = 0;
      while (taken[k]?.some(([l, h]) => lo < h + MARGIN && hi > l - MARGIN)) k++;
      (taken[k] ??= []).push([lo, hi]);
      lane[i] = k;
    }
  }

  return ends.map((e, i) => {
    if (!e) return undefined;
    const j = jumper.get(i);
    if (j) return { a: e.a, b: e.b, points: j, path: roundedPath(j) };
    const ch = channelOf[i];
    const points = ch
      ? [e.a, { x: e.a.x, y: laneY(ch, lane[i]) }, { x: e.b.x, y: laneY(ch, lane[i]) }, e.b]
      : [e.a, e.b];
    return { a: e.a, b: e.b, points, path: roundedPath(points) };
  });
}
