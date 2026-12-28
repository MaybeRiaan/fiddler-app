import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { partDef, type Library } from './parts.ts';

export { resolvePin } from './parts.ts';
export type { PartDef, PropDef, PowerRole, Library } from './parts.ts';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const PARTS_DIR = join(ROOT, 'parts');

export function loadLibrary(dir = PARTS_DIR): Library {
  const lib: Library = new Map();
  for (const id of readdirSync(dir).sort()) {
    const file = join(dir, id, 'part.yaml');
    if (!existsSync(file)) continue;
    const raw = parse(readFileSync(file, 'utf8'));
    if (raw.id !== id) throw new Error(`${file}: id "${raw.id}" does not match folder "${id}"`);
    lib.set(id, partDef(raw));
  }
  return lib;
}
