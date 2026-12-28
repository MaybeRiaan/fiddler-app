import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadLibrary, ROOT } from '../src/library.ts';
import { checkSpec, CODES } from '../src/check.ts';

const lib = loadLibrary();
const nightLight = readFileSync(join(ROOT, 'test/fixtures/night-light.yaml'), 'utf8');

/** Night-light spec with one text substitution applied. */
function variant(from: string, to: string): string {
  assert.ok(nightLight.includes(from), `fixture text not found: ${from}`);
  return nightLight.replace(from, to);
}

function codes(text: string): string[] {
  return checkSpec(text, lib).map((i) => i.code);
}

test('night-light example has no errors', () => {
  const issues = checkSpec(nightLight, lib);
  assert.deepEqual(issues.filter((i) => i.level === 'error'), []);
});

test('every code the checker emits is in the CODES table', () => {
  const source = readFileSync(join(ROOT, 'src/check.ts'), 'utf8');
  const used = new Set(source.match(/add\('([EW]\d{3})'/g)!.map((m) => m.slice(5, 9)));
  for (const code of used) assert.ok(CODES[code], `${code} missing from CODES`);
});

test('E001 invalid YAML', () => {
  assert.deepEqual(codes('spec: 1\nproject: [unclosed\n'), ['E001']);
});

test('E002 schema error names the path and line', () => {
  const issues = checkSpec(variant('color: yellow', 'color: pink'), lib);
  assert.equal(issues[0].code, 'E002');
  assert.equal(issues[0].subject, '/layout/breadboard/wires/0/color');
  assert.equal(issues[0].line, 33);
});

test('E002 bad pin reference format', () => {
  assert.ok(codes(variant('[U1.GPIO4, R1.1]', '[U1.GPIO4, R1]')).includes('E002'));
});

test('E010 unknown part', () => {
  assert.ok(codes(variant('part: pushbutton', 'part: big-red-button')).includes('E010'));
});

test('E011 duplicate ref', () => {
  assert.ok(codes(variant('ref: SW1', 'ref: R1')).includes('E011'));
});

test('E012 required pin not on any net', () => {
  const issues = checkSpec(variant('[U1.GND, D1.K, SW1.2, RV1.3]', '[U1.GND, SW1.2, RV1.3]'), lib);
  const e = issues.find((i) => i.code === 'E012');
  assert.equal(e?.subject, 'D1.K');
  assert.equal(e?.message, 'pin not on any net');
});

test('optional pot end may stay unconnected', () => {
  const text = variant('[U1.GND, D1.K, SW1.2, RV1.3]', '[U1.GND, D1.K, SW1.2]');
  assert.ok(!codes(text).includes('E012'));
});

test('E013 unknown pin, and aliases resolve', () => {
  assert.ok(codes(variant('U1.GPIO4', 'U1.GPIO99')).includes('E013'));
  assert.ok(codes(variant('D1.A]', 'D1.C]')).includes('E013'));
  assert.ok(!codes(variant('U1.GPIO4', 'U1.TX')).includes('E013'));
});

test('E014 pin on two nets', () => {
  const issues = checkSpec(variant('[U1.GPIO6, RV1.W]', '[U1.GPIO1, RV1.W, R1.1]'), lib);
  assert.equal(issues.find((i) => i.code === 'E014')?.subject, 'R1.1');
});

test('E014 catches an alias and its pin on two nets', () => {
  const text = variant('[U1.GPIO6, RV1.W]', '[U1.GPIO43, RV1.W]').replace('[U1.GPIO4, R1.1]', '[U1.TX, R1.1]');
  assert.ok(codes(text).includes('E014'));
});

test('E015 net uses unknown ref', () => {
  assert.ok(codes(variant('[R1.2, D1.A]', '[R1.2, D2.A]')).includes('E015'));
});

test('E018 duplicate net name', () => {
  assert.ok(codes(variant('name: DIM', 'name: BTN')).includes('E018'));
});

test('E019 board GND on a net with another name', () => {
  assert.ok(codes(variant('name: GND', 'name: GROUND')).includes('E019'));
});

test('E020 breadboard listed as a part', () => {
  const text = variant('  - { ref: SW1, part: pushbutton }', '  - { ref: SW1, part: pushbutton }\n  - { ref: BB1, part: breadboard-full }');
  assert.ok(codes(text).includes('E020'));
});

test('E021 board is not a dev board', () => {
  assert.ok(codes(variant('part: esp32-s3-devkitc-1', 'part: resistor')).includes('E021'));
});

test('E022 missing value, E023 bad value', () => {
  assert.ok(codes(variant('value: 10k }', '}')).includes('E022'));
  assert.ok(codes(variant('value: 10k', 'value: lots')).includes('E023'));
  assert.ok(codes(variant('color: warm-white', 'color: plaid')).includes('E023'));
});

test('E024 bad accept range, W003 value outside range', () => {
  assert.ok(codes(variant('accept: 150R-470R', 'accept: 470R-150R')).includes('E024'));
  assert.ok(codes(variant('accept: 150R-470R', 'accept: 1k-2k')).includes('W003'));
});

test('E030 E032 E033 E034 breadboard layout', () => {
  assert.ok(codes(variant('U1:  { at: i1 }', 'U9:  { at: c1 }')).includes('E030'));
  assert.ok(codes(variant('[g30, g34]', '[g30, g64]')).includes('E032'));
  assert.ok(codes(variant('board: full', 'board: half')).includes('E032'));
  assert.ok(codes(variant('[h34, h35]', '[h34]').replace('[h34]', '[h34, h35, h36]')).includes('E033'));
  assert.ok(codes(variant('U1:  { at: i1 }', 'U1:  { at: [c1, c2] }')).includes('E033'));
  assert.ok(codes(variant('[h34, h35]', '[g34, h35]')).includes('E034'));
});

test('E035 anchored part misses the board, E034 wire into a used hole', () => {
  assert.ok(codes(variant('SW1: { at: e40 }', 'SW1: { at: d40 }')).includes('E035'));
  assert.ok(codes(variant('U1:  { at: i1 }', 'U1:  { at: c1 }')).includes('E035'));
  assert.ok(codes(variant('to: f30', 'to: g30')).includes('E034'));
});

test('E023 capacitance and integer props', () => {
  const add = (line: string) => variant('  - { ref: SW1, part: pushbutton }', `  - { ref: SW1, part: pushbutton }\n${line}`);
  assert.ok(!codes(add('  - { ref: C1, part: capacitor-ceramic, value: 100nF }')).includes('E023'));
  assert.ok(codes(add('  - { ref: C1, part: capacitor-ceramic, value: 100 }')).includes('E023'));
  assert.ok(codes(add('  - { ref: D2, part: ws2812, leds: 8.5 }')).includes('E023'));
});

test('W001 W002 W006 W007 W010 W011 warnings', () => {
  assert.ok(codes(variant('ref: SW1', 'ref: B1').replace(/SW1/g, 'B1')).includes('W001'));
  assert.ok(codes(variant('size: 5mm', 'size: 5mm, brightness: max')).includes('W002'));
  const oneDim = variant('[U1.GPIO6, RV1.W]', '[RV1.W]');
  assert.ok(codes(oneDim).includes('W006'));
  assert.ok(codes(variant('[U1.GND, D1.K, SW1.2, RV1.3]', '[D1.K, SW1.2, RV1.3]')).includes('W007'));
  assert.ok(codes(variant('      RV1: { at: [h48, h49, h50] }\n', '')).includes('W010'));
  assert.ok(codes(variant('to: f30', 'to: j4')).includes('W011'));
});

test('issues give the line of the offending pin', () => {
  const issues = checkSpec(variant('[R1.2, D1.A]', '[R1.2, D2.A]'), lib);
  assert.equal(issues.find((i) => i.code === 'E015')?.line, 15);
});

/** A layout-free spec on a classic DOIT board, for the design rules. */
function doit(parts: string, nets: string): string {
  return `spec: 1\nproject: rules\nboard: { ref: U1, part: esp32-doit-devkit-v1 }\nparts:\n${parts}\nnets:\n${nets}\n`;
}
const design = (text: string) => checkSpec(text, lib).filter((i) => /^(E04|W02)/.test(i.code));

test('E040 5 V output into a GPIO, fine once divided', () => {
  const parts = '  - { ref: U2, part: hc-sr04 }';
  const power = '  - { name: 5V, pins: [U1.VIN, U2.VCC] }\n  - { name: GND, pins: [U1.GND, U2.GND] }\n  - { name: TRIG, pins: [U1.GPIO23, U2.TRIG] }';
  const direct = design(doit(parts, `${power}\n  - { name: ECHO, pins: [U1.GPIO18, U2.ECHO] }`));
  assert.deepEqual(direct.map((i) => [i.code, i.subject]), [['E040', 'U2.ECHO']]);
  const divided = doit(
    `${parts}\n  - { ref: R1, part: resistor, value: 1k }\n  - { ref: R2, part: resistor, value: 2k }`,
    `  - { name: 5V, pins: [U1.VIN, U2.VCC] }\n  - { name: GND, pins: [U1.GND, U2.GND, R2.2] }\n  - { name: TRIG, pins: [U1.GPIO23, U2.TRIG] }\n` +
    `  - { name: ECHO, pins: [U2.ECHO, R1.1] }\n  - { name: ECHO_3V3, pins: [R1.2, R2.1, U1.GPIO18] }`,
  );
  assert.deepEqual(design(divided), []);
});

test('E042 and E043 input-only pins', () => {
  const issues = design(doit(
    '  - { ref: K1, part: relay-module, trigger: high }\n  - { ref: SW1, part: pushbutton }',
    '  - { name: 5V, pins: [U1.VIN, K1.VCC] }\n  - { name: GND, pins: [U1.GND, K1.GND, SW1.2] }\n' +
    '  - { name: RELAY, pins: [U1.GPIO34, K1.IN] }\n  - { name: BTN, pins: [U1.GPIO35, SW1.1], pull: internal-up }',
  ));
  assert.deepEqual(issues.map((i) => [i.code, i.subject]), [['E042', 'U1.GPIO34'], ['E043', 'U1.GPIO35']]);
  assert.match(issues[0].message, /cannot drive K1\.IN/);
});

test('E041 flash pin and W020 strapping pin', () => {
  const issues = design(
    'spec: 1\nproject: rules\nboard: { ref: U1, part: esp32-devkitc }\nparts:\n  - { ref: SW1, part: pushbutton }\n  - { ref: SW2, part: pushbutton }\n' +
    'nets:\n  - { name: GND, pins: [U1.GND, SW1.2, SW2.2] }\n  - { name: A, pins: [U1.GPIO9, SW1.1] }\n  - { name: B, pins: [U1.GPIO12, SW2.1] }\n',
  );
  assert.deepEqual(issues.map((i) => [i.code, i.subject]), [['E041', 'U1.GPIO9'], ['W020', 'U1.GPIO12']]);
});

test('W021 LED straight off a GPIO', () => {
  const issues = design(doit(
    '  - { ref: D1, part: led, color: red }',
    '  - { name: LED, pins: [U1.GPIO25, D1.A] }\n  - { name: GND, pins: [U1.GND, D1.K] }',
  ));
  assert.deepEqual(issues.map((i) => [i.code, i.subject]), [['W021', 'D1.A']]);
});

test('W022 5 V part on 3V3, E045 3.3 V part on 5V', () => {
  const issues = design(doit(
    '  - { ref: M1, part: sg90 }',
    '  - { name: 3V3, pins: [U1.3V3, M1.VCC] }\n  - { name: GND, pins: [U1.GND, M1.GND] }\n  - { name: SERVO, pins: [U1.GPIO17, M1.SIG] }',
  ));
  assert.deepEqual(issues.map((i) => [i.code, i.subject]), [['W022', 'M1']]);
  // No 3.3 V-only part ships yet, so fake one by narrowing the OLED's supply.
  const oled = { ...lib.get('ssd1306')!, supply: '3.3V' };
  const narrowed = new Map(lib).set('ssd1306', oled);
  const text = doit(
    '  - { ref: U2, part: ssd1306 }',
    '  - { name: 5V, pins: [U1.VIN, U2.VCC] }\n  - { name: GND, pins: [U1.GND, U2.GND] }\n' +
    '  - { name: SCL, pins: [U1.GPIO22, U2.SCL] }\n  - { name: SDA, pins: [U1.GPIO21, U2.SDA] }',
  );
  assert.deepEqual(checkSpec(text, narrowed).filter((i) => i.code === 'E045').map((i) => i.subject), ['U2']);
});

test('E044 I2C address clash on one bus', () => {
  const nets = (b: string) =>
    '  - { name: 3V3, pins: [U1.3V3, U2.VCC, U3.VCC] }\n  - { name: GND, pins: [U1.GND, U2.GND, U3.GND] }\n' +
    '  - { name: SCL, pins: [U1.GPIO22, U2.SCL, U3.SCL] }\n  - { name: SDA, pins: [U1.GPIO21, U2.SDA, U3.SDA] }' + b;
  const clash = design(doit('  - { ref: U2, part: ssd1306 }\n  - { ref: U3, part: ssd1306 }', nets('')));
  assert.deepEqual(clash.map((i) => [i.code, i.subject]), [['E044', 'U3']]);
  const fixed = design(doit('  - { ref: U2, part: ssd1306 }\n  - { ref: U3, part: ssd1306, i2c: "0x3D" }', nets('')));
  assert.deepEqual(fixed, []);
});

test('E050 a net split on the breadboard', () => {
  const issues = checkSpec(variant('      - { from: j22, to: bottom-@22, color: black }  # board GND -> GND rail\n', ''), lib);
  const e = issues.find((i) => i.code === 'E050');
  assert.equal(e?.subject, 'GND');
  assert.match(e!.message, /2 unconnected pieces.*U1\.GND.*\|.*D1\.K/);
});

test('E051 two nets shorted on the breadboard', () => {
  // The button wire lands in D1's cathode strip instead of the button's.
  const issues = checkSpec(variant('{ from: j5,  to: j40, color: green }', '{ from: j5,  to: j34, color: green }'), lib);
  const e = issues.find((i) => i.code === 'E051');
  assert.ok(e, 'short reported');
  assert.match(e!.subject, /LED_A/);
  assert.match(e!.subject, /BTN/);
});

test('W050 unused leg in a live strip, W051 wire to nowhere', () => {
  const unused = checkSpec(variant('{ name: 3V3,       pins: [U1.3V3, RV1.1] }', '{ name: 3V3,       pins: [U1.3V3] }'), lib);
  assert.deepEqual(unused.filter((i) => i.code === 'W050').map((i) => i.subject), ['RV1.1']);
  const dead = checkSpec(nightLight + '      - { from: a60, to: a62, color: white }\n', lib);
  assert.deepEqual(dead.filter((i) => i.code === 'W051').map((i) => i.subject), ['wire 10']);
});

/** Night-light with the ESP32 beside the breadboard and every board connection a jumper onto its pins. */
function offBoard(): string {
  let text = variant('U1:  { at: i1 }', 'U1:  { off: [-26, 10] }');
  for (const [hole, pin] of [['j4', 'GPIO4'], ['j5', 'GPIO5'], ['j6', 'GPIO6'], ['j1', '3V3'], ['j22', 'GND']]) {
    text = text.replace(new RegExp(`from: ${hole},\\s+`), `from: U1.${pin}, `);
  }
  return text;
}

test('W008 only for boards whose pin order is unverified', () => {
  const codes = (part: string) => checkSpec(`spec: 1\nproject: w008\nboard: { ref: U1, part: ${part} }\nnets: []\n`, lib).map((i) => i.code);
  assert.ok(codes('esp32-devkitc').includes('W008'));
  assert.ok(!codes('esp32-s3-devkitc-1').includes('W008'));
});

test('a board off the breadboard, wired with jumpers onto its pins', () => {
  const issues = checkSpec(offBoard(), lib);
  assert.deepEqual(issues.map((i) => i.code), []);
  // Dropping the ground jumper splits GND again.
  const noGround = offBoard().replace(/ {6}- \{ from: U1\.GND.*\n/, '');
  assert.deepEqual(checkSpec(noGround, lib).filter((i) => i.level === 'error').map((i) => [i.code, i.subject]), [['E050', 'GND']]);
});

test('E036 E037 E038 and one jumper per pin', () => {
  const onBoard = codes(variant('from: j4,  to: f30', 'from: U1.GPIO4, to: f30'));
  assert.ok(onBoard.includes('E036'));
  assert.ok(codes(offBoard().replace('from: U1.GPIO4', 'from: U9.GPIO4')).includes('E037'));
  assert.ok(codes(offBoard().replace('from: U1.GPIO4', 'from: U1.GPIO99')).includes('E037'));
  assert.ok(codes(offBoard().replace('off: [-26, 10]', 'off: [-5, 10]')).includes('E038'));
  const twice = checkSpec(offBoard() + '      - { from: U1.GPIO4, to: g31, color: white }\n', lib);
  assert.match(twice.find((i) => i.code === 'E034')!.message, /pin U1\.GPIO4 already has wire 1/);
  assert.ok(codes(variant('U1:  { at: i1 }', 'U1:  { at: i1, off: [-26, 10] }')).includes('E033'));
});
