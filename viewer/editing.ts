// Geometry for editing the breadboard: snapping the pointer to holes and pins, and working
// out the `place` entry a part gets when it is dragged, rotated or dropped, on the board
// (`at`, holes) or beside it (`off`, a free spot in 0.1" steps).

import { RAIL_Y, ROW_Y, holeNode, onBoardArea, boardArea, placePart, pointHole, type Point, type Placement, type PlaceSpot } from '../src/breadboard.ts';
import type { EditOp } from '../src/edit.ts';
import { parseEnd, parseHole } from '../src/holes.ts';
import type { PartDef } from '../src/parts.ts';

export type Spot = PlaceSpot;

const HOLE_YS = [...Object.values(RAIL_Y), ...Object.values(ROW_Y)].sort((a, b) => a - b);

/** Snaps a point to the nearest hole row (skipping the centre gap) and column. */
export function snap(p: Point): Point {
  const y = HOLE_YS.reduce((best, v) => (Math.abs(v - p.y) < Math.abs(best - p.y) ? v : best));
  return { x: Math.round(p.x), y };
}

/** The hole nearest a point, if it is within `reach` of it. */
export function nearestHole(p: Point, columns: number, reach = 0.6): string | undefined {
  const s = snap(p);
  if (Math.abs(s.x - p.x) > reach || Math.abs(s.y - p.y) > reach) return undefined;
  return pointHole(s, columns);
}

/** The pin of an off-board part nearest a point (as REF.PIN), if within `reach`; jumpers clip onto these. */
export function nearestPin(p: Point, placements: Iterable<Placement>, reach = 0.45): string | undefined {
  let best: string | undefined;
  let bestDist = reach;
  for (const pl of placements) {
    if (!pl.offBoard) continue;
    for (const leg of pl.legs) {
      const dist = Math.hypot(leg.point.x - p.x, leg.point.y - p.y);
      if (dist <= bestDist) { best = `${pl.ref}.${leg.pin}`; bestDist = dist; }
    }
  }
  return best;
}

/** Where a wire end dropped at `p` lands: an off-board pin if one is close, else a hole. */
export function nearestEnd(p: Point, columns: number, placements: Iterable<Placement>, reach = 0.6): string | undefined {
  return nearestPin(p, placements) ?? nearestHole(p, columns, reach);
}

/** How far a drag moves a part once its first leg snaps to a hole. */
export function snapDelta(pl: Placement, raw: Point): Point {
  const first = pl.legs[0].point;
  const to = snap({ x: first.x + raw.x, y: first.y + raw.y });
  return { x: to.x - first.x, y: to.y - first.y };
}

/** Holes and pins already holding a leg or a wire end, leaving out one part or wire that is being moved. */
export function takenHoles(
  placements: Iterable<Placement>,
  wires: { from: string; to: string; index: number }[],
  except: { ref?: string; wire?: number } = {},
): Set<string> {
  const taken = new Set<string>();
  for (const pl of placements) if (pl.ref !== except.ref) for (const l of pl.legs) if (l.hole) taken.add(l.hole);
  for (const w of wires) {
    if (w.index === except.wire) continue;
    // Terminal holes and header pins take one thing each; rails take any number.
    for (const end of [w.from, w.to]) if (parseEnd(end)?.kind === 'terminal' || parseEnd(end)?.kind === 'pin') taken.add(end);
  }
  return taken;
}

const free = (holes: (string | undefined)[], taken: Set<string>) => holes.every((h) => h && !taken.has(h));

/** The place entry after moving a part by a whole number of holes, or undefined if a leg would miss or collide. */
export function movedSpot(spot: Spot, pl: Placement, delta: Point, columns: number, taken = new Set<string>()): Spot | undefined {
  const holes = pl.legs.map((l) => pointHole({ x: l.point.x + delta.x, y: l.point.y + delta.y }, columns));
  if (!free(holes, taken)) return undefined;
  if (Array.isArray(spot.at)) return { at: holes as string[] };
  // Anchored (or coming in from off the board): the first leg is the anchor.
  return { at: holes[0]!, rotate: spot.rotate };
}

