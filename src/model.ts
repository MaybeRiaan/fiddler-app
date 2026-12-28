// Node side of the model: reads the files from disk and hands them to buildViewModel.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ROOT, type Library } from './library.ts';
import { buildViewModel, parseInventory, type ViewModel } from './view-model.ts';

export * from './view-model.ts';

export function buildModel(path: string, displayPath: string, lib: Library, live: boolean, inventoryPath = INVENTORY_PATH): ViewModel {
  const inventoryText = existsSync(inventoryPath) ? readFileSync(inventoryPath, 'utf8') : null;
  return buildViewModel({ specText: readFileSync(path, 'utf8'), file: displayPath, lib, live, inventoryText });
}

/** Reads inventory.yaml from disk; a missing file is an empty inventory. */
export function loadInventory(path = INVENTORY_PATH) {
  return parseInventory(existsSync(path) ? readFileSync(path, 'utf8') : null);
}

export const INVENTORY_PATH = join(ROOT, 'inventory', 'inventory.yaml');

/** Photos named by inventory entries live in photos/, next to inventory.yaml. */
export function photoDir(inventoryPath = INVENTORY_PATH): string {
  return join(dirname(inventoryPath), 'photos');
}
