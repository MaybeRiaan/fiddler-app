// The viewer's model, built from file texts. No Node imports: the browser app builds
// it from the files it reads out of the Fiddler folder, and proto view from disk.

import { parse } from 'yaml';
import { checkSpec, type Issue } from './check.ts';
import { resolvePin, type Library, type PartDef } from './parts.ts';
import type { InventoryEntry } from './bom.ts';

export interface NetPin { ref: string; pin: string; raw: string }
export interface ResolvedNet { name: string; pull?: string; note?: string; pins: NetPin[] }

/** Everything the viewer needs, as plain JSON. */
export interface ViewModel {
  file: string;
  spec: any | null;
  defs: Record<string, PartDef>;
  nets: ResolvedNet[];
  issues: Issue[];
  live: boolean;
  /** Hash of the file text the model was built from; edits must name it. */
  version: string;
  /** inventory.yaml entries, for the inventory-first BOM. */
  inventory: InventoryEntry[];
  /** Why inventory.yaml could not be read, if it couldn't. */
  inventoryError?: string;
  /** Hash of inventory.yaml's text; shelf edits must name it. */
  inventoryVersion: string;
  /** Bin names from inventory.yaml's header, e.g. { A: 'Dev boards and adapters' }. */
  bins: Record<string, string>;
  /** Library definitions for every part the inventory holds, so the shelf can draw them. */
  inventoryDefs: Record<string, PartDef>;
  /** Photos embedded in an exported snapshot, by file name; the live viewer fetches /photos/ instead. */
  photoUrls?: Record<string, string>;
  updatedAt: string;
}

export interface ModelSources {
  /** The build.yaml text, or null when no project is open. */
  specText: string | null;
  /** Path shown in the header, e.g. projects/night-light/build.yaml. */
  file: string;
  lib: Library;
  live: boolean;
  /** inventory.yaml text, or null when there is none. */
  inventoryText: string | null;
}

/** Builds the viewer's model from file texts; runs in Node and in the browser. */
export function buildViewModel({ specText, file: displayPath, lib, live, inventoryText }: ModelSources): ViewModel {
  const text = specText ?? '';
  const issues = specText === null ? [] : checkSpec(text, lib);
  let spec: any = null;
  try {
    spec = specText === null ? null : parse(text);
  } catch {
    // Reported as E001 in issues.
  }
  if (spec !== null && typeof spec !== 'object') spec = null;

  // Ship only the definitions this spec uses, plus breadboards.
  const defs: Record<string, PartDef> = {};
  const used = [spec?.board?.part, ...(spec?.parts ?? []).map((p: any) => p?.part)];
  for (const [id, def] of lib) {
    if (used.includes(id) || def.category === 'breadboard') defs[id] = def;
  }

  const refPart = new Map<string, PartDef>();
  for (const p of [spec?.board, ...(spec?.parts ?? [])]) {
    if (p?.ref && defs[p.part]) refPart.set(p.ref, defs[p.part]);
  }
  const nets: ResolvedNet[] = (Array.isArray(spec?.nets) ? spec.nets : [])
    .filter((n: any) => n && typeof n.name === 'string' && Array.isArray(n.pins))
    .map((n: any) => ({
      name: n.name,
      pull: n.pull,
      note: n.note,
      pins: n.pins.map((raw: string) => {
        const [ref, pin = ''] = String(raw).split('.');
        const def = refPart.get(ref);
        return { ref, pin: (def && resolvePin(def, pin)) ?? pin, raw };
      }),
    }));

  const { inventory, error: inventoryError, version: inventoryVersion, bins } = parseInventory(inventoryText);
  const inventoryDefs: Record<string, PartDef> = {};
  for (const e of inventory) {
    const def = typeof e.part === 'string' ? lib.get(e.part) : undefined;
    if (def) inventoryDefs[def.id] = def;
  }
  return {
    file: displayPath, spec, defs, nets, issues, live, version: textVersion(text),
    inventory, inventoryError, inventoryVersion, bins, inventoryDefs, updatedAt: new Date().toISOString(),
  };
}

/** A short fingerprint of a file's text (cyrb53), used to refuse edits to a file that changed underneath. */
export function textVersion(text: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

export interface LoadedInventory { inventory: InventoryEntry[]; error?: string; version: string; bins: Record<string, string> }

/** Parses inventory.yaml (a YAML list); a missing file (null) is an empty inventory. */
export function parseInventory(text: string | null): LoadedInventory {
  if (text === null) return { inventory: [], version: '', bins: {} };
  const base = { version: textVersion(text), bins: binNames(text) };
  try {
    const data = parse(text);
    if (data == null) return { ...base, inventory: [] };
    // Entries keep their position in the file (edits address them by index), so nothing is filtered out.
    if (!Array.isArray(data)) return { ...base, inventory: [], error: 'inventory.yaml must be a list of entries' };
    return { ...base, inventory: data.map((e) => (e && typeof e === 'object' ? e : {})) };
  } catch (e: any) {
    return { ...base, inventory: [], error: `inventory.yaml does not parse: ${String(e?.message ?? e).split('\n')[0]}` };
  }
}

/** Bin names from comment lines like `#   A — Dev boards and adapters`; the first mention (the header) wins. */
export function binNames(text: string): Record<string, string> {
  const bins: Record<string, string> = {};
  for (const m of text.matchAll(/^#\s+([A-Z][A-Za-z0-9]*|unsorted)\s+[—-]\s+(.+?)\s*$/gm)) bins[m[1]] ??= m[2];
  return bins;
}
