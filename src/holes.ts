export type Hole =
  | { kind: 'terminal'; row: string; column: number }
  | { kind: 'rail'; side: 'top' | 'bottom'; polarity: '+' | '-'; column?: number };

/** Parses e12, top+ or bottom-@5. Returns undefined for anything else. */
export function parseHole(text: string): Hole | undefined {
  let m = /^([a-j])(\d{1,2})$/.exec(text);
  if (m) return { kind: 'terminal', row: m[1], column: Number(m[2]) };
  m = /^(top|bottom)([+-])(?:@(\d{1,2}))?$/.exec(text);
  if (m) {
    return {
      kind: 'rail',
      side: m[1] as 'top' | 'bottom',
      polarity: m[2] as '+' | '-',
      column: m[3] === undefined ? undefined : Number(m[3]),
    };
  }
  return undefined;
}

export function holeInRange(hole: Hole, columns: number): boolean {
  if (hole.column === undefined) return true;
  return hole.column >= 1 && hole.column <= columns;
}

/** A wire end on a part's own pin (a Dupont jumper onto a header), like U1.GPIO4. */
export interface PinEnd { kind: 'pin'; ref: string; pin: string }
export type End = Hole | PinEnd;

/** Parses a wire end: a hole, a rail, or REF.PIN. */
export function parseEnd(text: string): End | undefined {
  const hole = parseHole(text);
  if (hole) return hole;
  const m = /^([A-Z]+[0-9]+)\.([A-Za-z0-9_+-]+)$/.exec(text);
  return m ? { kind: 'pin', ref: m[1], pin: m[2] } : undefined;
}
