import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { loadLibrary, ROOT } from '../src/library.ts';
import { loadInventory } from '../src/model.ts';
import { buildBom, bomCsv, stockCount } from '../src/bom.ts';

const defs = Object.fromEntries(loadLibrary());
const spec = (name: string) => parse(readFileSync(join(ROOT, 'test/fixtures', name), 'utf8'));
const { inventory } = loadInventory(join(ROOT, 'test/fixtures/inventory.yaml'));
const line = (bom: ReturnType<typeof buildBom>, partId: string, detail?: string) =>
  bom.lines.find((l) => l.partId === partId && (detail === undefined || l.detail === detail))!;

test('stock counts', () => {
  assert.equal(stockCount(3), 3);
  assert.equal(stockCount('~20'), 20);
  assert.equal(stockCount('some'), Infinity);
  assert.equal(stockCount('lots'), 0);
});

test('night-light comes mostly from inventory', () => {
  const bom = buildBom(spec('night-light.yaml'), defs, inventory);
  assert.equal(bom.placeholders, 1);
  // The board comes from bin A1; the placeholder five in A9 never count.
  assert.deepEqual(line(bom, 'esp32-s3-devkitc-1').takes.map((t) => [t.bin, t.count]), [['A1', 1]]);
  // 220R is an E12 value, so the kit holds it.
  const r1 = line(bom, 'resistor');
  assert.equal(r1.status, 'owned');
  assert.equal(r1.takes[0].label, 'resistor-e12 kit 10R-1M');
  assert.equal(line(bom, 'potentiometer').status, 'owned');
  // Warm-white exists only in 3mm: a stand-in, with the entry's note carried along.
  const d1 = line(bom, 'led');
  assert.equal(d1.status, 'substitute');
  assert.match(d1.takes[0].substitute!, /3mm rather than 5mm/);
  assert.equal(d1.takes[0].note, 'untested');
  assert.equal(line(bom, 'breadboard-full').status, 'owned');
  // Nine hole-to-hole wires against about six male-male jumpers.
  const jumpers = line(bom, 'jumper', 'male-male');
  assert.deepEqual([jumpers.qty, jumpers.status, jumpers.short], [9, 'partial', 3]);
});

test('accept ranges and alternatives', () => {
  const s = {
    board: { ref: 'U1', part: 'esp32-doit-devkit-v1' },
    parts: [
      { ref: 'R1', part: 'resistor', value: '250R', accept: '220R-300R' },   // not E12; 270R is
      { ref: 'R2', part: 'resistor', value: '250R' },                        // not E12, no accept
      { ref: 'RV1', part: 'potentiometer', value: '5k', accept: '1k-10k' },
      { ref: 'U2', part: 'dht22', accept: ['bme280'] },
    ],
  };
  const inv = [...inventory, { part: 'bme280', new: true, i2c: '0x76', qty: 1, bin: 'D2' }];
  const bom = buildBom(s, defs, inv);
  const [r1, r2] = bom.lines.filter((l) => l.partId === 'resistor');
  assert.equal(r1.status, 'substitute');
  assert.match(r1.takes[0].substitute!, /^270R from the kit/);
  assert.equal(r2.status, 'buy');
  assert.match(line(bom, 'potentiometer').takes[0].substitute!, /10k instead of 5k/);
  assert.match(line(bom, 'dht22').takes[0].substitute!, /bme280 instead of dht22/);
  assert.equal(line(bom, 'esp32-doit-devkit-v1').status, 'buy');
});

test('exact matches are served before stand-ins use the stock', () => {
  // Two 10k pots in stock. RV2 would accept a 10k as a stand-in but must not take
  // one that RV1 and RV3 need exactly.
  const s = { parts: [
    { ref: 'RV2', part: 'potentiometer', value: '20k', accept: '10k-50k' },
    { ref: 'RV1', part: 'potentiometer', value: '10k' },
    { ref: 'RV3', part: 'potentiometer', value: '10k' },
  ] };
  const bom = buildBom(s, defs, inventory);
  assert.equal(bom.lines.find((l) => l.refs.includes('RV2'))!.status, 'buy');
  assert.equal(bom.lines.find((l) => l.refs.includes('RV1'))!.status, 'owned');
});

test('jumpers by end type, and the CSV', () => {
  const bom = buildBom(spec('night-light-beside.yaml'), defs, inventory);
  assert.equal(line(bom, 'jumper', 'male-female').qty, 5);
  assert.equal(line(bom, 'jumper', 'male-female').status, 'buy');
  const csv = bomCsv(bom.lines).split('\n');
  assert.equal(csv[0], 'Qty,Part,Part id,Detail,Refs,Status,From,To buy,Supplier,SKU,Unit price,Line total');
  assert.ok(csv.includes('1,Resistor,resistor,220R,R1,owned,1× resistor-e12 kit 10R-1M (B1),0,,,,'));
});

test('identical parts group into one line', () => {
  const bom = buildBom(spec('parts-demo.yaml'), defs, []);
  const tenK = bom.lines.find((l) => l.partId === 'resistor' && l.detail === '10k')!;
  assert.deepEqual([tenK.refs, tenK.qty, tenK.status], [['R6', 'R7'], 2, 'buy']);
});
