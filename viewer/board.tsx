import type { JSX } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ROW_Y, RAIL_Y, holePoint, placePart, type Point, type Placement } from '../src/breadboard.ts';
import { parseEnd } from '../src/holes.ts';
import { parseResistance } from '../src/values.ts';
import type { PartDef } from '../src/parts.ts';
import type { ViewModel } from '../src/model.ts';
import type { EditOp } from '../src/edit.ts';
import { focusRoots, resistorBands, type Derived, type Focus, type SpecPart, type Wire, type WireKind } from './derive.ts';
import { pinAnchors, routeWires, type Route } from './routing.ts';
import { autoWireColor, draggedSpot, dropSpot, moveOps, nearestEnd, nearestPin, takenHoles, type Spot } from './editing.ts';

export const WIRE_COLORS: Record<string, string> = {
  red: '#d7372b', black: '#262626', blue: '#2b62d9', green: '#2f9a48', yellow: '#e6b800',
  orange: '#ee7a1a', white: '#f2f2f2', purple: '#8a4fc2', grey: '#8f959e', brown: '#7a4a1c',
};
const LED_COLORS: Record<string, string> = {
  red: '#ff3b30', green: '#34c759', blue: '#2f7bff', yellow: '#ffd60a', orange: '#ff9f0a',
  white: '#f5f7ff', 'warm-white': '#ffe2a8', uv: '#a05cff', ir: '#7d2a3a',
};

// ---- Camera ----
// The board is drawn in hole units (0.1"). The camera maps them to screen pixels:
// screen = world × (z × UNIT) + (x, y). At 100% one hole is UNIT px, and the dot grid
// (every two holes) is 24 px apart.
const UNIT = 12;
const GRID = 2;
const MIN_Z = 0.15;
const MAX_Z = 4;
const EDGE = 40;

export interface View { x: number; y: number; z: number }

/** What the toolbar and keyboard can ask of the canvas. */
export interface CameraApi {
  zoomBy: (factor: number) => void;
  zoomTo: (z: number) => void;
  fit: () => void;
  focusRef: (ref: string) => void;
}

interface Props {
  model: ViewModel;
  d: Derived;
  focus: Focus | null;
  selected: string | null;
  selectedWire: number | null;
  /** Editing is on: drags and clicks change build.yaml. */
  editable: boolean;
  /** A part waiting to be dropped on the board. */
  placing: string | null;
  /** Colour for new wires, or 'auto'. */
  wireColor: string;
  /** The hand tool: every left drag pans. */
  hand: boolean;
  /** What each wire carries, and which kinds the filter shows. */
  kinds: Map<number, Set<WireKind>>;
  shownKind: (kinds: Set<WireKind> | undefined) => boolean;
  /** Filled in with the camera controls once the canvas is up. */
  camera: { current: CameraApi | null };
  onZoom: (z: number) => void;
  onHoverRef: (ref: string | null) => void;
  onPickRef: (ref: string) => void;
  onPickWire: (index: number) => void;
  onClear: () => void;
  onEdit: (ops: EditOp[]) => Promise<boolean>;
  onPlaced: () => void;
}

type Drag =
  | { kind: 'part'; ref: string; start: Point; raw: Point; moved: boolean }
  | { kind: 'end'; index: number; end: 'from' | 'to'; point: Point }
  | { kind: 'new'; from: string; point: Point; moved: boolean };

/** A pan in progress, kept outside Preact state so panning never re-renders the board. */
interface Pan { x: number; y: number; vx: number; vy: number; moved: boolean; slop: number; click?: () => void }

/** Two fingers on the canvas: where they started, and the view then. */
interface Pinch { cx: number; cy: number; gap: number; view: View }

/** Holding a finger this long on a free hole or pin starts a wire; dragging sooner pans. */
const HOLD_MS = 320;

/** The `place` fields an edit writes for a spot. */
const placeOp = (ref: string, spot: Spot): EditOp => ({ op: 'place', ref, at: spot.at, off: spot.off, rotate: spot.rotate });

const clampZ = (z: number) => Math.min(MAX_Z, Math.max(MIN_Z, z));
const ease = (t: number) => 1 - (1 - t) ** 3;

