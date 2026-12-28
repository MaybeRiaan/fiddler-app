// Edits to inventory.yaml, made by the viewer's Shelf.
// Like edit.ts, each edit splices only the text of the value it changes, so the
// header, the bin comments and the one-entry-per-line layout survive.

import { parseDocument, isMap, isSeq, isScalar, stringify, type Node } from 'yaml';
import { EditError } from './edit.ts';
import { validQty } from './qty.ts';

export { stepQty, validQty } from './qty.ts';

export type InventoryOp = { op: 'qty'; index: number; qty: number | string };

function applyOne(text: string, op: InventoryOp): string {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new EditError(`inventory.yaml does not parse: ${doc.errors[0].message}`);
  const seq = doc.contents;
  if (!isSeq(seq)) throw new EditError('inventory.yaml must be a list of entries');
  const item = seq.items[op.index];
  if (!isMap(item)) throw new EditError(`there is no inventory entry ${op.index + 1}`);
  if (!validQty(op.qty)) throw new EditError(`"${op.qty}" is not a quantity; use a number, ~N or some`);

  const pair = item.items.find((p) => isScalar(p.key) && p.key.value === 'qty');
  const value = pair?.value as Node | undefined;
  if (value && isScalar(value) && value.range) {
    const [start, end] = value.range;
    // "~N" stays quoted, as the file writes it.
    const out = typeof op.qty === 'string' && op.qty !== 'some' ? JSON.stringify(op.qty) : stringify(op.qty).trim();
    return text.slice(0, start) + out + text.slice(end);
  }
  doc.setIn([op.index, 'qty'], op.qty);
  return doc.toString({ lineWidth: 0 });
}

/** Applies edits in order and returns the new file text. */
export function applyInventoryEdits(text: string, ops: InventoryOp[]): string {
  return ops.reduce(applyOne, text);
}