/**
 * Where a dragged part ends up, and how far to draw it moved. Free holes for every leg put it
 * on the board; a spot clear of the breadboard puts it beside it; anything in between is refused.
 */
export function draggedSpot(
  ref: string, def: PartDef, spot: Spot, pl: Placement, raw: Point, columns: number, taken = new Set<string>(),
): { spot?: Spot; delta: Point } {
  const holeDelta = snapDelta(pl, raw);
  const onBoard = movedSpot(spot, pl, holeDelta, columns, taken);
  if (onBoard && fits(ref, def, onBoard, columns, taken)) return { spot: onBoard, delta: holeDelta };
  const delta = { x: Math.round(raw.x), y: Math.round(raw.y) };
  const first = pl.legs[0].point;
  const off: Spot = { off: [first.x + delta.x, first.y + delta.y], rotate: spot.rotate };
  const clear = pl.legs.every((l) => !onBoardArea({ x: l.point.x + delta.x, y: l.point.y + delta.y }, columns));
  return { spot: clear && fits(ref, def, off, columns, taken) ? off : undefined, delta };
}

/** The place entry after the next quarter turn clockwise that fits, or undefined if none does. */
export function rotatedSpot(ref: string, def: PartDef, spot: Spot, pl: Placement, columns: number, taken = new Set<string>()): Spot | undefined {
  for (let turns = 1; turns < 4; turns++) {
    if (!Array.isArray(spot.at)) {
      const rotate = ((spot.rotate ?? 0) + 90 * turns) % 360;
      const next = spot.off ? { off: spot.off, rotate } : { at: spot.at, rotate };
      if (fits(ref, def, next, columns, taken)) return next;
      continue;
    }
    // Legs given hole by hole turn about the first one.
    const o = pl.legs[0].point;
    const holes = pl.legs.map((l) => {
      let dx = l.point.x - o.x, dy = l.point.y - o.y;
      for (let i = 0; i < turns; i++) [dx, dy] = [-dy, dx];
      return pointHole({ x: o.x + dx, y: o.y + dy }, columns);
    });
    if (free(holes, taken)) return { at: holes as string[] };
  }
  return undefined;
}

/** Where an unplaced part lands when dropped with its first pin at `p`: in a hole, or beside the board. */
export function dropSpot(ref: string, def: PartDef, p: Point, columns: number, taken = new Set<string>()): Spot | undefined {
  const hole = nearestHole(p, columns);
  if (hole) {
    const spot = { at: hole };
    if (fits(ref, def, spot, columns, taken)) return spot;
  }
  const off: Spot = { off: [Math.round(p.x), Math.round(p.y)] };
  return !onBoardArea(p, columns) && fits(ref, def, off, columns, taken) ? off : undefined;
}

/** A spot just left of the breadboard, level with where the part is now. */
export function besideSpot(ref: string, def: PartDef, pl: Placement, columns: number): Spot | undefined {
  const probe = placePart(ref, def, { off: [0, 0], rotate: pl.rotate }, columns).placement;
  if (!probe) return undefined;
  const maxX = Math.max(...probe.legs.map((l) => l.point.x));
  const spot: Spot = { off: [Math.floor(boardArea(columns).x0) - 3 - maxX, pl.legs[0].point.y], rotate: pl.rotate || undefined };
  return fits(ref, def, spot, columns, new Set()) ? spot : undefined;
}

function fits(ref: string, def: PartDef, spot: Spot, columns: number, taken: Set<string>): boolean {
  const { placement, problems } = placePart(ref, def, spot, columns);
  if (!placement || problems.length) return false;
  return placement.offBoard || free(placement.legs.map((l) => l.hole), taken);
}