export function Breadboard(props: Props) {
  const { model, d, focus, selected, selectedWire, editable, placing, wireColor, hand, camera, kinds, shownKind } = props;
  const { onZoom, onHoverRef, onPickRef, onPickWire, onClear, onEdit, onPlaced } = props;
  const cols = d.columns;
  const svgRef = useRef<SVGSVGElement>(null);
  const planeRef = useRef<SVGGElement>(null);
  const view = useRef<View>({ x: 0, y: 0, z: 1 });
  const pan = useRef<Pan | null>(null);
  const fingers = useRef(new Map<number, Point>());
  const pinch = useRef<Pinch | null>(null);
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const space = useRef(false);
  const anim = useRef(0);
  const edgeRaf = useRef(0);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [drag, setDrag] = useState<Drag | null>(null);
  // Under the pointer: the hole or off-board pin it would snap to, and the grid point (for placing).
  const [hover, setHover] = useState<{ end?: string; cell: Point } | null>(null);
  const place: Record<string, Spot> = model.spec?.layout?.breadboard?.place ?? {};
  const placements = [...d.placements.values()];
  const anchors = pinAnchors(placements);
  const defOf = (ref: string) => model.defs[d.parts.find((p) => p.ref === ref)?.part ?? ''];
  const viewKey = `proto.view.${model.file}`;

  // ---- camera plumbing ----
  const apply = () => {
    const { x, y, z } = view.current;
    const k = z * UNIT;
    planeRef.current?.setAttribute('transform', `translate(${x} ${y}) scale(${k})`);
    const svg = svgRef.current;
    if (svg) {
      svg.style.backgroundPosition = `${x}px ${y}px`;
      svg.style.backgroundSize = `${GRID * k}px ${GRID * k}px`;
    }
    onZoom(z);
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      try { localStorage.setItem(viewKey, JSON.stringify(view.current)); } catch { /* storage may be blocked */ }
    }, 300);
  };
  const setView = (v: View) => { cancelAnimationFrame(anim.current); view.current = v; apply(); };
  const animateTo = (to: View) => {
    cancelAnimationFrame(anim.current);
    const from = { ...view.current };
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / 260);
      const e = ease(t);
      view.current = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, z: from.z + (to.z - from.z) * e };
      apply();
      if (t < 1) anim.current = requestAnimationFrame(step);
    };
    anim.current = requestAnimationFrame(step);
  };
  const size = () => {
    const r = svgRef.current?.getBoundingClientRect();
    return r ? { w: r.width, h: r.height, left: r.left, top: r.top } : { w: 800, h: 600, left: 0, top: 0 };
  };
  /** The view that shows a world rectangle, centred with some breathing room. */
  const framing = (x0: number, y0: number, x1: number, y1: number, maxZ = 1.6): View => {
    const { w, h } = size();
    const padding = Math.min(80, w * 0.08);
    const z = clampZ(Math.min(maxZ, (w - padding * 2) / ((x1 - x0) * UNIT), (h - padding * 2) / ((y1 - y0) * UNIT)));
    const k = z * UNIT;
    return { z, x: (w - (x1 - x0) * k) / 2 - x0 * k, y: (h - (y1 - y0) * k) / 2 - y0 * k };
  };
  /** Zooms to `z`, keeping the world point under (cx, cy) on screen fixed. */
  const zoomAt = (z: number, cx: number, cy: number, animated = false) => {
    const { left, top } = size();
    const v = view.current;
    const px = cx - left, py = cy - top;
    const nz = clampZ(z), k = v.z * UNIT, nk = nz * UNIT;
    const wx = (px - v.x) / k, wy = (py - v.y) / k;
    const next = { z: nz, x: px - wx * nk, y: py - wy * nk };
    if (animated) animateTo(next); else setView(next);
  };
  const center = () => { const { w, h, left, top } = size(); return [left + w / 2, top + h / 2] as const; };

  // First paint: the remembered view for this project, or everything in frame.
  // A canvas that has no size yet (hidden, still laying out) waits until it does.
  useEffect(() => {
    let saved: View | null = null;
    try { saved = JSON.parse(localStorage.getItem(viewKey) ?? 'null'); } catch { /* ignore */ }
    if (saved && [saved.x, saved.y, saved.z].every(Number.isFinite)) { setView({ ...saved, z: clampZ(saved.z) }); return; }
    const svg = svgRef.current;
    if (!svg) return;
    const ro = new ResizeObserver(() => {
      const { w, h } = size();
      if (w < 50 || h < 50) return;
      ro.disconnect();
      fit(false);
    });
    ro.observe(svg);
    return () => ro.disconnect();
  }, [viewKey]);

  // Wheel: scroll pans, Ctrl/⌘ + wheel (and trackpad pinch, which arrives as Ctrl + wheel) zooms.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      if (e.ctrlKey || e.metaKey) {
        // A mouse wheel clicks in big steps (about 100 px); a trackpad pinch streams small ones.
        // Each wheel click is one gentle step, and a pinch zooms continuously.
        const dy = e.deltaY * scale;
        const factor = Math.abs(dy) >= 40 ? (dy < 0 ? 1.12 : 1 / 1.12) : Math.exp(-dy * 0.006);
        zoomAt(view.current.z * factor, e.clientX, e.clientY);
      } else {
        const dx = (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * scale;
        const dy = (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * scale;
        setView({ ...view.current, x: view.current.x - dx, y: view.current.y - dy });
      }
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  });

  // Hold Space to pan with the left button, as on any canvas.
  useEffect(() => {
    const typing = (e: KeyboardEvent) => !!(e.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable]');
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || typing(e)) return;
      e.preventDefault();
      if (!space.current) { space.current = true; svgRef.current?.classList.add('grab'); }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      space.current = false;
      svgRef.current?.classList.remove('grab');
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, []);

  useEffect(() => () => { cancelAnimationFrame(anim.current); cancelAnimationFrame(edgeRaf.current); clearTimeout(hold.current); }, []);

  // ---- picking and snapping ----
  const toWorld = (cx: number, cy: number): Point => {
    const m = planeRef.current?.getScreenCTM();
    if (!m) return { x: NaN, y: NaN };
    const p = new DOMPoint(cx, cy).matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  };
  const netOf = (end: string) => {
    const root = d.conn.ofEnd(end);
    for (const [net, roots] of d.netRoots) if (root && roots.has(root)) return net;
    return undefined;
  };
  const colorFor = (from: string, to: string) => (wireColor === 'auto' ? autoWireColor(from, to, netOf) : wireColor);
  const endPoint = (end: string): Point | undefined => {
    const e = parseEnd(end);
    if (e?.kind === 'pin') return anchors.get(`${e.ref}.${d.resolve(e.ref, e.pin) ?? e.pin}`)?.point;
    return e ? holePoint(e) : undefined;
  };
  const partDrop = (dr: Extract<Drag, { kind: 'part' }>) => {
    const pl = d.placements.get(dr.ref);
    const def = defOf(dr.ref);
    if (!pl || !def || !place[dr.ref]) return { delta: { x: 0, y: 0 } };
    return draggedSpot(dr.ref, def, place[dr.ref], pl, dr.raw, cols, takenHoles(placements, d.wires, { ref: dr.ref }));
  };
  // A wire end may land on any hole or off-board pin nothing else uses (its own old one included).
  const endAt = (p: Point, wire?: number) => {
    const end = nearestEnd(p, cols, placements);
    return end && !takenHoles(placements, d.wires, { wire }).has(end) ? end : undefined;
  };
  // While a wire is being dragged, draw the layout as it would be after the drop.
  function draggedWires(): Wire[] {
    if (drag?.kind === 'end') {
      const end = endAt(drag.point, drag.index);
      if (end) return d.wires.map((w) => (w.index === drag.index ? { ...w, [drag.end]: end } : w));
    } else if (drag?.kind === 'new' && drag.moved) {
      const to = endAt(drag.point);
      if (to && to !== drag.from) return [...d.wires, { from: drag.from, to, color: colorFor(drag.from, to), index: -1 }];
    }
    return d.wires;
  }
  const wires = drag ? draggedWires() : d.wires;

  // Everything worth seeing: the breadboard, every part (hanging off or beside it) and every wire bend.
  const routes = routeWires(wires, placements, d.resolve);
  const legs = placements.flatMap((p) => p.legs.map((l) => l.point));
  const bends = routes.flatMap((r) => r?.points ?? []);
  const bounds = {
    x0: Math.min(-2.4, ...legs.map((p) => p.x - 6.5), ...bends.map((p) => p.x - 0.6)),
    x1: Math.max(cols - 1 + 2.4, ...legs.map((p) => p.x + 6.5), ...bends.map((p) => p.x + 0.6)),
    y0: Math.min(-5.8, ...legs.map((p) => p.y - 6.5), ...bends.map((p) => p.y - 0.6)),
    y1: Math.max(16.8, ...legs.map((p) => p.y + 2), ...bends.map((p) => p.y + 0.6)),
  };
  const fit = (animated = true) => {
    const v = framing(bounds.x0, bounds.y0, bounds.x1, bounds.y1);
    if (animated) animateTo(v); else setView(v);
  };
  const focusRef = (ref: string) => {
    const pl = d.placements.get(ref);
    if (!pl) return;
    const xs = pl.legs.map((l) => l.point.x), ys = pl.legs.map((l) => l.point.y);
    animateTo(framing(Math.min(...xs) - 5, Math.min(...ys) - 6, Math.max(...xs) + 5, Math.max(...ys) + 3, 3));
  };
  camera.current = {
    zoomBy: (f) => zoomAt(view.current.z * f, ...center(), true),
    zoomTo: (z) => zoomAt(z, ...center(), true),
    fit: () => fit(true),
    focusRef,
  };


  let ghost: Placement | undefined;
  let ghostOk = false;
  const placingDef = placing ? defOf(placing) : undefined;
  if (placing && placingDef && hover) {
    const spot = dropSpot(placing, placingDef, hover.cell, cols, takenHoles(placements, d.wires));
    ghost = placePart(placing, placingDef, spot ?? { off: [hover.cell.x, hover.cell.y] }, cols).placement;
    ghostOk = !!spot;
  }

  const roots = focusRoots(d, focus);
  const rootsKey = [...roots].sort().join('|');
  // The board itself (about a thousand holes) only changes with the highlighted strips.
  const base = useMemo(() => <BoardBase cols={cols} roots={roots} d={d} />, [cols, rootsKey, d]);
  const specByRef = new Map(d.parts.map((p) => [p.ref, p]));
  const activeRefs = new Set<string>();
  if (focus) {
    if (focus.ref) activeRefs.add(focus.ref);
    for (const [ref, nets] of d.refNets) if ([...nets].some((n) => focus.nets.has(n))) activeRefs.add(ref);
  }
  const ordered = [...placements].sort((a, b) => order(model.defs[a.partId]) - order(model.defs[b.partId]));

  // ---- pointer handling ----
  const capture = (e: PointerEvent) => {
    try { svgRef.current?.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
  };
  const wantsPan = (e: PointerEvent) => e.button === 1 || ((space.current || hand) && e.button === 0);
  const startPan = (e: PointerEvent, click?: () => void) => {
    e.preventDefault();
    capture(e);
    pan.current = { x: e.clientX, y: e.clientY, vx: view.current.x, vy: view.current.y, moved: false, slop: e.pointerType === 'touch' ? 9 : 4, click };
    svgRef.current?.classList.add('panning');
  };
  const startWire = (from: string, p: Point) => setDrag({ kind: 'new', from, point: p, moved: false });
  /** A finger pans by default, since it can hardly miss the holes; held still on a free one, it draws a wire. */
  const panOrWire = (e: PointerEvent, end: string | undefined, p: Point, click: () => void) => {
    startPan(e, click);
    clearTimeout(hold.current);
    if (!end || !editable || placing || takenHoles(placements, d.wires).has(end)) return;
    hold.current = setTimeout(() => {
      if (!pan.current || pan.current.moved) return;
      pan.current = null;
      svgRef.current?.classList.remove('panning');
      startWire(end, p);
    }, HOLD_MS);
  };

  // ---- two fingers: pinch to zoom, move to pan ----
  // Seen on the way down, before the parts and wires under the fingers.
  const touchDown = (e: PointerEvent) => {
    if (e.pointerType !== 'touch') return;
    if (e.isPrimary) fingers.current.clear(); // a finger whose lift was never reported
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.current.size < 2) return;
    e.stopImmediatePropagation(); // the canvas's own handler included
    e.preventDefault();
    capture(e);
    clearTimeout(hold.current);
    cancelAnimationFrame(edgeRaf.current);
    cancelAnimationFrame(anim.current);
    pan.current = null;
    svgRef.current?.classList.remove('panning');
    setDrag(null); // whatever the first finger had begun is not carried out
    if (fingers.current.size === 2) pinch.current = { ...spread(), view: { ...view.current } };
  };
  const spread = () => {
    const [a, b] = [...fingers.current.values()];
    return { cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, gap: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) };
  };
  const touchMove = (e: PointerEvent): boolean => {
    if (!fingers.current.has(e.pointerId)) return false;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const from = pinch.current;
    if (!from) return false;
    const now = spread();
    const { left, top } = size();
    const z = clampZ(from.view.z * now.gap / from.gap);
    const f = z / from.view.z;
    // The spot that was between the fingers stays between them.
    setView({ z, x: now.cx - left - (from.cx - left - from.view.x) * f, y: now.cy - top - (from.cy - top - from.view.y) * f });
    return true;
  };
  const touchUp = (e: PointerEvent): boolean => {
    clearTimeout(hold.current);
    if (!fingers.current.delete(e.pointerId) || !pinch.current) return false;
    const [rest] = [...fingers.current.values()];
    if (fingers.current.size >= 2) pinch.current = { ...spread(), view: { ...view.current } };
    else {
      pinch.current = null;
      // The finger still down carries on panning, and lifting it is not a tap.
      if (rest) pan.current = { x: rest.x, y: rest.y, vx: view.current.x, vy: view.current.y, moved: true, slop: 0 };
    }
    return true;
  };

  // Dragging something near the edge of the canvas slides the view along under it.
  const edgePan = () => {
    cancelAnimationFrame(edgeRaf.current);
    const lp = lastPointer.current;
    if (!lp || !drag) return;
    const { w, h, left, top } = size();
    const sx = lp.x < left + EDGE ? 1 : lp.x > left + w - EDGE ? -1 : 0;
    const sy = lp.y < top + EDGE ? 1 : lp.y > top + h - EDGE ? -1 : 0;
    if (!sx && !sy) return;
    const tick = () => {
      setView({ ...view.current, x: view.current.x + sx * 10, y: view.current.y + sy * 10 });
      moveTo(lp.x, lp.y);
      edgeRaf.current = requestAnimationFrame(tick);
    };
    edgeRaf.current = requestAnimationFrame(tick);
  };

  const onDown = (e: PointerEvent) => {
    if (wantsPan(e)) return startPan(e);
    if (e.button !== 0) return;
    const p = toWorld(e.clientX, e.clientY);
    if (editable && placing) {
      const drop = () => {
        const spot = placingDef && dropSpot(placing, placingDef, { x: Math.round(p.x), y: Math.round(p.y) }, cols, takenHoles(placements, d.wires));
        if (spot) onEdit([placeOp(placing, spot)]).then((ok) => ok && onPlaced());
      };
      if (e.pointerType === 'touch') startPan(e, drop); else drop();
      return;
    }
    if (e.pointerType === 'touch') return panOrWire(e, nearestEnd(p, cols, placements, 0.6), p, onClear);
    const end = editable ? nearestEnd(p, cols, placements, 0.4) : undefined;
    if (end && !takenHoles(placements, d.wires).has(end)) { capture(e); startWire(end, p); return; }
    // Empty canvas: drag to look around, click to clear the selection.
    startPan(e, onClear);
  };

  const moveTo = (cx: number, cy: number) => {
    const p = toWorld(cx, cy);
    if (editable) {
      const end = nearestEnd(p, cols, placements);
      const cell = { x: Math.round(p.x), y: Math.round(p.y) };
      setHover((h) => (h && end === h.end && cell.x === h.cell.x && cell.y === h.cell.y ? h : { end, cell }));
    }
    setDrag((dr) => {
      if (!dr) return dr;
      if (dr.kind === 'part') {
        const raw = { x: p.x - dr.start.x, y: p.y - dr.start.y };
        return { ...dr, raw, moved: dr.moved || Math.hypot(raw.x, raw.y) * view.current.z * UNIT > 4 };
      }
      if (dr.kind === 'end') return { ...dr, point: p };
      return { ...dr, point: p, moved: dr.moved || nearestEnd(p, cols, placements) !== dr.from };
    });
  };

  const onMove = (e: PointerEvent) => {
    if (touchMove(e)) return;
    const pn = pan.current;
    if (pn) {
      if (Math.abs(e.clientX - pn.x) + Math.abs(e.clientY - pn.y) > pn.slop) pn.moved = true;
      else if (!pn.moved && e.pointerType === 'touch') return;
      setView({ ...view.current, x: pn.vx + e.clientX - pn.x, y: pn.vy + e.clientY - pn.y });
      return;
    }
    lastPointer.current = { x: e.clientX, y: e.clientY };
    moveTo(e.clientX, e.clientY);
    if (drag) edgePan();
  };

  const onUp = async (e: PointerEvent) => {
    if (touchUp(e)) return;
    cancelAnimationFrame(edgeRaf.current);
    const pn = pan.current;
    if (pn) {
      pan.current = null;
      svgRef.current?.classList.remove('panning');
      if (!pn.moved) pn.click?.();
      return;
    }
    const dr = drag;
    if (!dr) return;
    if (dr.kind === 'part') {
      if (!dr.moved) onPickRef(dr.ref);
      else {
        const { spot } = partDrop(dr);
        const def = defOf(dr.ref);
        if (spot && def) await onEdit(moveOps(dr.ref, def, spot, d.placements, d.wires, cols, d.resolve));
      }
    } else if (dr.kind === 'end') {
      const end = endAt(dr.point, dr.index);
      const w = d.wires.find((x) => x.index === dr.index);
      if (end && w && end !== w[dr.end]) await onEdit([{ op: 'wire', index: dr.index, [dr.end]: end }]);
    } else {
      const to = endAt(dr.point);
      if (!dr.moved) onClear();
      else if (to && to !== dr.from) await onEdit([{ op: 'add-wire', from: dr.from, to, color: colorFor(dr.from, to) }]);
    }
    setDrag(null);
  };

  const partDown = (ref: string) => (e: PointerEvent) => {
    if (wantsPan(e) || e.button !== 0 || placing) return; // let the canvas pan or place
    e.stopPropagation();
    if (!editable) return startPan(e, () => onPickRef(ref));
    const p = toWorld(e.clientX, e.clientY);
    // A finger moves a part only once it is selected, so looking around never shifts anything.
    if (e.pointerType === 'touch' && selected !== ref) {
      const pl = d.placements.get(ref);
      return panOrWire(e, pl?.offBoard ? nearestPin(p, [pl], 0.6) : undefined, p, () => onPickRef(ref));
    }
    capture(e);
    // On a part beside the board, pressing on a pin starts a jumper; anywhere else moves the part.
    const pin = d.placements.get(ref)?.offBoard ? nearestPin(p, [d.placements.get(ref)!], 0.35) : undefined;
    if (pin && !takenHoles(placements, d.wires).has(pin)) startWire(pin, p);
    else setDrag({ kind: 'part', ref, start: p, raw: { x: 0, y: 0 }, moved: false });
  };
  const endDown = (index: number, end: 'from' | 'to') => (e: PointerEvent) => {
    if (wantsPan(e) || e.button !== 0) return;
    e.stopPropagation();
    capture(e);
    setDrag({ kind: 'end', index, end, point: toWorld(e.clientX, e.clientY) });
  };
  const wireDown = (index: number) => (e: PointerEvent) => {
    if (wantsPan(e) || placing || e.button !== 0) return;
    e.stopPropagation();
    if (e.pointerType === 'touch') return startPan(e, () => onPickWire(index));
    onPickWire(index);
  };

  const dragging = drag?.kind === 'part' && drag.moved ? drag : undefined;
  const drop = dragging ? partDrop(dragging) : undefined;
  // Where the dragged part's legs will land: the part itself follows the pointer freely.
  const landing = dragging && drop?.spot ? placePart(dragging.ref, defOf(dragging.ref), drop.spot, cols).placement : undefined;
  const cursor = editable && hover?.end && drag?.kind !== 'part' ? endPoint(hover.end) : undefined;

  return (
    <svg
      ref={svgRef}
      class={`breadboard${editable ? ' editable' : ''}${placing ? ' placing' : ''}${hand ? ' hand' : ''}${drag ? ' dragging' : ''}`}
      onPointerDownCapture={touchDown}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={(e) => { if (!touchUp(e)) { pan.current = null; setDrag(null); svgRef.current?.classList.remove('panning'); } }}
      onPointerLeave={() => setHover(null)}
      onAuxClick={(e) => e.preventDefault()}
      role="img"
      aria-label={`Breadboard layout for ${model.spec?.project ?? 'project'}`}
    >
      <g ref={planeRef}>
        <g class="bb-card">{base}</g>
        {ordered.map((pl) => {
          const def = model.defs[pl.partId];
          const part = specByRef.get(pl.ref);
          if (!def || !part) return null;
          const dim = !!focus && !activeRefs.has(pl.ref);
          const moving = dragging?.ref === pl.ref;
          return (
            <g
              key={pl.ref}
              class={`part${pl.offBoard ? ' beside' : ''}${dim && !moving ? ' dim' : ''}${focus?.ref === pl.ref ? ' hovered' : ''}${selected === pl.ref ? ' selected' : ''}${moving ? ` moving${drop?.spot ? '' : ' invalid'}` : ''}`}
              transform={moving ? `translate(${dragging!.raw.x} ${dragging!.raw.y})` : undefined}
              onPointerEnter={(e) => { if (e.pointerType !== 'touch') onHoverRef(pl.ref); }}
              onPointerLeave={() => onHoverRef(null)}
              onPointerDown={partDown(pl.ref)}
              onDblClick={(e) => { e.stopPropagation(); focusRef(pl.ref); }}
            >
              {def.category === 'board'
                ? <DevBoard pl={pl} def={def} d={d} focus={focus} />
                : <SimplePart pl={pl} def={def} part={part} d={d} focus={focus} />}
            </g>
          );
        })}
        {landing ? (
          <g class="landing">{landing.legs.map((l, i) => <circle key={i} cx={l.point.x} cy={l.point.y} r={0.3} />)}</g>
        ) : null}
        {ghost && placingDef ? (
          <g class={`part moving${ghostOk ? '' : ' invalid'}`}>
            {placingDef.category === 'board'
              ? <DevBoard pl={ghost} def={placingDef} d={d} focus={null} />
              : <SimplePart pl={ghost} def={placingDef} part={specByRef.get(placing!)!} d={d} focus={null} />}
          </g>
        ) : null}
        {wires.map((w, i) => (
          <WireLine
            key={w.index}
            w={w}
            route={routes[i]}
            d={d}
            roots={roots}
            focused={!!focus}
            selected={selectedWire === w.index}
            filtered={w.index >= 0 && !shownKind(kinds.get(w.index))}
            editable={editable}
            onDown={wireDown(w.index)}
            onEndDown={endDown}
          />
        ))}
        {cursor ? <circle class="hole-cursor" cx={cursor.x} cy={cursor.y} r={0.34} /> : null}
      </g>
    </svg>
  );
}

