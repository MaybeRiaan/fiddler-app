import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore plain JavaScript, so the hook runs without any setup
import { scan } from '../scripts/check-secrets.js';

const rules = (path: string, text: string) => scan(path, Buffer.from(text, 'latin1')).map((f: { rule: string }) => f.rule);

test('credentials and identifying details are caught', () => {
  assert.deepEqual(rules('a.ino', 'WiFi.begin("HomeNet", "hunter22");'), ['Wi-Fi login']);
  assert.deepEqual(rules('a.ino', '#define WIFI_PASS "hunter22"'), ['credential']);
  assert.deepEqual(rules('a.ino', 'const char* ssid = "HomeNet";'), ['credential']);
  assert.deepEqual(rules('a.ino', 'const char password[] = "hunter22";'), ['credential']);
  assert.deepEqual(rules('a.json', '{ "api_key": "abc123" }'), ['credential']);
  assert.deepEqual(rules('a.ts', `const t = 'github_pat_${'a'.repeat(30)}'`), ['access token']);
  assert.deepEqual(rules('a.yaml', 'mac: 02:00:00:aa:bb:cc'), ['MAC address']);
  assert.deepEqual(rules('a.md', 'server at 192.168.1.20'), ['private IP address']);
  assert.deepEqual(rules('a.md', 'C:\\Users\\someone\\x'), ['personal folder path']);
  assert.deepEqual(rules('a.md', 'mail someone@gmail.com'), ['email address']);
  assert.deepEqual(rules('projects/x/secrets.h', ''), ['credentials file']);
  assert.equal(rules('a.jpg', '\xff\xd8Exif\0\0').length, 1);
});

test('safe forms pass', () => {
  assert.deepEqual(rules('a.ino', 'WiFi.begin(WIFI_SSID, WIFI_PASS);'), []);
  assert.deepEqual(rules('secrets.example.h', '#define WIFI_PASS ""'), []);
  assert.deepEqual(rules('a.md', 'http://127.0.0.1:4000 1@users.noreply.github.com'), []);
  assert.deepEqual(rules('a.ino', 'const char* ssid = "demo"; // secrets-ok'), []);
});