/** A sensible jumper colour: black to ground, red to supply, otherwise by the net it carries. */
export function autoWireColor(from: string, to: string, netOf: (end: string) => string | undefined): string {
  const rails = [from, to].map(parseHole).filter((h) => h?.kind === 'rail');
  if (rails.some((h) => h!.kind === 'rail' && h!.polarity === '-')) return 'black';
  if (rails.some((h) => h!.kind === 'rail' && h!.polarity === '+')) return 'red';
  const net = netOf(from) ?? netOf(to);
  if (net === 'GND') return 'black';
  if (net === '3V3') return 'red';
  if (net === '5V') return 'orange';
  return 'yellow';
}

/**
 * Wire edits that carry a part's connections along when it moves between the breadboard and
 * beside it: a wire whose strip held only this part's pin is clipped onto that pin instead, and a
 * jumper on one of its pins moves to a free hole in the strip that pin lands in.
 */
export function carryWires(
  ref: string,
  before: Placement,
  after: Placement,
  wires: { from: string; to: string; index: number }[],
  placements: Iterable<Placement>,
  resolve: (ref: string, pin: string) => string | undefined,
): EditOp[] {
  if (!!before.offBoard === !!after.offBoard) return [];
  const others = [...placements].filter((pl) => pl.ref !== ref);
  const ops: EditOp[] = [];
  const stripOf = (hole: string) => {
    const h = parseHole(hole);
    return h?.kind === 'terminal' ? holeNode(h) : undefined;
  };

  if (after.offBoard) {
    const clipped = new Set<string>();
    for (const w of wires) {
      for (const end of ['from', 'to'] as const) {
        const strip = stripOf(w[end]);
        if (!strip) continue;
        const pins = new Set(before.legs.filter((l) => l.hole && stripOf(l.hole) === strip).map((l) => l.pin));
        const crowded = others.some((pl) => pl.legs.some((l) => l.hole && stripOf(l.hole) === strip));
        const [pin] = [...pins];
        if (pins.size !== 1 || crowded || clipped.has(pin)) continue;
        clipped.add(pin);
        ops.push({ op: 'wire', index: w.index, [end]: `${ref}.${pin}` });
      }
    }
    return ops;
  }

  // Back on the board: holes already holding a leg or a wire end are off limits.
  const used = takenHoles([...others, after], wires);
  for (const w of wires) {
    for (const end of ['from', 'to'] as const) {
      const e = parseEnd(w[end]);
      if (e?.kind !== 'pin' || e.ref !== ref) continue;
      const pin = resolve(e.ref, e.pin) ?? e.pin;
      const leg = after.legs.find((l) => l.pin === pin && l.hole);
      const h = leg?.hole ? parseHole(leg.hole) : undefined;
      if (h?.kind !== 'terminal') continue;
      // Prefer the free hole farthest from the centre gap, where a jumper is easiest to reach.
      const rows = ROW_Y[h.row] < 5 ? 'abcde' : 'jihgf';
      const hole = [...rows].map((r) => `${r}${h.column}`).find((x) => !used.has(x));
      if (!hole) continue;
      used.add(hole);
      ops.push({ op: 'wire', index: w.index, [end]: hole });
    }
  }
  return ops;
}

/** The edits for moving a part to `spot`, with its wires carried along when it crosses the board edge. */
export function moveOps(
  ref: string,
  def: PartDef,
  spot: Spot,
  placements: Map<string, Placement>,
  wires: { from: string; to: string; index: number }[],
  columns: number,
  resolve: (ref: string, pin: string) => string | undefined,
): EditOp[] {
  const place: EditOp = { op: 'place', ref, at: spot.at, off: spot.off, rotate: spot.rotate };
  const before = placements.get(ref);
  const after = placePart(ref, def, spot, columns).placement;
  return [place, ...(before && after ? carryWires(ref, before, after, wires, placements.values(), resolve) : [])];
}