function order(def?: PartDef): number {
  return def?.category === 'board' ? 0 : 1;
}

// ---- Breadboard itself ----

function BoardBase({ cols, roots, d }: { cols: number; roots: Set<string>; d: Derived }) {
  const right = cols - 1;
  const holes: JSX.Element[] = [];
  for (let c = 1; c <= cols; c++) {
    for (const [row, y] of Object.entries(ROW_Y)) {
      const lit = roots.has(d.conn.ofEnd(`${row}${c}`) ?? '');
      holes.push(<rect key={`${row}${c}`} class={`hole${lit ? ' lit' : ''}`} x={c - 1.19} y={y - 0.19} width={0.38} height={0.38} rx={0.06} />);
    }
    // Rails come in groups of five with a gap, like a real board.
    if (c % 6 === 0) continue;
    for (const [rail, y] of Object.entries(RAIL_Y)) {
      const lit = roots.has(d.conn.ofEnd(rail) ?? '');
      holes.push(<rect key={`${rail}${c}`} class={`hole${lit ? ' lit' : ''}`} x={c - 1.19} y={y - 0.19} width={0.38} height={0.38} rx={0.06} />);
    }
  }
  const labels: JSX.Element[] = [];
  for (const [row, y] of Object.entries(ROW_Y)) {
    labels.push(<text key={`l${row}`} class="bb-label" x={-1.35} y={y + 0.17}>{row}</text>);
    labels.push(<text key={`r${row}`} class="bb-label" x={right + 1.35} y={y + 0.17}>{row}</text>);
  }
  for (let c = 1; c <= cols; c++) {
    if (c !== 1 && c % 5 !== 0) continue;
    labels.push(<text key={`t${c}`} class="bb-label" x={c - 1} y={-1.3}>{c}</text>);
    labels.push(<text key={`b${c}`} class="bb-label" x={c - 1} y={12.65}>{c}</text>);
  }
  return (
    <g>
      <rect class="bb-body" x={-1.9} y={-5.3} width={right + 3.8} height={21.6} rx={0.5} />
      <rect class="bb-channel" x={-1.9} y={5.05} width={right + 3.8} height={0.9} />
      <line class="rail-plus" x1={-0.6} x2={right + 0.6} y1={-4.75} y2={-4.75} />
      <line class="rail-minus" x1={-0.6} x2={right + 0.6} y1={-2.3} y2={-2.3} />
      <line class="rail-minus" x1={-0.6} x2={right + 0.6} y1={13.3} y2={13.3} />
      <line class="rail-plus" x1={-0.6} x2={right + 0.6} y1={15.75} y2={15.75} />
      <text class="bb-rail-sign plus" x={-1.3} y={-3.75}>+</text>
      <text class="bb-rail-sign minus" x={-1.3} y={-2.75}>−</text>
      <text class="bb-rail-sign minus" x={-1.3} y={14.25}>−</text>
      <text class="bb-rail-sign plus" x={-1.3} y={15.25}>+</text>
      {holes}
      {labels}
    </g>
  );
}

