// Part definitions as plain data, shared by the CLI and the viewer (no Node imports).

export type PropDef =
  | { type: 'resistance'; required?: boolean }
  | { type: 'capacitance'; required?: boolean }
  | { type: 'integer'; required?: boolean }
  | { type: 'enum'; values: string[]; required?: boolean }
  | { type: 'string'; required?: boolean };

export type PowerRole = 'gnd' | 'out-3v3' | 'in-out-5v';

export interface PartDef {
  id: string;
  name: string;
  category: string;
  refPrefix?: string;
  description: string;
  verified: boolean;
  /** Unique electrical pin names. Repeated header names collapse into one pin. */
  pins: string[];
  optionalPins: string[];
  /** Physical legs in order, each naming the pin it belongs to (simple parts only). */
  legs?: string[];
  /** Leg offsets in 0.1" steps from the first leg, used when placed by one anchor hole. */
  footprint?: [number, number][];
  /** Board pin rows in header order; pin 1 of each row is at the antenna end. */
  headers?: Record<string, string[]>;
  /** 0.1" steps between a board's two pin rows. */
  headerSpacing?: number;
  aliases: Record<string, string>;
  power: Record<string, PowerRole>;
  props: Record<string, PropDef>;
  gpio?: Record<string, number[]>;
  breadboard?: { columns: number };
  supply?: string;
  i2c?: string[];
  pinLevels?: Record<string, string>;
  /** Pins the board must drive (output or open-drain), so an input-only GPIO cannot serve them. */
  driven?: string[];
  /** Body shape when it is not a row of leads: 'dip' chips straddle the centre gap. */
  package?: string;
  /** Photo of the real part the definition was checked against, relative to the repo root. */
  reference?: string;
}

/** Resolves a pin name or alias to the part's canonical pin name. */
export function resolvePin(part: PartDef, name: string): string | undefined {
  if (part.pins.includes(name)) return name;
  const target = part.aliases[name];
  return target !== undefined && part.pins.includes(target) ? target : undefined;
}

export type Library = Map<string, PartDef>;

/** A part definition from a parsed part.yaml. */
export function partDef(raw: any): PartDef {
  const headers: Record<string, string[]> | undefined = raw.headers;
  const pins: string[] = headers
    ? [...new Set(Object.values(headers).flat().map(String))]
    : (raw.pins ?? []).map(String);
  // Board pins are all optional; simple parts list the ones that may stay unconnected.
  const optional: string[] = headers ? pins : (raw.optional_pins ?? []).map(String);
  return {
    id: raw.id,
    name: raw.name,
    category: raw.category,
    refPrefix: raw.ref_prefix,
    description: raw.description ?? '',
    verified: raw.verified !== false,
    pins,
    optionalPins: optional,
    legs: raw.legs?.map(String),
    footprint: raw.footprint,
    headers,
    headerSpacing: raw.header_spacing,
    aliases: raw.aliases ?? {},
    power: raw.power ?? {},
    props: raw.props ?? {},
    gpio: raw.gpio,
    breadboard: raw.breadboard,
    supply: raw.supply,
    i2c: raw.i2c,
    pinLevels: raw.pin_levels,
    driven: raw.driven?.map(String),
    package: raw.package,
    reference: raw.reference,
  };
}
