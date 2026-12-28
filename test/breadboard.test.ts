import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadLibrary } from '../src/library.ts';
import { placePart, connectLayout, pointHole } from '../src/breadboard.ts';

const lib = loadLibrary();

test('pointHole maps rows across the centre gap', () => {
  assert.equal(pointHole({ x: 0, y: 0 }, 63), 'a1');
  assert.equal(pointHole({ x: 9, y: 4 }, 63), 'e10');
  assert.equal(pointHole({ x: 9, y: 5 }, 63), undefined); // the gap
  assert.equal(pointHole({ x: 9, y: 7 }, 63), 'f10');
  assert.equal(pointHole({ x: 4, y: -4 }, 63), 'top+@5');
  assert.equal(pointHole({ x: 63, y: 0 }, 63), undefined);
});

test('board anchored at i1 puts J1 on row i and J3 on row a', () => {
  const { placement, problems } = placePart('U1', lib.get('esp32-s3-devkitc-1')!, { at: 'i1' }, 63);
  assert.deepEqual(problems, []);
  const legs = placement!.legs;
  assert.equal(legs.length, 44);
  assert.deepEqual(legs[3], { pin: 'GPIO4', point: { x: 3, y: 10 }, hole: 'i4' });
  assert.equal(legs.find((l) => l.pin === 'GPIO1')?.hole, 'a4');
});

test('rotating a board 180 runs its pins the other way', () => {
  const { placement } = placePart('U1', lib.get('esp32-doit-devkit-v1')!, { at: 'b15', rotate: 180 }, 63);
  assert.equal(placement!.legs[0].hole, 'b15');
  assert.equal(placement!.legs[14].hole, 'b1');
  assert.equal(placement!.legs[15].hole, 'i15'); // second header, 9 rows away
});

test('button anchored at e40 straddles the gap', () => {
  const { placement } = placePart('SW1', lib.get('pushbutton')!, { at: 'e40' }, 63);
  assert.deepEqual(placement!.legs.map((l) => `${l.pin}@${l.hole}`), ['1@e40', '2@e42', '1@f40', '2@f42']);
});

test('connectivity joins strips through wires and rails', () => {
  const c = connectLayout([{ from: 'j4', to: 'f30' }, { from: 'j1', to: 'bottom+@48' }, { from: 'j48', to: 'bottom+' }], []);
  assert.equal(c.ofEnd('g4'), c.ofEnd('h30'));
  assert.notEqual(c.ofEnd('a4'), c.ofEnd('g4'));
  assert.equal(c.ofEnd('f1'), c.ofEnd('i48'));
});
