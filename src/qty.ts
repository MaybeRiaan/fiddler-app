// Inventory quantities, shared by the CLI and the viewer's Shelf (no Node imports).

/** Quantities the shelf may write: a count, "~N" or "some". */
export function validQty(qty: unknown): qty is number | string {
  if (typeof qty === 'number') return Number.isInteger(qty) && qty >= 0;
  return typeof qty === 'string' && (qty === 'some' || /^~\d+$/.test(qty));
}

/** One step up or down; "~N" keeps its tilde, nothing goes below zero. "some" has no step. */
export function stepQty(qty: unknown, delta: number): number | string | undefined {
  if (typeof qty === 'number') return Math.max(0, qty + delta);
  const m = typeof qty === 'string' ? /^~(\d+)$/.exec(qty) : null;
  if (m) return `~${Math.max(0, Number(m[1]) + delta)}`;
  if (qty === undefined) return Math.max(0, delta);
  return undefined;
}
