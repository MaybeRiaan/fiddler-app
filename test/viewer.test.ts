import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { loadLibrary, ROOT } from '../src/library.ts';
import { buildModel } from '../src/model.ts';
import { derive, resistorBands, bandName, focusRoots, wireKinds } from '../viewer/derive.ts';
import { routeWires } from '../viewer/routing.ts';
import { snap, nearestHole, nearestEnd, movedSpot, rotatedSpot, draggedSpot, besideSpot, moveOps, autoWireColor, takenHoles } from '../viewer/editing.ts';

const lib = loadLibrary();
const nightLight = buildModel(join(ROOT, 'test/fixtures/night-light.yaml'), 'night-light', lib, false);
const demo = buildModel(join(ROOT, 'test/fixtures/parts-demo.yaml'), 'parts-demo', lib, false);

test('model ships only the part definitions the spec uses', () => {
  assert.deepEqual(Object.keys(nightLight.defs).sort(), [
    'breadboard-full', 'breadboard-half', 'esp32-s3-devkitc-1', 'led', 'potentiometer', 'pushbutton', 'resistor',
  ]);
});

test('model resolves pin aliases in nets', () => {
  const vin = demo.nets.find((n) => n.name === '5V')!.pins[0];
  assert.deepEqual(vin, { ref: 'U1', pin: 'VIN', raw: 'U1.VIN' });
});

test('every part in both example specs gets placed', () => {
  for (const model of [nightLight, demo]) {
    const d = derive(model);
    assert.deepEqual(d.problems, []);
    assert.deepEqual(d.unplaced, []);
    assert.equal(d.placements.size, d.parts.length);
  }
});

test('a net lights the strips its legs sit in, joined through wires', () => {
  const d = derive(nightLight);
  const roots = focusRoots(d, { nets: new Set(['LED_DRIVE']) });
  assert.ok(roots.has(d.conn.ofEnd('j4')!));   // GPIO4's strip
  assert.ok(roots.has(d.conn.ofEnd('f30')!));  // R1.1's strip, reached by the yellow wire
  assert.ok(!roots.has(d.conn.ofEnd('h34')!)); // R1.2 is on LED_A
});

test('resistor colour bands', () => {
  const [black, brown, red, orange, yellow, , , violet] = ['#1b1b1b', '#7a4a1c', '#d33a2c', '#ef8a1a', '#f2d22e', '#3d9a3d', '#2f5fd0', '#8a4fc2'];
  const gold = '#c9a43a';
  assert.deepEqual(resistorBands(220), [red, red, brown, gold]);
  assert.deepEqual(resistorBands(4700), [yellow, violet, red, gold]);
  assert.deepEqual(resistorBands(10_000), [brown, black, orange, gold]);
  assert.deepEqual(resistorBands(4.7), [yellow, violet, gold, gold]);
  assert.deepEqual(resistorBands(undefined), []);
});

test('wires route as straight drops or right-angle runs along lanes', () => {
  for (const model of [nightLight, demo]) {
    const d = derive(model);
    const routes = routeWires(d.wires, d.placements.values());
    assert.equal(routes.length, d.wires.length);
    for (const r of routes) {
      assert.ok(r, 'every wire in the demos routes');
      // Every segment is horizontal or vertical.
      for (let i = 1; i < r.points.length; i++) {
        const [p, q] = [r.points[i - 1], r.points[i]];
        assert.ok(p.x === q.x || p.y === q.y);
      }
    }
  }
});

test('overlapping wires in one channel get separate lanes', () => {
  const d = derive(nightLight);
  const routes = routeWires(d.wires, d.placements.values());
  // GPIO4 -> R1, GPIO5 -> SW1 and GPIO6 -> RV1 all leave the board along the bottom.
  const lanes = [0, 2, 4].map((i) => routes[i]!.points[1].y);
  assert.equal(new Set(lanes).size, 3);
  // The shortest run hugs row j; longer ones nest outside it.
  assert.ok(lanes[0] < lanes[1] && lanes[1] < lanes[2]);
  // A wire straight down into the rail stays straight.
  assert.equal(routes[1]!.points.length, 2);
});

test('band names follow the colour code', () => {
  assert.deepEqual(resistorBands(220).map(bandName), ['red', 'red', 'brown', 'gold']);
});

test('editing geometry: snapping, moves and turns', () => {
  const d = derive(nightLight);
  const r1 = d.placements.get('R1')!;
  assert.deepEqual(snap({ x: 3.4, y: 5.8 }), { x: 3, y: 7 }); // the centre gap snaps to row f
  assert.equal(nearestHole({ x: 9.1, y: 4.2 }, 63), 'e10');
  assert.equal(nearestHole({ x: 9.5, y: 4.2 }, 63, 0.4), undefined);
  assert.deepEqual(movedSpot({ at: ['g30', 'g34'] }, r1, { x: 2, y: -1 }, 63), { at: ['f32', 'f36'] });
  assert.equal(movedSpot({ at: ['g30', 'g34'] }, r1, { x: 0, y: -2 }, 63), undefined); // into the gap
  // A clockwise turn would leave the board, so the resistor flips round instead.
  assert.deepEqual(rotatedSpot('R1', lib.get('resistor')!, { at: ['g30', 'g34'] }, r1, 63), { at: ['g30', 'g26'] });
  const sw1 = d.placements.get('SW1')!;
  const turned = rotatedSpot('SW1', lib.get('pushbutton')!, { at: 'e40' }, sw1, 63);
  assert.ok(turned && !Array.isArray(turned.at) && turned.rotate);
  assert.equal(autoWireColor('j1', 'bottom-@5', () => undefined), 'black');
  assert.equal(autoWireColor('j1', 'j9', (h) => (h === 'j1' ? '5V' : undefined)), 'orange');
});

