// Breadboard geometry and connectivity, shared by the checker and the viewer.
// Units are 0.1" (one hole pitch). x = column - 1; y grows downward:
//   top+ -4, top- -3 | rows a-e 0..4 | centre gap | rows f-j 7..11 | bottom- 14, bottom+ 15

import { parseHole, parseEnd, type Hole } from './holes.ts';
import type { PartDef } from './parts.ts';

export interface Point { x: number; y: number }

const ROWS = 'abcdefghij';
export const ROW_Y: Record<string, number> = Object.fromEntries(
  [...ROWS].map((r, i) => [r, i < 5 ? i : i + 2]),
);
export const RAIL_Y = { 'top+': -4, 'top-': -3, 'bottom-': 14, 'bottom+': 15 } as const;
export type Rail = keyof typeof RAIL_Y;

export function holePoint(hole: Hole): Point | undefined {
  if (hole.kind === 'terminal') return { x: hole.column - 1, y: ROW_Y[hole.row] };
  if (hole.column === undefined) return undefined;
  return { x: hole.column - 1, y: RAIL_Y[`${hole.side}${hole.polarity}` as Rail] };
}

/** The hole at a point, or undefined if the point is in the gap or off the board. */
export function pointHole(p: Point, columns: number): string | undefined {
  const column = Math.round(p.x) + 1;
  if (Math.abs(p.x - Math.round(p.x)) > 0.01 || column < 1 || column > columns) return undefined;
  const row = Object.entries(ROW_Y).find(([, y]) => y === p.y)?.[0];
  if (row) return `${row}${column}`;
  const rail = Object.entries(RAIL_Y).find(([, y]) => y === p.y)?.[0];
  return rail ? `${rail}@${column}` : undefined;
}

/** Electrical node a hole belongs to before wires: a 5-hole column strip, or a rail. */
export function holeNode(hole: Hole): string {
  if (hole.kind === 'rail') return `${hole.side}${hole.polarity}`;
  return `${hole.column}${ROW_Y[hole.row] < 5 ? 'T' : 'B'}`;
}

export interface Leg {
  /** Canonical pin name this leg belongs to. */
  pin: string;
  point: Point;
  /** Hole name, or undefined when the leg misses the board (gap, off the edge). */
  hole?: string;
}

export interface Placement {
  ref: string;
  partId: string;
  rotate: number;
  legs: Leg[];
  /** Sits beside the breadboard (wired with jumpers to its pins) rather than in it. */
  offBoard?: boolean;
}

export interface PlacementProblem { ref: string; code: 'E032' | 'E033' | 'E035' | 'E038'; message: string; leg?: number }

/** Where a part goes: holes on the breadboard (`at`), or a free spot beside it (`off`, in 0.1" steps). */
export interface PlaceSpot { at?: string | string[]; off?: [number, number]; rotate?: number }

/** The breadboard's own outline, in hole units; off-board parts must stay clear of it. */
export function boardArea(columns: number) {
  return { x0: -1.9, y0: -5.3, x1: columns - 1 + 1.9, y1: 16.3 };
}

export function onBoardArea(p: Point, columns: number): boolean {
  const a = boardArea(columns);
  return p.x > a.x0 && p.x < a.x1 && p.y > a.y0 && p.y < a.y1;
}

function rotatePoint(dx: number, dy: number, deg: number): Point {
  switch (((deg % 360) + 360) % 360) {
    case 90: return { x: -dy, y: dx };
    case 180: return { x: -dx, y: -dy };
    case 270: return { x: dy, y: -dx };
    default: return { x: dx, y: dy };
  }
}

/** Leg offsets for a part placed by one anchor hole, before rotation. */
function anchorOffsets(def: PartDef): { pin: string; dx: number; dy: number }[] | undefined {
  if (def.headers) {
    // Pin 1 of the first header sits on the anchor; the second header lies toward row a.
    const spacing = def.headerSpacing ?? 10;
    return Object.values(def.headers).flatMap((pins, h) =>
      pins.map((pin, k) => ({ pin, dx: k, dy: -h * spacing })),
    );
  }
  if (!def.legs || !def.footprint || def.footprint.length !== def.legs.length) return undefined;
  return def.legs.map((pin, i) => ({ pin, dx: def.footprint![i][0], dy: def.footprint![i][1] }));
}

