import type { ViewModel } from '../src/model.ts';
import type { Issue } from '../src/check.ts';
import type { EditOp } from '../src/edit.ts';
import { WIRE_COLORS } from './board.tsx';
import { legNode } from '../src/breadboard.ts';
import { parseEnd } from '../src/holes.ts';
import { besideSpot, moveOps } from './editing.ts';
import { parseResistance } from '../src/values.ts';
import { bandName, resistorBands, type Derived, type Focus } from './derive.ts';
import { buildBom, bomCsv, type Status } from '../src/bom.ts';

interface PanelProps {
  model: ViewModel;
  d: Derived;
  focus: Focus | null;
  onHoverNet: (net: string | null) => void;
  onPickNet: (net: string) => void;
  onPickRef: (ref: string) => void;
}

function NetChip({ net, focus, onHoverNet, onPickNet }: { net?: string } & Pick<PanelProps, 'focus' | 'onHoverNet' | 'onPickNet'>) {
  if (!net) return <span class="muted">—</span>;
  return (
    <button
      class={`chip net${focus?.nets.has(net) ? ' on' : ''}${['GND', '3V3', '5V'].includes(net) ? ` power p-${net}` : ''}`}
      onPointerEnter={(e) => { if (e.pointerType !== 'touch') onHoverNet(net); }}
      onPointerLeave={() => onHoverNet(null)}
      onClick={() => onPickNet(net)}
    >
      {net}
    </button>
  );
}

// ---- Part ----

const PROP_LABELS: Record<string, string> = { accept: 'Accepts', i2c: 'I2C address', leds: 'LEDs' };
const propLabel = (k: string) => PROP_LABELS[k] ?? k[0].toUpperCase() + k.slice(1);

interface DetailsProps extends PanelProps {
  selected: string | null;
  selectedWire: number | null;
  editable: boolean;
  placing: string | null;
  onShowPins: () => void;
  onEdit: (ops: EditOp[]) => Promise<boolean>;
  onRotate: (ref: string) => void;
  onDeleteWire: (index: number) => void;
  onPlace: (ref: string) => void;
}

export function DetailsPanel(props: DetailsProps) {
  return props.selectedWire !== null ? <WireDetails {...props} index={props.selectedWire} /> : <PartDetails {...props} />;
}

function WireDetails({ model, d, focus, index, editable, onHoverNet, onPickNet, onEdit, onDeleteWire }: DetailsProps & { index: number }) {
  const w = d.wires.find((x) => x.index === index)!;
  const nets = [...(focus?.nets ?? [])];
  // The legs a wire end reaches: everything in its strip, or the pin it is clipped onto.
  const strip = (end: string) => {
    if (parseEnd(end)?.kind === 'pin') return 'jumper onto the pin';
    const root = d.conn.ofEnd(end);
    const legs = [...d.placements.values()].flatMap((pl) =>
      pl.legs.filter((l) => { const n = legNode(pl, l); return n && d.conn.find(n) === root; }).map((l) => `${pl.ref}.${l.pin}`));
    return [...new Set(legs)].join(' ');
  };
  return (
    <div>
      <div class="part-head">
        <span class="part-ref mono" style={{ borderBottom: `3px solid ${WIRE_COLORS[w.color ?? ''] ?? '#9a6bd1'}` }}>W{index + 1}</span>
        <div>
          <div class="part-name">Jumper wire</div>
          <div class="muted small">{w.color ?? 'no colour'} · wire {index + 1} of {d.wires.length}</div>
        </div>
      </div>
      <dl class="facts">
        <dt>From</dt><dd>{w.from} <span class="muted">{strip(w.from)}</span></dd>
        <dt>To</dt><dd>{w.to} <span class="muted">{strip(w.to)}</span></dd>
      </dl>
      <div class="section-head"><span>Carries</span></div>
      {nets.length
        ? <div class="net-pins">{nets.map((n) => <NetChip key={n} net={n} focus={null} onHoverNet={onHoverNet} onPickNet={onPickNet} />)}</div>
        : <p class="muted small">No net reaches either end yet.</p>}
      {editable ? (
        <>
          <div class="section-head"><span>Colour</span></div>
          <div class="swatches big">
            {Object.entries(WIRE_COLORS).map(([name, hex]) => (
              <button key={name} class={`swatch${w.color === name ? ' on' : ''}`} style={{ background: hex }} title={name} aria-label={name} onClick={() => onEdit([{ op: 'wire', index, color: name }])} />
            ))}
          </div>
          <div class="actions">
            <button class="btn danger" onClick={() => onDeleteWire(index)}>Delete wire</button>
          </div>
          <p class="note small">Drag either end on the board to move it.</p>
        </>
      ) : null}
      <p class="note small">{model.file} · layout.breadboard.wires[{index}]</p>
    </div>
  );
}

