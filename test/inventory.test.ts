import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyInventoryEdits, stepQty, validQty } from '../src/inventory-edit.ts';
import { binNames } from '../src/model.ts';
import { EditError } from '../src/edit.ts';

const TEXT = `# inventory.yaml
#
# Bins:
#   A — Dev boards
#   B — Resistors

# A — Dev boards
- { part: esp32-doit-devkit-v1, qty: 1, bin: A }   # micro-USB
- { part: resistor, value: 220R, qty: "~9", bin: B }
- { part: led, color: red, qty: some, bin: E }
- part: jumper
  bin: L
`;

test('a qty edit changes only that value', () => {
  const next = applyInventoryEdits(TEXT, [{ op: 'qty', index: 0, qty: 3 }]);
  assert.equal(next, TEXT.replace('qty: 1,', 'qty: 3,'));
});

test('"~N" stays quoted and "some" stays plain', () => {
  const approx = applyInventoryEdits(TEXT, [{ op: 'qty', index: 1, qty: '~8' }]);
  assert.ok(approx.includes('value: 220R, qty: "~8", bin: B'));
  const some = applyInventoryEdits(TEXT, [{ op: 'qty', index: 0, qty: 'some' }]);
  assert.ok(some.includes('{ part: esp32-doit-devkit-v1, qty: some, bin: A }   # micro-USB'));
});

test('an entry without qty gets one, and comments survive', () => {
  const next = applyInventoryEdits(TEXT, [{ op: 'qty', index: 3, qty: 20 }]);
  assert.ok(/part: jumper\n\s+bin: L\n\s+qty: 20/.test(next), next);
  assert.ok(next.includes('# A — Dev boards'));
  assert.ok(next.includes('# micro-USB'));
});

test('bad edits are refused', () => {
  assert.throws(() => applyInventoryEdits(TEXT, [{ op: 'qty', index: 9, qty: 1 }]), EditError);
  assert.throws(() => applyInventoryEdits(TEXT, [{ op: 'qty', index: 0, qty: -1 }]), EditError);
  assert.throws(() => applyInventoryEdits(TEXT, [{ op: 'qty', index: 0, qty: 'lots' }]), EditError);
});

test('stepQty and validQty', () => {
  assert.equal(stepQty(2, -1), 1);
  assert.equal(stepQty(0, -1), 0);
  assert.equal(stepQty('~5', 1), '~6');
  assert.equal(stepQty('some', 1), undefined);
  assert.ok(validQty(0) && validQty('~3') && validQty('some'));
  assert.ok(!validQty(1.5) && !validQty('3') && !validQty(-2));
});

test('bin names come from the header; later section comments do not override them', () => {
  assert.deepEqual(binNames(TEXT), { A: 'Dev boards', B: 'Resistors' });
});

test('slugify turns a title into a project folder name', async () => {
  const { slugify } = await import('../src/new-project.ts');
  assert.equal(slugify('Plant Sensor v2!'), 'plant-sensor-v2');
  assert.equal(slugify('  Café  lights '), 'cafe-lights');
});