/** Works out where every leg of a placed part lands. */
export function placePart(
  ref: string,
  def: PartDef,
  spot: PlaceSpot,
  columns: number,
): { placement?: Placement; problems: PlacementProblem[] } {
  const problems: PlacementProblem[] = [];
  const rotate = spot.rotate ?? 0;

  if (spot.off) {
    const offsets = anchorOffsets(def);
    if (!offsets) {
      problems.push({ ref, code: 'E033', message: `${def.name} has no footprint, so it cannot sit off the board` });
      return { problems };
    }
    const [ax, ay] = spot.off;
    const legs = offsets.map(({ pin, dx, dy }) => {
      const r = rotatePoint(dx, dy, rotate);
      return { pin, point: { x: ax + r.x, y: ay + r.y } };
    });
    if (legs.some((l) => onBoardArea(l.point, columns))) {
      problems.push({ ref, code: 'E038', message: `placed off the board at [${ax}, ${ay}] but overlaps the breadboard; move it clear or give it holes with at` });
    }
    return { placement: { ref, partId: def.id, rotate, legs, offBoard: true }, problems };
  }
  if (spot.at === undefined) {
    problems.push({ ref, code: 'E033', message: 'needs at (holes) or off (a spot beside the board)' });
    return { problems };
  }

  if (Array.isArray(spot.at)) {
    if (!def.legs) {
      problems.push({ ref, code: 'E033', message: `${def.name} takes one anchor hole (its pin 1), not a list` });
      return { problems };
    }
    if (spot.at.length !== def.legs.length) {
      problems.push({ ref, code: 'E033', message: `${def.name} has ${def.legs.length} legs (${def.legs.join(', ')}) but ${spot.at.length} holes are given` });
      return { problems };
    }
    const legs: Leg[] = [];
    spot.at.forEach((text, i) => {
      const hole = parseHole(text);
      const point = hole && holePoint(hole);
      if (!point || pointHole(point, columns) === undefined) {
        problems.push({ ref, code: 'E032', message: `${text} is off the breadboard (columns 1-${columns})`, leg: i });
        return;
      }
      legs.push({ pin: def.legs![i], point, hole: text });
    });
    return { placement: problems.length ? undefined : { ref, partId: def.id, rotate, legs }, problems };
  }

  const hole = parseHole(spot.at);
  const anchor = hole && holePoint(hole);
  if (!anchor) {
    problems.push({ ref, code: 'E032', message: `${spot.at} is not a hole a part can sit in` });
    return { problems };
  }
  const offsets = anchorOffsets(def);
  if (!offsets) {
    problems.push({ ref, code: 'E033', message: `${def.name} has no footprint; give one hole per leg` });
    return { problems };
  }
  const legs = offsets.map(({ pin, dx, dy }) => {
    const r = rotatePoint(dx, dy, rotate);
    const point = { x: anchor.x + r.x, y: anchor.y + r.y };
    return { pin, point, hole: pointHole(point, columns) };
  });
  const missing = legs.filter((l) => !l.hole).length;
  if (missing) {
    problems.push({
      ref,
      code: 'E035',
      message: `${missing} of ${legs.length} legs miss the breadboard (centre gap or edge) when anchored at ${spot.at}${rotate ? ` rotated ${rotate}` : ''}`,
    });
  }
  return { placement: { ref, partId: def.id, rotate, legs }, problems };
}

/** Union-find over breadboard nodes: column strips and rails, joined by wires. */
export class Connectivity {
  private parent = new Map<string, string>();

  find(node: string): string {
    let root = node;
    while (this.parent.has(root) && this.parent.get(root) !== root) root = this.parent.get(root)!;
    this.parent.set(node, root);
    return root;
  }

  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }

  /** Node of each placed pin (REF.PIN, canonical name): its strip or rail, or the pin itself when off the board. */
  readonly pinNode = new Map<string, string>();

  /** Maps a pin name or alias to the canonical name, so U1.TX finds U1.GPIO1. */
  private resolve?: (ref: string, pin: string) => string | undefined;

  constructor(resolve?: (ref: string, pin: string) => string | undefined) {
    this.resolve = resolve;
  }

  /** Node for a wire end: a hole, a rail, or a part's pin. */
  endNode(text: string): string | undefined {
    const end = parseEnd(text);
    if (!end) return undefined;
    if (end.kind !== 'pin') return holeNode(end);
    const key = `${end.ref}.${this.resolve?.(end.ref, end.pin) ?? end.pin}`;
    return this.pinNode.get(key) ?? `pin:${key}`;
  }

  /** Root node for a wire end (hole, rail or REF.PIN), or undefined if it does not parse. */
  ofEnd(text: string): string | undefined {
    const node = this.endNode(text);
    return node ? this.find(node) : undefined;
  }
}

/** Node a placed leg belongs to: its hole's strip or rail, or its own pin when the part is off the board. */
export function legNode(pl: Placement, leg: Leg): string | undefined {
  if (pl.offBoard) return `pin:${pl.ref}.${leg.pin}`;
  const hole = leg.hole ? parseHole(leg.hole) : undefined;
  return hole ? holeNode(hole) : undefined;
}

/**
 * Connectivity of a whole layout: wires (hole to hole, or onto part pins), plus legs of one part
 * that share a pin (joined inside the part).
 */
export function connectLayout(
  wires: { from: string; to: string }[],
  placements: Iterable<Placement>,
  resolve?: (ref: string, pin: string) => string | undefined,
): Connectivity {
  const c = new Connectivity(resolve);
  for (const pl of placements) {
    for (const leg of pl.legs) {
      const node = legNode(pl, leg);
      if (!node) continue;
      const key = `${pl.ref}.${leg.pin}`;
      const seen = c.pinNode.get(key);
      if (seen) c.union(seen, node);
      else c.pinNode.set(key, node);
    }
  }
  for (const w of wires) {
    const a = c.endNode(w.from), b = c.endNode(w.to);
    if (a && b) c.union(a, b);
  }
  return c;
}