// ---- Wires ----

interface WireProps {
  w: Wire;
  route?: Route;
  d: Derived;
  roots: Set<string>;
  focused: boolean;
  selected: boolean;
  /** Hidden by the wire filter: drawn as a faint ghost that can't be picked. */
  filtered: boolean;
  editable: boolean;
  onDown: (e: PointerEvent) => void;
  onEndDown: (index: number, end: 'from' | 'to') => (e: PointerEvent) => void;
}

function WireLine({ w, route, d, roots, focused, selected, filtered, editable, onDown, onEndDown }: WireProps) {
  if (!route) return null;
  const lit = roots.has(d.conn.ofEnd(w.from) ?? '');
  const color = WIRE_COLORS[w.color ?? ''] ?? '#9a6bd1';
  const ghost = w.index < 0;
  return (
    <g class={`wire${filtered ? ' filtered' : ''}${focused && !lit && !selected ? ' dim' : ''}${lit && !filtered ? ' lit' : ''}${selected ? ' selected' : ''}${ghost ? ' ghost' : ''}`}>
      <title>{`wire ${w.index + 1}: ${w.from} → ${w.to}`}</title>
      <path class="wire-shadow" d={route.path} />
      <path class="wire-core" d={route.path} stroke={color} />
      <circle class="wire-end" cx={route.a.x} cy={route.a.y} r={0.13} fill={color} />
      <circle class="wire-end" cx={route.b.x} cy={route.b.y} r={0.13} fill={color} />
      {ghost || filtered ? null : <path class="wire-hit" d={route.path} onPointerDown={onDown} />}
      {selected && editable && !filtered ? (
        <>
          <circle class="wire-handle" cx={route.a.x} cy={route.a.y} r={0.32} onPointerDown={onEndDown(w.index, 'from')} />
          <circle class="wire-handle" cx={route.b.x} cy={route.b.y} r={0.32} onPointerDown={onEndDown(w.index, 'to')} />
        </>
      ) : null}
    </g>
  );
}

