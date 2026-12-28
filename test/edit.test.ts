import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { ROOT } from '../src/library.ts';
import { applyEdits, EditError } from '../src/edit.ts';

const nightLight = readFileSync(join(ROOT, 'test/fixtures/night-light.yaml'), 'utf8');
const lines = (s: string) => s.split('\n');
/** Lines that differ between two texts of equal length. */
const changed = (a: string, b: string) => lines(a).map((l, i) => [l, lines(b)[i]]).filter(([x, y]) => x !== y);

test('moving a part rewrites only its own entry', () => {
  const out = applyEdits(nightLight, [{ op: 'place', ref: 'SW1', at: 'e44' }]);
  assert.deepEqual(changed(nightLight, out), [['      SW1: { at: e40 }', '      SW1: { at: e44 }']]);
  const outList = applyEdits(nightLight, [{ op: 'place', ref: 'R1', at: ['g31', 'g35'] }]);
  assert.deepEqual(changed(nightLight, outList), [['      R1:  { at: [g30, g34] }', '      R1:  { at: [g31, g35] }']]);
});

test('rotation is written only when it is not zero', () => {
  const out = applyEdits(nightLight, [{ op: 'place', ref: 'SW1', at: 'e40', rotate: 90 }]);
  assert.match(out, /SW1: \{ at: e40, rotate: 90 \}/);
  assert.match(applyEdits(out, [{ op: 'place', ref: 'SW1', at: 'e40', rotate: 0 }]), /SW1: \{ at: e40 \}\n/);
});

test('placing a new part adds a line at the same indent', () => {
  const spec = nightLight.replace('      RV1: { at: [h48, h49, h50] }\n', '');
  const out = applyEdits(spec, [{ op: 'place', ref: 'RV1', at: 'h48' }]);
  assert.match(out, /\n      SW1: \{ at: e40 \}\n      RV1: \{ at: h48 \}\n    wires:/);
  assert.deepEqual(parse(out).layout.breadboard.place.RV1, { at: 'h48' });
});

test('unplace removes the whole line', () => {
  const out = applyEdits(nightLight, [{ op: 'unplace', ref: 'SW1' }]);
  assert.equal(out, nightLight.replace('      SW1: { at: e40 }\n', ''));
});

test('wire edits keep the trailing comment', () => {
  const out = applyEdits(nightLight, [{ op: 'wire', index: 0, to: 'f31', color: 'green' }]);
  assert.deepEqual(changed(nightLight, out), [[
    '      - { from: j4,  to: f30, color: yellow }       # GPIO4 -> R1',
    '      - { from: j4, to: f31, color: green }       # GPIO4 -> R1',
  ]]);
});

test('adding and deleting wires', () => {
  const added = applyEdits(nightLight, [{ op: 'add-wire', from: 'a50', to: 'top-@50', color: 'black' }]);
  assert.ok(added.endsWith('# board GND -> GND rail\n      - { from: a50, to: top-@50, color: black }\n'));
  const wires = parse(added).layout.breadboard.wires;
  assert.equal(wires.length, 10);
  const removed = applyEdits(nightLight, [{ op: 'delete-wire', index: 1 }]);
  assert.ok(!removed.includes('D1 cathode'));
  assert.equal(parse(removed).layout.breadboard.wires.length, 8);
  assert.equal(lines(removed).length, lines(nightLight).length - 1);
});

test('first wire in a spec without wires', () => {
  const spec = 'spec: 1\nproject: x\nlayout:\n  breadboard:\n    board: half\n    place: { U1: { at: i1 } }\n';
  const out = applyEdits(spec, [{ op: 'add-wire', from: 'a1', to: 'a5', color: 'red' }, { op: 'place', ref: 'R1', at: 'g3' }]);
  assert.deepEqual(parse(out).layout.breadboard, {
    board: 'half',
    place: { U1: { at: 'i1' }, R1: { at: 'g3' } },
    wires: [{ from: 'a1', to: 'a5', color: 'red' }],
  });
  assert.match(out, /- \{ from: a1, to: a5, color: red \}/);
});

test('bad edits are refused', () => {
  assert.throws(() => applyEdits(nightLight, [{ op: 'wire', index: 40, to: 'a1' }]), EditError);
  assert.throws(() => applyEdits('spec: 1\n', [{ op: 'place', ref: 'R1', at: 'a1' }]), EditError);
});

test('moving a part off the board and back', () => {
  const off = applyEdits(nightLight, [{ op: 'place', ref: 'U1', off: [-26, 10] }]);
  assert.deepEqual(changed(nightLight, off), [['      U1:  { at: i1 }', '      U1:  { off: [-26, 10] }']]);
  const back = applyEdits(off, [{ op: 'place', ref: 'U1', at: 'i1' }]);
  assert.equal(back, nightLight);
  assert.match(applyEdits(nightLight, [{ op: 'wire', index: 0, from: 'U1.GPIO4' }]), /- \{ from: U1\.GPIO4, to: f30, color: yellow \}/);
});
