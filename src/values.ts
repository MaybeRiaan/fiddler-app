const MULTIPLIERS: Record<string, number> = { R: 1, '': 1, k: 1e3, K: 1e3, M: 1e6 };

/**
 * Parses a resistance like 220R, 220, 4k7, 4.7k, 10k, 1M or 2M2 into ohms.
 * Returns undefined when the text is not a resistance.
 */
export function parseResistance(text: string | number): number | undefined {
  if (typeof text === 'number') return text >= 0 ? text : undefined;
  const s = text.trim().replace(/\s*(Ω|ohms?)$/i, '');
  // RKM code: the multiplier letter doubles as the decimal point (4k7, 2M2, 4R7).
  let m = /^(\d+)([RkKM])(\d+)$/.exec(s);
  if (m) return Number(`${m[1]}.${m[3]}`) * MULTIPLIERS[m[2]];
  m = /^(\d+(?:\.\d+)?)([RkKM]?)$/.exec(s);
  if (m) return Number(m[1]) * MULTIPLIERS[m[2]];
  return undefined;
}

/** Parses a range like 150R-470R into [low, high] ohms. */
export function parseResistanceRange(text: string): [number, number] | undefined {
  const parts = text.split('-');
  if (parts.length !== 2) return undefined;
  const lo = parseResistance(parts[0]);
  const hi = parseResistance(parts[1]);
  if (lo === undefined || hi === undefined || lo > hi) return undefined;
  return [lo, hi];
}

const CAP_UNITS: Record<string, number> = { p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, m: 1e-3 };

/** Parses a capacitance like 100nF, 0.1uF, 10µF, 22pF or 4n7 into farads. */
export function parseCapacitance(text: string | number): number | undefined {
  if (typeof text === 'number') return undefined;
  const s = text.trim().replace(/F$/, '');
  let m = /^(\d+)([pnuµm])(\d+)$/.exec(s);
  if (m) return Number(`${m[1]}.${m[3]}`) * CAP_UNITS[m[2]];
  m = /^(\d+(?:\.\d+)?)([pnuµm])$/.exec(s);
  if (m) return Number(m[1]) * CAP_UNITS[m[2]];
  return undefined;
}