test('edits refuse holes that are already in use', () => {
  const d = derive(nightLight);
  const r1 = d.placements.get('R1')!;
  const taken = takenHoles(d.placements.values(), d.wires, { ref: 'R1' });
  assert.ok(taken.has('h34') && taken.has('j4') && !taken.has('g30'));
  // One column right is free; one row down puts R1's second leg on D1's anode in h34.
  assert.ok(movedSpot({ at: ['g30', 'g34'] }, r1, { x: 1, y: 0 }, 63, taken));
  assert.equal(movedSpot({ at: ['g30', 'g34'] }, r1, { x: 0, y: 1 }, 63, taken), undefined);
});

const beside = buildModel(join(ROOT, 'test/fixtures/night-light-beside.yaml'), 'night-light-beside', lib, false);

test('a board beside the breadboard: pins light up and jumpers route through the channels', () => {
  const d = derive(beside);
  const u1 = d.placements.get('U1')!;
  assert.ok(u1.offBoard && u1.legs.every((l) => !l.hole));
  // GND reaches the board's own pin and the rail through the jumper.
  assert.ok(d.netRoots.get('GND')!.has(d.conn.ofEnd('U1.GND')!));
  assert.equal(d.conn.ofEnd('U1.GND'), d.conn.ofEnd('bottom-@22'));
  const routes = routeWires(d.wires, d.placements.values(), d.resolve);
  const gpio4 = routes[0]!;
  assert.deepEqual(gpio4.a, u1.legs.find((l) => l.pin === 'GPIO4')!.point);
  // Down out of the pin into the channel below row j, across, up into f30.
  assert.ok(gpio4.points[1].y > 11 && gpio4.points[1].y < 14);
  assert.equal(gpio4.points[1].x, gpio4.a.x);
});

test('dragging parts on and off the board', () => {
  const d = derive(nightLight);
  const sw1 = d.placements.get('SW1')!;
  const taken = takenHoles(d.placements.values(), d.wires, { ref: 'SW1' });
  const button = lib.get('pushbutton')!;
  // A small drag stays in holes; a long one to the left clears the board and sits beside it.
  assert.deepEqual(draggedSpot('SW1', button, { at: 'e40' }, sw1, { x: 2.2, y: 0.1 }, 63, taken).spot, { at: 'e42', rotate: undefined });
  assert.deepEqual(draggedSpot('SW1', button, { at: 'e40' }, sw1, { x: -46, y: 0 }, 63, taken).spot, { off: [-7, 4], rotate: undefined });
  // Half over the edge is refused.
  assert.equal(draggedSpot('SW1', button, { at: 'e40' }, sw1, { x: -40, y: 0 }, 63, taken).spot, undefined);
  // The board moves beside the breadboard with its pin 1 level with where it was.
  const s3 = lib.get('esp32-s3-devkitc-1')!;
  assert.deepEqual(besideSpot('U1', s3, d.placements.get('U1')!, 63), { off: [-26, 10], rotate: undefined });
  // Jumper ends snap to off-board pins before holes.
  const b = derive(beside);
  const pin = b.placements.get('U1')!.legs.find((l) => l.pin === 'GPIO7')!.point;
  assert.equal(nearestEnd({ x: pin.x + 0.2, y: pin.y }, 63, b.placements.values()), 'U1.GPIO7');
  assert.ok(takenHoles(b.placements.values(), b.wires).has('U1.GND'));
});

test('moving the board off and back carries its wires', () => {
  const d = derive(nightLight);
  const s3 = lib.get('esp32-s3-devkitc-1')!;
  const off = moveOps('U1', s3, { off: [-26, 10] }, d.placements, d.wires, 63, d.resolve);
  // The same five jumpers as the hand-made beside fixture, in one edit with the move.
  assert.deepEqual(off, [
    { op: 'place', ref: 'U1', at: undefined, off: [-26, 10], rotate: undefined },
    { op: 'wire', index: 0, from: 'U1.GPIO4' },
    { op: 'wire', index: 2, from: 'U1.GPIO5' },
    { op: 'wire', index: 4, from: 'U1.GPIO6' },
    { op: 'wire', index: 5, from: 'U1.3V3' },
    { op: 'wire', index: 8, from: 'U1.GND' },
  ]);
  const b = derive(beside);
  const back = moveOps('U1', s3, { at: 'i1' }, b.placements, b.wires, 63, b.resolve);
  assert.deepEqual(back.slice(1).map((o) => o.op === 'wire' && o.from), ['j4', 'j5', 'j6', 'j1', 'j22']);
});

test('wire kinds for the canvas filter', () => {
  const kinds = (model: typeof demo) => {
    const d = derive(model);
    const k = wireKinds(model, d);
    return (from: string) => [...k.get(d.wires.find((w) => w.from === from)!.index)!].sort();
  };
  const demoKind = kinds(demo);
  assert.deepEqual(demoKind('j14'), ['ground']);      // board GND to the - rail
  assert.deepEqual(demoKind('j15'), ['power']);       // VIN to the + rail
  assert.deepEqual(demoKind('a2'), ['bus']);          // GPIO22 to the OLED's SCL
  assert.deepEqual(demoKind('j8'), ['signal']);       // GPIO25 to R1
  const besideKind = kinds(beside);
  assert.deepEqual(besideKind('U1.GND'), ['ground', 'jumper']);
  // A wire between two empty strips carries nothing.
  const loose = buildModel(join(ROOT, 'test/fixtures/night-light.yaml'), 'x', lib, false);
  loose.spec.layout.breadboard.wires.push({ from: 'a60', to: 'a62' });
  assert.deepEqual(kinds(loose)('a60'), ['loose']);
});
