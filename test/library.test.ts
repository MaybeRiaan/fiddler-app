import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadLibrary, resolvePin, ROOT } from '../src/library.ts';
import { catalogueMarkdown } from '../src/catalogue.ts';
import { parseResistance, parseResistanceRange } from '../src/values.ts';
import { parseHole } from '../src/holes.ts';

const lib = loadLibrary();

test('board header pin counts', () => {
  const count = (id: string) => Object.values(lib.get(id)!.headers!).flat().length;
  assert.equal(count('esp32-s3-devkitc-1'), 44);
  assert.equal(count('esp32-devkitc'), 38);
  assert.equal(count('esp32-doit-devkit-v1'), 30);
});

test('board aliases point at real pins', () => {
  for (const part of lib.values()) {
    for (const [alias, target] of Object.entries(part.aliases)) {
      assert.ok(part.pins.includes(target), `${part.id}: alias ${alias} -> missing pin ${target}`);
    }
  }
});

test('legs only name real pins', () => {
  for (const part of lib.values()) {
    for (const leg of part.legs ?? []) assert.ok(part.pins.includes(leg), `${part.id}: leg ${leg}`);
  }
});

test('resolvePin handles names and aliases', () => {
  const s3 = lib.get('esp32-s3-devkitc-1')!;
  assert.equal(resolvePin(s3, 'GPIO4'), 'GPIO4');
  assert.equal(resolvePin(s3, 'TX'), 'GPIO43');
  assert.equal(resolvePin(s3, 'GPIO26'), undefined); // flash pin, not broken out
});

test('parseResistance', () => {
  assert.equal(parseResistance('220R'), 220);
  assert.equal(parseResistance('220'), 220);
  assert.equal(parseResistance('4k7'), 4700);
  assert.equal(parseResistance('4.7k'), 4700);
  assert.equal(parseResistance('10k'), 10000);
  assert.equal(parseResistance('2M2'), 2200000);
  assert.equal(parseResistance('4R7'), 4.7);
  assert.equal(parseResistance('330Ω'), 330);
  assert.equal(parseResistance('lots'), undefined);
  assert.deepEqual(parseResistanceRange('150R-470R'), [150, 470]);
  assert.equal(parseResistanceRange('470R-150R'), undefined);
});

test('parseHole', () => {
  assert.deepEqual(parseHole('e12'), { kind: 'terminal', row: 'e', column: 12 });
  assert.deepEqual(parseHole('top+'), { kind: 'rail', side: 'top', polarity: '+', column: undefined });
  assert.deepEqual(parseHole('bottom-@5'), { kind: 'rail', side: 'bottom', polarity: '-', column: 5 });
  assert.equal(parseHole('k1'), undefined);
});

test('skill catalogue is up to date (run `npm run catalogue` if this fails)', () => {
  const onDisk = readFileSync(join(ROOT, '.claude/skills/proto-spec/catalogue.md'), 'utf8');
  assert.equal(onDisk, catalogueMarkdown(lib));
});
