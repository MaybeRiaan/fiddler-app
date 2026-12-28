// Looks for credentials and identifying details before they reach the public repo.
//   node scripts/check-secrets.js            every tracked file, as it is on disk
//   node scripts/check-secrets.js --staged   what is about to be committed
// Findings name the file, line and rule, never the value. Exits 1 if there are any.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const RULES = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['access token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[\w-]{30,}|sk-[\w-]{20,}|xox[abprs]-[\w-]{10,}|glpat-[\w-]{20,})/],
  // WiFi.begin("name", "password") and the like (secrets-ok)
  ['Wi-Fi login', /\bWiFi(?:Multi)?\.(?:begin|addAP)\(\s*"[^"]+"/i],
  // #define WIFI_PASS "x", const char* password = "x", api_key: 'x' (secrets-ok)
  ['credential', /\b\w*(?:ssid|passw(?:or)?d|passphrase|wifi_?pass|secret|api_?key|auth_?token|access_?token)\w*\b(?:\[\w*\])?["']?\s*(?:=|:|\s)\s*["'][^"'\s][^"']*["']/i],
  ['MAC address', /\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/i],
  ['private IP address', /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/],
  ['personal folder path', /\b[A-Z]:\\+Users\\+\w|\/(?:Users|home)\/\w/],
  ['email address', /\b[\w.+-]+@(?!(?:users\.noreply\.github\.com|example\.(?:com|org))\b)[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|dev|co\.za|studio)\b/i],
];
const BLOCKED_NAMES = /^(?:secrets\.(?:h|ini)|\.env(?:\.(?!example$).*)?|.*\.(?:pem|key|p12|pfx))$/i;
// Generated from package registries or from source that is scanned itself.
const SKIP = /(?:^|\/)(?:package-lock\.json|Cargo\.lock)$|^App\/fiddler\.html$|^test\/check-secrets\.test\.ts$/;

/** Problems in one file, as { line, rule }; line 0 is the file itself. */
export function scan(path, data) {
  if (BLOCKED_NAMES.test(basename(path))) return [{ line: 0, rule: 'credentials file' }];
  if (/\.jpe?g$/i.test(path)) {
    return data.includes('Exif\0\0', 0, 'latin1') ? [{ line: 0, rule: 'photo with EXIF data (may hold its location)' }] : [];
  }
  if (SKIP.test(path) || data.subarray(0, 8000).includes(0)) return [];
  const found = [];
  data.toString('utf8').split('\n').forEach((text, i) => {
    if (/\bsecrets-ok\b/.test(text)) return;
    for (const [rule, re] of RULES) if (re.test(text)) found.push({ line: i + 1, rule });
  });
  return found;
}

function main() {
  const staged = process.argv.includes('--staged');
  const git = (...args) => execFileSync('git', args, { maxBuffer: 1 << 28 });
  const names = git(...(staged ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'] : ['ls-files', '-z']))
    .toString('utf8').split('\0').filter(Boolean);
  let count = 0;
  for (const name of names) {
    let data;
    try { data = staged ? git('show', `:${name}`) : readFileSync(name); } catch (e) {
      if (!staged && e.code === 'ENOENT') continue; // deleted on disk, not committed yet
      throw e;
    }
    for (const { line, rule } of scan(name, data)) {
      console.error(`${name}${line ? `:${line}` : ''}  ${rule}`);
      count++;
    }
  }
  if (count) {
    console.error(`\n${count} possible leak(s). Move credentials to a git-ignored secrets.h; for a false alarm, put "secrets-ok" in a comment on that line.`);
    process.exit(1);
  }
  console.log(`check-secrets: ${names.length} files, nothing found`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