// ---- Previews ----

/** True when the part library can draw this part on its own (the shelf shows the photo otherwise). */
export function canPreview(def: PartDef | undefined): boolean {
  return !!def && (!!def.headers || !!def.footprint || def.category === 'breadboard');
}

/** One part drawn on its own, as the board draws it, scaled to fit its box. */
export function PartPreview({ def, part }: { def: PartDef; part: Record<string, any> }) {
  const inner = useRef<SVGGElement>(null);
  const [box, setBox] = useState('0 0 10 10');
  const spec = { ...part, ref: '', part: def.id } as SpecPart;
  const d = { pinNet: new Map() } as unknown as Derived;
  let body: JSX.Element;
  if (def.category === 'breadboard') {
    const cols = def.breadboard?.columns ?? 30;
    body = <rect class="bb-preview" x={0} y={0} width={cols} height={cols * 0.33} rx={0.6} />;
  } else if (def.headers) {
    const rows = Object.values(def.headers);
    const gap = def.headerSpacing ?? 9;
    const legs = rows.flatMap((pins, r) => pins.map((pin, i) => ({ pin, point: { x: i, y: r === 0 ? gap : 0 }, hole: 'x' })));
    body = <DevBoard pl={{ ref: '', partId: def.id, rotate: 0, legs }} def={def} d={d} focus={null} />;
  } else {
    const names = def.legs ?? def.pins;
    const fp = def.footprint ?? names.map((_, i) => [i, 0] as [number, number]);
    const legs = names.map((pin, i) => ({ pin, point: { x: fp[i]?.[0] ?? i, y: fp[i]?.[1] ?? 0 }, hole: 'x' }));
    body = <SimplePart pl={{ ref: '', partId: def.id, rotate: 0, legs }} def={def} part={spec} d={d} focus={null} />;
  }
  // Fit the view to whatever was drawn, with a little air around it.
  useLayoutEffect(() => {
    const b = inner.current?.getBBox();
    if (b && b.width > 0) setBox(`${b.x - 0.8} ${b.y - 0.8} ${b.width + 1.6} ${b.height + 1.6}`);
  }, [def.id, JSON.stringify(part)]);
  return (
    <svg class="part-preview" viewBox={box} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      <g ref={inner} class="part">{body}</g>
    </svg>
  );
}

// ---- Dev boards ----

function shortPin(name: string): string {
  return /^GPIO\d+$/.test(name) ? name.slice(4) : name;
}