function PartDetails({ model, d, focus, selected, editable, placing, onHoverNet, onPickNet, onPickRef, onShowPins, onEdit, onRotate, onPlace }: DetailsProps) {
  const part = selected ? d.parts.find((p) => p.ref === selected) : undefined;
  const def = part && model.defs[part.part];
  if (!part || !def) {
    return (
      <div>
        <p class="empty">Click a part on the breadboard to see what it is and how it's wired.</p>
        <div class="part-picks">
          {d.parts.map((p) => (
            <button key={p.ref} class="chip pin" onClick={() => onPickRef(p.ref)}>
              <span class="mono">{p.ref}</span> <span class="muted">{model.defs[p.part]?.name ?? p.part}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  const placement = d.placements.get(part.ref);
  const beside = placement && !placement.offBoard ? besideSpot(part.ref, def, placement, d.columns) : undefined;
  const spot = model.spec?.layout?.breadboard?.place?.[part.ref];
  const sourcing = model.spec?.sourcing?.[part.ref];
  const issues = model.issues.filter((i) => i.subject === part.ref || i.subject.startsWith(`${part.ref}.`));
  const isBoard = !!def.headers;
  const bands = part.part === 'resistor' ? resistorBands(parseResistance(String(part.value ?? ''))) : [];

  const facts: [string, string][] = Object.entries(part)
    .filter(([k]) => !['ref', 'part', 'note'].includes(k))
    .map(([k, v]) => [propLabel(k), String(v)]);
  if (def.supply) facts.push(['Supply', def.supply]);
  if (def.i2c && !part.i2c) facts.push(['I2C address', def.i2c.join(' or ')]);
  if (def.pinLevels) facts.push(['Logic levels', Object.entries(def.pinLevels).map(([p, v]) => `${p} ${v}`).join(', ')]);
  if (placement) {
    const at = placement.offBoard ? `beside the board at [${spot.off.join(', ')}]` : Array.isArray(spot?.at) ? spot.at.join(', ') : String(spot?.at);
    facts.push(['Placed at', `${at}${placement.rotate ? ` · rotated ${placement.rotate}°` : ''}`]);
  }
  if (sourcing) {
    const price = sourcing.price !== undefined ? `R ${Number(sourcing.price).toFixed(2)}` : '';
    facts.push(['Source', [sourcing.supplier, sourcing.sku, price].filter(Boolean).join(' · ')]);
  }

  // Boards have dozens of pins; list only the wired ones and leave the rest to the pin map.
  const pins = isBoard ? def.pins.filter((p) => d.pinNet.has(`${part.ref}.${p}`)) : def.pins;
  const others = (net: string | undefined) =>
    net ? model.nets.find((n) => n.name === net)?.pins.filter((p) => p.ref !== part.ref).map((p) => `${p.ref}.${p.pin}`) ?? [] : [];

  return (
    <div>
      <div class="part-head">
        <span class="part-ref mono">{part.ref}</span>
        <div>
          <div class="part-name">{def.name}</div>
          <div class="muted small">
            {def.category} · <span class="mono">{part.part}</span>
            {def.verified ? null : <> · <span class="flag warn">unverified</span></>}
          </div>
        </div>
      </div>
      {def.description ? <p class="part-desc">{def.description}</p> : null}
      {part.note ? <p class="callout small">{String(part.note)}</p> : null}

      {bands.length ? (
        <div class="bands">
          <svg viewBox="0 0 64 14" width="96" height="21" aria-hidden="true">
            <line x1="0" y1="7" x2="64" y2="7" stroke="#9aa0a8" stroke-width="1.6" />
            <rect x="12" y="1" width="40" height="12" rx="5" fill="#d9b77e" stroke="#a8874d" stroke-width="0.8" />
            {bands.map((c, i) => <rect key={i} x={i === 3 ? 43 : 17 + i * 6} y="1" width="3.5" height="12" fill={c} />)}
          </svg>
          <span class="small muted">{bands.map(bandName).join(' · ')}</span>
        </div>
      ) : null}

      {facts.length ? (
        <dl class="facts">
          {facts.flatMap(([k, v]) => [<dt key={`k${k}`}>{k}</dt>, <dd key={`v${k}`}>{v}</dd>])}
        </dl>
      ) : null}
      {!placement && d.hasLayout ? <p class="warn-text small">Not placed on the breadboard yet.</p> : null}
      {editable ? (
        <div class="actions">
          {placement ? (
            <>
              <button class="btn" onClick={() => onRotate(part.ref)} title="Shortcut: R">Rotate</button>
              {!placement.offBoard && beside ? (
                <button class="btn" onClick={() => onEdit(moveOps(part.ref, def, beside, d.placements, d.wires, d.columns, d.resolve))} title="Frees its holes; wire to its pins with jumpers">
                  Put beside the board
                </button>
              ) : null}
              <button class="btn" onClick={() => onEdit([{ op: 'unplace', ref: part.ref }])}>Remove from layout</button>
            </>
          ) : (
            <button class={`btn${placing === part.ref ? ' on' : ''}`} onClick={() => onPlace(part.ref)}>
              {placing === part.ref ? 'Click a hole, or a spot beside the board…' : 'Place it'}
            </button>
          )}
        </div>
      ) : null}

      <div class="section-head">
        <span>{isBoard ? `Wired pins · ${pins.length} of ${def.pins.length}` : 'Pins'}</span>
        {isBoard ? <button class="link" onClick={onShowPins}>Full pin map →</button> : null}
      </div>
      {pins.length ? (
        <table class="part-pins">
          <tbody>
            {pins.map((pin) => {
              const net = d.pinNet.get(`${part.ref}.${pin}`);
              // Off the board, a pin's "hole" is whichever jumper is clipped onto it.
              const clipped = d.wires.filter((w) => [w.from, w.to].some((e) => {
                const pe = parseEnd(e);
                return pe?.kind === 'pin' && pe.ref === part.ref && (d.resolve(pe.ref, pe.pin) ?? pe.pin) === pin;
              })).map((w) => `W${w.index + 1}`);
              const holes = placement?.offBoard ? clipped : placement?.legs.filter((l) => l.pin === pin).map((l) => l.hole ?? 'off board') ?? [];
              const optional = isBoard || def.optionalPins.includes(pin);
              return (
                <tr key={pin} class={net && !focus?.ref && focus?.nets.has(net) ? 'on' : ''}>
                  <td class="mono">{pin}</td>
                  <td>
                    {net
                      ? <NetChip net={net} focus={focus} onHoverNet={onHoverNet} onPickNet={onPickNet} />
                      : <span class={`small ${optional ? 'muted' : 'warn-text'}`}>{optional ? 'unused' : 'not connected'}</span>}
                  </td>
                  <td class="mono small muted">{others(net).join(' ')}</td>
                  <td class="mono small muted num" title={placement?.offBoard ? 'Jumper clipped onto this pin' : 'Breadboard hole'}>{holes.join(' ')}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : <p class="empty small">Nothing wired yet.</p>}

      {issues.length ? (
        <>
          <div class="section-head"><span>Issues</span></div>
          <ul class="issue-list">
            {issues.map((i, k) => (
              <li key={k} class={i.level}>
                <span class={`code ${i.level}`}>{i.code}</span>
                <div><span class="mono">{i.subject}</span> {i.message}</div>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

// ---- BOM ----

export function BomPanel({ model, onPickRef }: PanelProps) {
  const result = buildBom(model.spec, model.defs, model.inventory ?? []);
  const lines = result.lines;
  const total = lines.reduce((sum, r) => sum + (r.price ?? 0) * r.qty, 0);
  const priced = lines.some((r) => r.price !== undefined);
  const toBuy = lines.filter((l) => l.short > 0);
  const count = (s: Status) => lines.filter((l) => l.status === s).length;
  const download = () => {
    const blob = new Blob([bomCsv(lines)], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${model.spec?.project ?? 'bom'}-bom.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  if (!lines.length) return <p class="empty">No parts yet.</p>;
  return (
    <div>
      <div class="panel-actions">
        <span class="bom-summary">
          {count('owned') ? <span class="stock owned">{count('owned')} in stock</span> : null}
          {count('substitute') ? <span class="stock substitute">{count('substitute')} stand-in</span> : null}
          {count('partial') ? <span class="stock partial">{count('partial')} short</span> : null}
          {count('buy') ? <span class="stock buy">{count('buy')} to buy</span> : null}
        </span>
        <button class="btn" onClick={download}>Export CSV</button>
      </div>
      {model.inventoryError ? <p class="callout small">{model.inventoryError}</p> : null}
      {!result.stockEntries && result.placeholders ? (
        <p class="callout small">inventory.yaml only has placeholder entries, so nothing counts as owned yet. Add your real parts to see what you can build from stock.</p>
      ) : null}
      <table class="bom">
        <thead>
          <tr><th class="num">Qty</th><th>Part</th><th>From inventory</th></tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.key} class={l.refs.length ? 'pickable' : ''} onClick={() => l.refs.length && onPickRef(l.refs[0])}>
              <td class="num">{l.qty}</td>
              <td>
                <div>{l.name}</div>
                {l.detail ? <div class="muted small">{l.detail}</div> : null}
                {l.refs.length ? <div class="mono small muted">{l.refs.join(', ')}</div> : null}
              </td>
              <td class="small">
                <span class={`stock ${l.status}`}>{STATUS_LABEL[l.status]}</span>
                {l.takes.map((t) => (
                  <div key={t.entry} class="take">
                    {t.count}× {t.bin ? <span class="mono">{t.bin}</span> : null} {t.label}
                    {t.substitute ? <div class="warn-text">{t.substitute}</div> : null}
                    {t.note ? <div class="muted">note: {t.note}</div> : null}
                  </div>
                ))}
                {l.short && l.takes.length ? <div class="bad-text">buy {l.short} more</div> : null}
                {l.price !== undefined ? <div class="muted">{l.supplier ?? ''} R {l.price.toFixed(2)}</div> : null}
              </td>
            </tr>
          ))}
        </tbody>
        {priced ? (
          <tfoot><tr><td /><td>Total (priced lines)</td><td>R {total.toFixed(2)}</td></tr></tfoot>
        ) : null}
      </table>
      {toBuy.length ? (
        <>
          <div class="section-head"><span>Shopping list</span></div>
          <ul class="shopping">
            {toBuy.map((l) => <li key={l.key}><span class="num">{l.short}×</span> {l.name}{l.detail ? <span class="muted"> · {l.detail}</span> : null}</li>)}
          </ul>
        </>
      ) : <p class="note small ok-text">Everything comes from inventory.</p>}
    </div>
  );
}

const STATUS_LABEL: Record<Status, string> = { owned: 'in stock', substitute: 'stand-in', partial: 'short', buy: 'buy' };

// ---- Pin map ----

export function PinsPanel({ model, d, focus, onHoverNet, onPickNet }: PanelProps) {
  const board = d.board;
  const def = board && model.defs[board.part];
  if (!board || !def?.headers) return <p class="empty">No board in this spec.</p>;
  const aliasesOf = (pin: string) => Object.entries(def.aliases).filter(([, t]) => t === pin).map(([a]) => a);
  const flags = (pin: string): [string, string][] => {
    const out: [string, string][] = [];
    const m = /^GPIO(\d+)$/.exec(pin);
    if (def.power[pin]) out.push(['power', 'power']);
    if (!m) return out;
    const n = Number(m[1]);
    if (def.gpio?.flash?.includes(n)) out.push(['flash', 'bad']);
    if (def.gpio?.psram_octal?.includes(n)) out.push(['PSRAM*', 'warn']);
    if (def.gpio?.strapping?.includes(n)) out.push(['boot', 'warn']);
    if (def.gpio?.input_only?.includes(n)) out.push(['in only', 'info']);
    return out;
  };
  const others = (net: string | undefined) =>
    net ? model.nets.find((n) => n.name === net)?.pins.filter((p) => p.ref !== board.ref).map((p) => `${p.ref}.${p.pin}`) ?? [] : [];

  return (
    <div>
      <p class="muted small">{def.name}{def.verified ? '' : ' · pin order unverified'} · pin 1 at the antenna end</p>
      <div class="pin-columns">
        {Object.entries(def.headers).map(([header, pins]) => (
          <div key={header} class="pin-column">
            <div class="pin-header">{header}</div>
            {pins.map((pin, i) => {
              const net = d.pinNet.get(`${board.ref}.${pin}`);
              const used = others(net);
              return (
                <div key={i} class={`pin-row${net ? ' used' : ''}${net && focus?.nets.has(net) ? ' on' : ''}`}>
                  <span class="pin-no">{i + 1}</span>
                  <span class="pin-name mono">
                    {pin}
                    {aliasesOf(pin).length ? <span class="muted"> {aliasesOf(pin).join('/')}</span> : null}
                  </span>
                  <span class="pin-flags">{flags(pin).map(([t, k]) => <span key={t} class={`flag ${k}`}>{t}</span>)}</span>
                  <span class="pin-net">
                    <NetChip net={net} focus={focus} onHoverNet={onHoverNet} onPickNet={onPickNet} />
                    {used.length ? <span class="muted small mono"> {used.join(' ')}</span> : null}
                  </span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <p class="note small">
        <span class="flag warn">boot</span> strapping pin · <span class="flag bad">flash</span> wired to flash, never use ·{' '}
        <span class="flag info">in only</span> input only{def.gpio?.psram_octal ? <> · <span class="flag warn">PSRAM*</span> unusable on octal-PSRAM modules</> : null}
      </p>
    </div>
  );
}

// ---- Nets ----

export function NetsPanel({ model, focus, onHoverNet, onPickNet, onPickRef }: PanelProps) {
  if (!model.nets.length) return <p class="empty">No nets yet.</p>;
  return (
    <ul class="net-list">
      {model.nets.map((net) => (
        <li
          key={net.name}
          class={focus?.nets.has(net.name) ? 'on' : ''}
          onPointerEnter={(e) => { if (e.pointerType !== 'touch') onHoverNet(net.name); }}
          onPointerLeave={() => onHoverNet(null)}
        >
          <button class="net-name mono" onClick={() => onPickNet(net.name)}>{net.name}</button>
          {net.pull ? <span class="flag info">{net.pull}</span> : null}
          <div class="net-pins">
            {net.pins.map((p) => (
              <button key={p.raw} class="chip pin mono" onClick={() => onPickRef(p.ref)} title={p.raw !== `${p.ref}.${p.pin}` ? `written as ${p.raw}` : undefined}>
                {p.ref}.{p.pin}
              </button>
            ))}
          </div>
          {net.note ? <div class="muted small">{net.note}</div> : null}
        </li>
      ))}
    </ul>
  );
}

// ---- Issues ----

export function IssuesPanel({ model, d, onPickNet, onPickRef }: PanelProps) {
  const issues: Issue[] = model.issues;
  if (!issues.length) return <p class="empty ok">proto check passes with no errors or warnings.</p>;
  const refs = new Set(d.parts.map((p) => p.ref));
  const nets = new Set(model.nets.map((n) => n.name));
  const pick = (subject: string) => {
    const ref = subject.split('.')[0];
    if (nets.has(subject)) onPickNet(subject);
    else if (refs.has(ref)) onPickRef(ref);
  };
  return (
    <ul class="issue-list">
      {issues.map((i, k) => (
        <li key={k} class={i.level} onClick={() => pick(i.subject)}>
          <span class={`code ${i.level}`}>{i.code}</span>
          <div>
            <div><span class="mono">{i.subject}</span> {i.message}</div>
            {i.line ? <div class="muted small">line {i.line}</div> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}
