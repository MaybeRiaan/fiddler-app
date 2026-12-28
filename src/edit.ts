// Edits to a build.yaml's breadboard layout, made by the viewer.
// Each edit splices only the text of the entry it changes, so comments, alignment and
// the flow style of everything else survive. Shapes it cannot splice safely fall back
// to rewriting the document through the yaml library, which keeps comments.

import { parseDocument, isMap, isSeq, isScalar, stringify, type Document, type Node, type Pair, type YAMLMap, type YAMLSeq } from 'yaml';

export type EditOp =
  | { op: 'place'; ref: string; at?: string | string[]; off?: [number, number]; rotate?: number }
  | { op: 'unplace'; ref: string }
  | { op: 'wire'; index: number; from?: string; to?: string; color?: string }
  | { op: 'add-wire'; from: string; to: string; color?: string }
  | { op: 'delete-wire'; index: number };

export class EditError extends Error {}

const BB = ['layout', 'breadboard'];

function scalar(v: unknown): string {
  return stringify(v).trim();
}

/** A one-line flow mapping: { at: i1, rotate: 90 }. */
function flow(obj: Record<string, unknown>): string {
  const parts = Object.entries(obj)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? `[${v.map(scalar).join(', ')}]` : scalar(v)}`);
  return `{ ${parts.join(', ')} }`;
}

function lineStart(text: string, pos: number): number {
  return text.lastIndexOf('\n', pos - 1) + 1;
}

function lineEnd(text: string, pos: number): number {
  const i = text.indexOf('\n', pos);
  return i < 0 ? text.length : i;
}

/** True when the node is the only thing on its line, apart from a `- ` or `key: ` before it and a comment after. */
function ownsLine(text: string, node: Node, lead: RegExp): boolean {
  const [start, end] = node.range!;
  const before = text.slice(lineStart(text, start), start);
  const after = text.slice(end, lineEnd(text, end));
  return lead.test(before) && /^\s*(#.*)?$/.test(after) && !text.slice(start, end).includes('\n');
}

function replace(text: string, from: number, to: number, insert: string): string {
  return text.slice(0, from) + insert + text.slice(to);
}

function rewrite(doc: Document): string {
  return doc.toString({ lineWidth: 0 });
}

function placeMap(doc: Document): YAMLMap | undefined {
  const node = doc.getIn([...BB, 'place'], true);
  return isMap(node) ? node : undefined;
}

function wireSeq(doc: Document): YAMLSeq | undefined {
  const node = doc.getIn([...BB, 'wires'], true);
  return isSeq(node) ? node : undefined;
}

function pairFor(map: YAMLMap, key: string): Pair<any, any> | undefined {
  return map.items.find((p) => (isScalar(p.key) ? String(p.key.value) : String(p.key)) === key);
}

function plain(node: unknown): Record<string, unknown> {
  return isMap(node) ? (node.toJSON() as Record<string, unknown>) : {};
}

function applyOne(text: string, op: EditOp): string {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new EditError(`build.yaml does not parse: ${doc.errors[0].message}`);
  if (!isMap(doc.getIn(BB, true))) throw new EditError('the spec has no layout.breadboard section');

  switch (op.op) {
    case 'place': {
      const map = placeMap(doc);
      const pair = map && pairFor(map, op.ref);
      // A part is either in holes (at) or beside the board (off); writing one drops the other.
      const value = { ...plain(pair?.value), at: op.off ? undefined : op.at, off: op.off, rotate: op.rotate || undefined };
      if (pair && isMap(pair.value) && pair.value.flow && ownsLine(text, pair.value, /^\s*\S+:\s*$/)) {
        const [start, end] = pair.value.range!;
        return replace(text, start, end, flow(value));
      }
      if (!pair && map && !map.flow && map.items.length) {
        // New entry on its own line under the last one, at the same indent.
        const last = map.items[map.items.length - 1];
        const keyStart = (last.key as Node).range![0];
        const indent = keyStart - lineStart(text, keyStart);
        const at = lineEnd(text, (last.value as Node).range![1]);
        return replace(text, at, at, `\n${' '.repeat(indent)}${op.ref}: ${flow(value)}`);
      }
      doc.setIn([...BB, 'place', op.ref], doc.createNode(value, { flow: true }));
      return rewrite(doc);
    }
    case 'unplace': {
      const map = placeMap(doc);
      const pair = map && pairFor(map, op.ref);
      if (!pair) return text;
      if (!map!.flow && isMap(pair.value) && ownsLine(text, pair.value, /^\s*\S+:\s*$/)) {
        const start = lineStart(text, (pair.key as Node).range![0]);
        return replace(text, start, lineEnd(text, pair.value.range![1]) + 1, '');
      }
      map!.delete(pair.key);
      return rewrite(doc);
    }
    case 'wire': {
      const seq = wireSeq(doc);
      const item = seq?.items[op.index];
      if (!isMap(item)) throw new EditError(`there is no wire ${op.index + 1}`);
      const value = { ...plain(item) };
      for (const k of ['from', 'to', 'color'] as const) if (op[k] !== undefined) value[k] = op[k];
      if (item.flow && ownsLine(text, item, /^\s*-\s*$/)) {
        const [start, end] = item.range!;
        return replace(text, start, end, flow(value));
      }
      seq!.set(op.index, doc.createNode(value, { flow: true }));
      return rewrite(doc);
    }
    case 'add-wire': {
      const seq = wireSeq(doc);
      const value = { from: op.from, to: op.to, color: op.color };
      const last = seq?.items[seq.items.length - 1] as Node | undefined;
      if (seq && !seq.flow && last?.range) {
        const start = last.range[0];
        const lead = text.slice(lineStart(text, start), start);
        if (/^\s*-\s*$/.test(lead)) {
          const at = lineEnd(text, last.range[1]);
          return replace(text, at, at, `\n${lead}${flow(value)}`);
        }
      }
      // An empty `wires: []` becomes a block list, one wire per line, like any other.
      const fresh = !seq || seq.items.length === 0;
      if (fresh) doc.setIn([...BB, 'wires'], doc.createNode([value], { flow: false }));
      else seq.add(doc.createNode(value, { flow: true }));
      if (fresh) (doc.getIn([...BB, 'wires'], true) as YAMLSeq).items.forEach((n) => { (n as YAMLMap).flow = true; });
      return rewrite(doc);
    }
    case 'delete-wire': {
      const seq = wireSeq(doc);
      const item = seq?.items[op.index];
      if (!item) throw new EditError(`there is no wire ${op.index + 1}`);
      if (!seq!.flow && isMap(item) && ownsLine(text, item, /^\s*-\s*$/)) {
        const start = lineStart(text, item.range![0]);
        return replace(text, start, lineEnd(text, item.range![1]) + 1, '');
      }
      seq!.delete(op.index);
      return rewrite(doc);
    }
  }
}

/** Applies edits in order and returns the new file text. */
export function applyEdits(text: string, ops: EditOp[]): string {
  return ops.reduce(applyOne, text);
}