function DevBoard({ pl, def, d, focus }: { pl: Placement; def: PartDef; d: Derived; focus: Focus | null }) {
  const xs = pl.legs.map((l) => l.point.x);
  const ys = pl.legs.map((l) => l.point.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const vertical = pl.rotate === 90 || pl.rotate === 270;
  const pin1 = pl.legs[0].point;
  // The radio module sits past pin 1, at the antenna end.
  const antennaLow = vertical ? pin1.y === minY : pin1.x === minX;
  const ext = 4.6;
  const body = vertical
    ? { x: minX - 0.9, y: minY - 1 - (antennaLow ? ext : 0), w: maxX - minX + 1.8, h: maxY - minY + 2 + ext }
    : { x: minX - 1 - (antennaLow ? ext : 0), y: minY - 0.9, w: maxX - minX + 2 + ext, h: maxY - minY + 1.8 };
  const shield = vertical
    ? { x: body.x + 0.5, y: antennaLow ? body.y + 0.4 : body.y + body.h - 6.4, w: body.w - 1, h: 6 }
    : { x: antennaLow ? body.x + 0.4 : body.x + body.w - 6.4, y: body.y + 0.5, w: 6, h: body.h - 1 };
  const usb = vertical
    ? { x: (minX + maxX) / 2 - 0.8, y: antennaLow ? body.y + body.h - 0.6 : body.y - 0.4, w: 1.6, h: 1 }
    : { x: antennaLow ? body.x + body.w - 0.6 : body.x - 0.4, y: (minY + maxY) / 2 - 0.8, w: 1, h: 1.6 };

  return (
    <g>
      <title>{`${pl.ref} · ${def.name}`}</title>
      <rect class="pcb" x={body.x} y={body.y} width={body.w} height={body.h} rx={0.45} />
      <rect class="shield" x={shield.x} y={shield.y} width={shield.w} height={shield.h} rx={0.2} />
      <text class="shield-label" x={shield.x + shield.w / 2} y={shield.y + shield.h / 2 + 0.2}>ESP32</text>
      <rect class="usb" x={usb.x} y={usb.y} width={usb.w} height={usb.h} rx={0.15} />
      <text class="board-name" x={(minX + maxX) / 2} y={(minY + maxY) / 2 + 0.25}>{`${pl.ref} · ${def.name}`}</text>
      {pl.legs.map((leg, i) => {
        const net = d.pinNet.get(`${pl.ref}.${leg.pin}`);
        const lit = !!net && !!focus?.nets.has(net);
        // Labels sit inside the board, toward the other pin row.
        const inward = vertical ? (leg.point.x === minX ? 1 : -1) : (leg.point.y === minY ? 1 : -1);
        const lx = vertical ? leg.point.x + inward * 0.85 : leg.point.x;
        const ly = vertical ? leg.point.y + 0.15 : leg.point.y + inward * 0.85 + 0.15;
        return (
          <g key={i} class={`board-pin${net ? ' used' : ''}${lit ? ' lit' : ''}${leg.hole || pl.offBoard ? '' : ' off'}`}>
            <title>{`${pl.ref}.${leg.pin}${net ? ` → ${net}` : ''}${leg.hole ? ` (${leg.hole})` : pl.offBoard ? ' (beside the board; clip a jumper on)' : ' (off the breadboard)'}`}</title>
            <rect x={leg.point.x - 0.3} y={leg.point.y - 0.3} width={0.6} height={0.6} rx={0.1} />
            <text x={lx} y={ly} text-anchor={vertical ? (inward > 0 ? 'start' : 'end') : 'middle'}>{shortPin(leg.pin)}</text>
          </g>
        );
      })}
    </g>
  );
}

// ---- Everything else ----

function SimplePart({ pl, def, part, d, focus }: { pl: Placement; def: PartDef; part: SpecPart; d: Derived; focus: Focus | null }) {
  const legs = pl.legs;
  const first = legs[0].point;
  const last = legs[legs.length - 1].point;
  const boxed = def.id === 'pushbutton' || def.package === 'dip';
  const angle = legs.length > 1 && !boxed ? Math.atan2(last.y - first.y, last.x - first.x) : 0;
  const L = boxed ? 0 : Math.hypot(last.x - first.x, last.y - first.y);
  const { shape, center } = glyph(def, part, L, legs.length);
  const deg = (angle * 180) / Math.PI;
  // Ref label goes above the body, kept upright.
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const labelLocal = { x: center.x, y: center.y - center.r - 0.55 };
  const label = boxed
    ? { x: Math.min(...legs.map((l) => l.point.x)) + 1, y: Math.min(...legs.map((l) => l.point.y)) - 1.2 }
    : { x: first.x + labelLocal.x * cos - labelLocal.y * sin, y: first.y + labelLocal.x * sin + labelLocal.y * cos };

  return (
    <g>
      <title>{`${pl.ref} · ${def.name}${part.value ? ` ${part.value}` : ''}${part.color ? ` (${part.color})` : ''}`}</title>
      {def.id === 'pushbutton'
        ? <Button legs={legs.map((l) => l.point)} />
        : def.package === 'dip'
          ? <Chip legs={legs.map((l) => l.point)} name={def.name.split(' ')[0]} />
          : <g transform={`translate(${first.x} ${first.y}) rotate(${deg})`}>{shape}</g>}
      {legs.map((leg, i) => {
        const net = d.pinNet.get(`${pl.ref}.${leg.pin}`);
        const lit = !!net && !!focus?.nets.has(net);
        return (
          <circle key={i} class={`leg${lit ? ' lit' : ''}${leg.hole || pl.offBoard ? '' : ' off'}`} cx={leg.point.x} cy={leg.point.y} r={0.22}>
            <title>{`${pl.ref}.${leg.pin}${net ? ` → ${net}` : ' (no net)'}${leg.hole ? ` (${leg.hole})` : pl.offBoard ? ' (beside the board)' : ' (misses the breadboard)'}`}</title>
          </circle>
        );
      })}
      <text class="ref-label" x={label.x} y={label.y}>{pl.ref}</text>
    </g>
  );
}

function Button({ legs }: { legs: Point[] }) {
  const xs = legs.map((p) => p.x), ys = legs.map((p) => p.y);
  const x = Math.min(...xs) - 0.45, y = Math.min(...ys) - 0.45;
  const w = Math.max(...xs) - Math.min(...xs) + 0.9, h = Math.max(...ys) - Math.min(...ys) + 0.9;
  return (
    <g>
      <rect class="body-dark" x={x} y={y} width={w} height={h} rx={0.25} />
      <circle class="button-cap" cx={x + w / 2} cy={y + h / 2} r={Math.min(w, h) * 0.32} />
    </g>
  );
}

/** A DIP chip across the centre gap; the notch sits at the pin 1 end. */
function Chip({ legs, name }: { legs: Point[]; name: string }) {
  const xs = legs.map((p) => p.x), ys = legs.map((p) => p.y);
  const x = Math.min(...xs) - 0.4, y = Math.min(...ys) + 0.35;
  const w = Math.max(...xs) - Math.min(...xs) + 0.8, h = Math.max(...ys) - Math.min(...ys) - 0.7;
  const pin1 = legs[0];
  const notchX = Math.abs(pin1.x - Math.min(...xs)) < 0.01 ? x : x + w;
  return (
    <g>
      <g class="lead">{legs.map((p, i) => <line key={i} x1={p.x} y1={p.y} x2={p.x} y2={p.y < y ? y : y + h} />)}</g>
      <rect class="dip-body" x={x} y={y} width={w} height={h} rx={0.12} />
      <path class="dip-notch" d={`M ${notchX} ${y + h / 2 - 0.35} a 0.35 0.35 0 0 ${notchX === x ? 1 : 0} 0 0.7`} />
      <circle class="dip-dot" cx={pin1.x} cy={y + h - 0.35} r={0.14} />
      <text class="glyph-text light" x={x + w / 2} y={y + h / 2 + 0.16}>{name}</text>
    </g>
  );
}

/** Draws a part in its local frame: legs along +x from the origin, body toward -y. */
function glyph(def: PartDef, part: SpecPart, L: number, n: number): { shape: JSX.Element; center: { x: number; y: number; r: number } } {
  const mid = L / 2;
  const leads = (to: number) => (
    <g class="lead">{Array.from({ length: n }, (_, i) => {
      const x = n > 1 ? (L * i) / (n - 1) : 0;
      return <line key={i} x1={x} y1={0} x2={x} y2={to} />;
    })}</g>
  );
  switch (def.id) {
    case 'resistor': {
      const bands = resistorBands(parseResistance(part.value ?? ''));
      const bx = L * 0.22, bw = L * 0.56;
      return {
        center: { x: mid, y: 0, r: 0.4 },
        shape: (
          <g>
            <line class="lead" x1={0} y1={0} x2={L} y2={0} />
            <rect class="resistor-body" x={bx} y={-0.36} width={bw} height={0.72} rx={0.3} />
            {bands.map((c, i) => (
              <rect key={i} x={bx + bw * (i === 3 ? 0.8 : 0.16 + i * 0.17)} y={-0.36} width={bw * 0.08} height={0.72} fill={c} />
            ))}
          </g>
        ),
      };
    }
    case 'led': {
      const fill = LED_COLORS[part.color] ?? '#ff3b30';
      return {
        center: { x: mid, y: -1.15, r: 0.7 },
        shape: (
          <g>
            {leads(-0.6)}
            <circle class="led-dome" cx={mid} cy={-1.15} r={0.66} fill={fill} />
            <line class="led-flat" x1={L + 0.15} y1={-1.65} x2={L + 0.15} y2={-0.65} />
          </g>
        ),
      };
    }
    case 'led-rgb':
      return {
        center: { x: mid, y: -1.5, r: 0.95 },
        shape: (
          <g>
            {leads(-0.6)}
            <circle class="rgb-dome" cx={mid} cy={-1.5} r={0.95} />
            <circle cx={mid - 0.3} cy={-1.65} r={0.22} fill="#ff3b30" opacity={0.75} />
            <circle cx={mid + 0.3} cy={-1.65} r={0.22} fill="#34c759" opacity={0.75} />
            <circle cx={mid} cy={-1.25} r={0.22} fill="#2f7bff" opacity={0.75} />
          </g>
        ),
      };
    case 'capacitor-ceramic':
      return {
        center: { x: mid, y: -1.2, r: 0.7 },
        shape: <g>{leads(-0.6)}<ellipse class="ceramic" cx={mid} cy={-1.2} rx={0.95} ry={0.68} /></g>,
      };
    case 'capacitor-electrolytic':
      return {
        center: { x: mid, y: -1.5, r: 1 },
        shape: (
          <g>
            {leads(-0.6)}
            <circle class="electrolytic" cx={mid} cy={-1.5} r={1} />
            <path class="electrolytic-stripe" d={`M ${mid + 0.45} ${-2.4} A 1 1 0 0 1 ${mid + 0.45} ${-0.6}`} />
          </g>
        ),
      };
    case 'ldr':
      return {
        center: { x: mid, y: -1.3, r: 0.85 },
        shape: (
          <g>
            {leads(-0.6)}
            <circle class="ldr" cx={mid} cy={-1.3} r={0.85} />
            <path class="ldr-track" d={`M ${mid - 0.5} ${-1.6} h 1 M ${mid - 0.5} ${-1.3} h 1 M ${mid - 0.5} ${-1} h 1`} />
          </g>
        ),
      };
    case 'buzzer':
      return {
        center: { x: mid, y: -1.6, r: 1.4 },
        shape: (
          <g>
            {leads(-0.4)}
            <circle class="body-dark" cx={mid} cy={-1.6} r={1.4} />
            <circle class="buzzer-hole" cx={mid} cy={-1.6} r={0.25} />
            <text class="glyph-text light" x={0} y={-0.2}>+</text>
            <text class="glyph-text light" x={mid} y={-2.35}>{part.type ?? ''}</text>
          </g>
        ),
      };
    case 'potentiometer':
      return {
        center: { x: mid, y: -1.7, r: 1.2 },
        shape: (
          <g>
            {leads(-0.5)}
            <rect class="pot-body" x={-0.5} y={-2.9} width={L + 1} height={2.4} rx={0.3} />
            <circle class="pot-knob" cx={mid} cy={-1.7} r={0.8} />
            <line class="pot-mark" x1={mid} y1={-1.7} x2={mid + 0.45} y2={-2.25} />
          </g>
        ),
      };
    case 'slide-switch':
      return {
        center: { x: mid, y: -0.9, r: 0.6 },
        shape: (
          <g>
            {leads(-0.3)}
            <rect class="body-dark" x={-0.5} y={-1.5} width={L + 1} height={1.2} rx={0.15} />
            <rect class="slider" x={mid - 0.75} y={-1.25} width={0.6} height={0.7} rx={0.1} />
          </g>
        ),
      };
    case 'diode': {
      const bx = L * 0.3, bw = L * 0.4;
      return {
        center: { x: mid, y: 0, r: 0.35 },
        shape: (
          <g>
            <line class="lead" x1={0} y1={0} x2={L} y2={0} />
            <rect class="diode-glass" x={bx} y={-0.28} width={bw} height={0.56} rx={0.2} />
            <rect class="diode-band" x={bx + bw * 0.78} y={-0.28} width={bw * 0.14} height={0.56} />
          </g>
        ),
      };
    }
    case 'bs170':
      return {
        center: { x: mid, y: -1.2, r: 0.8 },
        shape: (
          <g>
            {leads(-0.5)}
            <path class="body-dark" d={`M ${-0.35} ${-0.5} h ${L + 0.7} v -0.8 a ${L / 2 + 0.35} ${L / 2 + 0.35} 0 0 0 ${-(L + 0.7)} 0 z`} />
            <text class="glyph-text light" x={mid} y={-0.75}>BS170</text>
          </g>
        ),
      };
    case 'toggle-switch':
      return {
        center: { x: mid, y: -1.6, r: 1.2 },
        shape: (
          <g>
            {leads(-0.5)}
            <rect class="body-dark" x={-0.6} y={-2.6} width={L + 1.2} height={2.1} rx={0.15} />
            <circle class="metal" cx={mid} cy={-1.55} r={0.75} />
            <line class="toggle-bat" x1={mid} y1={-1.55} x2={mid - 0.9} y2={-3.3} />
          </g>
        ),
      };
    case 'panel-pushbutton': {
      const fill = LED_COLORS[part.color] ?? '#d7372b';
      return {
        center: { x: mid, y: -1.7, r: 1.2 },
        shape: (
          <g>
            {leads(-0.6)}
            <circle class="metal" cx={mid} cy={-1.7} r={1.2} />
            <circle cx={mid} cy={-1.7} r={0.65} fill={fill} stroke="rgba(0,0,0,.35)" stroke-width={0.06} />
          </g>
        ),
      };
    }
    case 'lipo-cell':
    case 'battery-holder-18650':
    case 'battery-snap-9v':
      return batteryGlyph(def, part, L, mid);
    case 'usb-c-socket':
      return {
        center: { x: mid, y: -1.5, r: 1 },
        shape: (
          <g>
            <path class="wire-lead red" d={`M 0 0 V -0.9`} />
            <path class="wire-lead black" d={`M ${L} 0 V -0.9`} />
            <rect class="body-dark" x={mid - 1.3} y={-2.4} width={2.6} height={1.6} rx={0.25} />
            <rect class="usb-port" x={mid - 0.55} y={-1.85} width={1.1} height={0.45} rx={0.22} />
          </g>
        ),
      };
    default:
      return moduleGlyph(def, part, L, mid, leads);
  }
}

/** Cells and holders on red and black flying leads. */
function batteryGlyph(def: PartDef, part: SpecPart, L: number, mid: number) {
  const [w, h, cls, caption] =
    def.id === 'battery-holder-18650' ? [8, 2.4, 'holder', '18650']
    : def.id === 'battery-snap-9v' ? [2.4, 1.6, 'snap', '9V']
    : [5.2, 3.2, 'lipo', String(part.capacity ?? 'LiPo')];
  const y = -1.4 - h;
  return {
    center: { x: mid, y: y + h / 2, r: h / 2 + 0.2 },
    shape: (
      <g>
        <path class="wire-lead red" d={`M 0 0 V -1.4`} />
        <path class="wire-lead black" d={`M ${L} 0 V -1.4`} />
        <rect class={cls} x={mid - w / 2} y={y} width={w} height={h} rx={def.id === 'battery-snap-9v' ? 0.6 : 0.25} />
        {def.id === 'battery-snap-9v' ? (
          <g><circle class="metal" cx={mid - 0.6} cy={y + h / 2} r={0.4} /><circle class="metal" cx={mid + 0.6} cy={y + h / 2} r={0.4} /></g>
        ) : <text class={`glyph-text${cls === 'holder' ? ' light' : ''}`} x={mid} y={y + h / 2 + 0.16}>{caption}</text>}
      </g>
    ),
  };
}

/** Sensors, displays and modules: a labelled board behind a row of header pins. */
function moduleGlyph(def: PartDef, part: SpecPart, L: number, mid: number, leads: (to: number) => JSX.Element) {
  const size: Record<string, [number, number, string]> = {
    dht22: [3.2, 4.4, 'module-white'],
    'hc-sr04': [5.6, 3.4, 'module-blue'],
    ssd1306: [5.2, 4.8, 'module-blue'],
    sg90: [3.6, 3.4, 'module-blue'],
    'relay-module': [4.2, 5.4, 'module-blue'],
    ws2812: [Math.max(L + 1.4, 6), 1.6, 'module-strip'],
    // Real board sizes in 0.1" steps, from the inventory photos.
    'ssd1306-vcc': [5.2, 4.8, 'module-blue'],
    dht11: [5.4, 7, 'module-black'],
    rc522: [16, 23.6, 'module-blue'],
    gc9a01: [15, 16.4, 'module-blue'],
    'tft-35-spi': [22, 38, 'module-blue'],
    'ky-040': [7.4, 10.4, 'module-black'],
    'ky-023': [10.2, 13.4, 'module-black'],
    'relay-module-2ch': [15.4, 19.8, 'module-black'],
    lm2596: [17, 8.4, 'module-blue'],
    tp4056: [10.2, 6.8, 'module-blue'],
    'hc-sr501': [12.6, 9.6, 'module-green'],
    'ir-obstacle': [5.6, 12.4, 'module-blue'],
    'ldr-module': [5.6, 12.4, 'module-blue'],
  };
  const [w, h, cls] = size[def.id] ?? [L + 1.4, 2.4, 'module-blue'];
  const x = mid - w / 2, y = -0.45 - h;
  const pinLabels = (def.legs ?? []).map((pin, i) => {
    const px = def.legs!.length > 1 ? (L * i) / (def.legs!.length - 1) : 0;
    return <text key={i} class="pin-text" x={px} y={-0.75}>{pin}</text>;
  });
  let inner: JSX.Element | null = null;
  if (def.id === 'hc-sr04') {
    inner = <g><circle class="transducer" cx={mid - 1.35} cy={y + h / 2 - 0.2} r={1.05} /><circle class="transducer" cx={mid + 1.35} cy={y + h / 2 - 0.2} r={1.05} /></g>;
  } else if (def.id === 'ssd1306') {
    inner = <rect class="screen" x={x + 0.45} y={y + 0.45} width={w - 0.9} height={h - 1.7} rx={0.15} />;
  } else if (def.id === 'dht22') {
    inner = <g class="dht-grid">{[0, 1, 2, 3].map((r) => <line key={r} x1={x + 0.5} x2={x + w - 0.5} y1={y + 0.7 + r * 0.6} y2={y + 0.7 + r * 0.6} />)}</g>;
  } else if (def.id === 'relay-module') {
    inner = <rect class="relay-cube" x={x + 0.5} y={y + 0.5} width={w - 1} height={h * 0.45} rx={0.15} />;
  } else if (def.id === 'ws2812') {
    const count = Math.min(Number(part.leds) || 1, 6);
    inner = <g>{Array.from({ length: count }, (_, i) => <rect key={i} class="strip-led" x={x + 0.5 + i * ((w - 1) / count)} y={y + 0.35} width={0.9} height={0.9} rx={0.1} />)}</g>;
  } else if (def.id === 'sg90') {
    inner = <ellipse class="servo-horn" cx={mid} cy={y + 1} rx={1.5} ry={0.35} />;
  } else if (def.id === 'ssd1306-vcc') {
    inner = <rect class="screen" x={x + 0.45} y={y + 0.45} width={w - 0.9} height={h - 1.7} rx={0.15} />;
  } else if (def.id === 'dht11') {
    inner = <g><rect class="dht11-cage" x={x + 0.7} y={y + 0.5} width={w - 1.4} height={h - 2.2} rx={0.25} />
      <g class="dht-grid dark">{[0, 1, 2, 3].map((r) => <line key={r} x1={x + 1.3} x2={x + w - 1.3} y1={y + 1.2 + r * 0.9} y2={y + 1.2 + r * 0.9} />)}</g></g>;
  } else if (def.id === 'rc522') {
    inner = <g class="coil">{[0, 1, 2].map((k) => <rect key={k} x={x + 1.2 + k * 0.7} y={y + 1.2 + k * 0.7} width={w - 2.4 - k * 1.4} height={h - 9 - k * 1.4} rx={1} />)}
      <circle class="crystal" cx={x + w - 2} cy={y + h - 4} r={0.9} /></g>;
  } else if (def.id === 'gc9a01') {
    inner = <circle class="screen" cx={mid} cy={y + 7.4} r={6.8} />;
  } else if (def.id === 'tft-35-spi') {
    inner = <rect class="screen" x={x + 1} y={y + 1} width={w - 2} height={h - 4.4} rx={0.3} />;
  } else if (def.id === 'ky-040') {
    inner = <g><rect class="metal" x={mid - 2.4} y={y + 1.4} width={4.8} height={4.8} rx={0.3} /><circle class="knob" cx={mid} cy={y + 3.8} r={1.4} /></g>;
  } else if (def.id === 'ky-023') {
    inner = <g><rect class="joy-base" x={mid - 3.6} y={y + 1.4} width={7.2} height={7.2} rx={0.6} /><circle class="knob" cx={mid} cy={y + 5} r={2.6} /></g>;
  } else if (def.id === 'relay-module-2ch') {
    inner = <g>{[0, 1].map((k) => <rect key={k} class="relay-cube" x={x + 0.9 + k * (w / 2 - 0.4)} y={y + 2.6} width={w / 2 - 1.4} height={9} rx={0.2} />)}
      {[0, 1].map((k) => <rect key={`t${k}`} class="terminal" x={x + 1.2 + k * (w / 2 - 0.4)} y={y + 0.4} width={w / 2 - 2} height={1.8} rx={0.1} />)}</g>;
  } else if (def.id === 'lm2596') {
    inner = <g><rect class="body-dark" x={x + 4.2} y={y + 1} width={3.6} height={3.8} rx={0.2} /><circle class="coil-round" cx={x + 10.6} cy={y + 4.6} r={2.2} />
      <circle class="cap-can" cx={x + 2} cy={y + 4} r={1.5} /><circle class="cap-can" cx={x + w - 2.2} cy={y + 4} r={1.5} /><rect class="trimmer" x={x + 9.6} y={y + 0.6} width={2.4} height={1.2} rx={0.1} /></g>;
  } else if (def.id === 'tp4056') {
    inner = <g><rect class="metal" x={x + w - 3.4} y={y + h / 2 - 1.5} width={3.6} height={3} rx={0.6} /><rect class="body-dark" x={x + 3.4} y={y + 2} width={2.4} height={2.6} rx={0.1} /></g>;
  } else if (def.id === 'hc-sr501') {
    inner = <circle class="pir-dome" cx={mid} cy={y + h / 2} r={4.2} />;
  } else if (def.id === 'ir-obstacle') {
    inner = <g><circle class="ir-rx" cx={mid - 1.2} cy={y + 1} r={1} /><circle class="ir-tx" cx={mid + 1.2} cy={y + 1} r={1} /><rect class="trimmer" x={mid - 1.6} y={y + 5} width={1.8} height={1.8} rx={0.1} /></g>;
  } else if (def.id === 'ldr-module') {
    inner = <g><circle class="ldr" cx={mid} cy={y + 1} r={0.9} /><rect class="trimmer" x={mid - 1.6} y={y + 5} width={1.8} height={1.8} rx={0.1} /></g>;
  }
  const caption = def.id === 'ws2812' ? `${part.leds ?? '?'} LEDs`
    : (def.id === 'relay-module' || def.id === 'relay-module-2ch') && part.trigger ? `${part.trigger} trigger`
    : def.id === 'ssd1306' || def.id === 'ssd1306-vcc' ? (part.i2c ?? '')
    : def.id === 'tft-35-spi' && part.driver && part.driver !== 'unknown' ? String(part.driver).toUpperCase()
    : '';
  return {
    center: { x: mid, y: y + h / 2, r: h / 2 + 0.2 },
    shape: (
      <g>
        {leads(-0.45)}
        <rect class={cls} x={x} y={y} width={w} height={h} rx={0.3} />
        {inner}
        {caption ? <text class="glyph-text light" x={mid} y={y + h - 1.1}>{caption}</text> : null}
        {pinLabels}
      </g>
    ),
  };
}
