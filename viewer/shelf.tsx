import { useEffect, useMemo, useState } from 'preact/hooks';
import type { ViewModel } from '../src/model.ts';
import type { InventoryEntry } from '../src/bom.ts';
import type { PartDef } from '../src/parts.ts';
import type { InventoryOp } from '../src/inventory-edit.ts';
import { stepQty, validQty } from '../src/qty.ts';
import { canPreview, PartPreview } from './board.tsx';

// Fields that say where or how many, not what the part is.
const META = new Set(['part', 'kit', 'range', 'qty', 'bin', 'note', 'supplier', 'placeholder', 'new', 'photo']);

interface Item { entry: InventoryEntry; index: number; def?: PartDef; photos: string[]; title: string; detail: string; text: string }

type Show = 'model' | 'photo';

function titleOf(e: InventoryEntry, def?: PartDef): string {
  if (def) return def.name;
  const id = String(e.part ?? e.kit ?? 'entry');
  return id.charAt(0).toUpperCase() + id.slice(1).replace(/-/g, ' ');
}

function detailOf(e: InventoryEntry): string {
  const rest = Object.entries(e).filter(([k]) => !META.has(k));
  rest.sort(([a], [b]) => (a === 'value' ? -1 : b === 'value' ? 1 : 0));
  return rest.map(([k, v]) => (k === 'value' ? String(v) : `${k} ${Array.isArray(v) ? v.join(', ') : v}`)).join(' · ');
}

function qtyText(q: unknown): string {
  return q === undefined ? '?' : String(q);
}

/** Notes that mean "check before you rely on it". */
const doubtful = (e: InventoryEntry) => /unknown|untested|unverified|damaged|dead/i.test(String(e.note ?? ''));

export function Shelf({ model, live, onSave }: { model: ViewModel; live: boolean; onSave: (ops: InventoryOp[]) => Promise<boolean> }) {
  const [query, setQuery] = useState('');
  const [bin, setBin] = useState<string | null>(null);
  const [show, setShow] = useState<Show>(() => {
    try { return (localStorage.getItem('proto.shelfShow') as Show) || 'model'; } catch { return 'model'; }
  });
  const [lightbox, setLightbox] = useState<{ photos: string[]; i: number; title: string } | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  useEffect(() => {
    try { localStorage.setItem('proto.shelfShow', show); } catch { /* storage may be blocked */ }
  }, [show]);

  const photoUrl = (name: string) => model.photoUrls?.[name] ?? `photos/${encodeURIComponent(name)}`;

  const items: Item[] = useMemo(() => model.inventory.map((entry, index) => {
    const def = typeof entry.part === 'string' ? model.inventoryDefs?.[entry.part] : undefined;
    const photos = ([] as unknown[]).concat(entry.photo ?? []).map(String);
    const title = titleOf(entry, def);
    const detail = detailOf(entry);
    return { entry, index, def, photos, title, detail, text: `${title} ${entry.part ?? ''} ${detail} ${entry.note ?? ''} ${entry.bin ?? ''}`.toLowerCase() };
  }).filter((it) => it.entry.part || it.entry.kit), [model]);

  const bins = useMemo(() => {
    const seen = [...new Set(items.map((it) => String(it.entry.bin ?? 'unsorted')))];
    return seen.sort((a, b) => (a === 'unsorted' ? 1 : b === 'unsorted' ? -1 : a.localeCompare(b, undefined, { numeric: true })));
  }, [items]);

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const visible = items.filter((it) => (!bin || String(it.entry.bin ?? 'unsorted') === bin) && words.every((w) => it.text.includes(w)));
  const placeholders = items.filter((it) => it.entry.placeholder).length;
  const modelled = items.filter((it) => canPreview(it.def)).length;

  const save = async (it: Item, qty: number | string) => {
    if (!validQty(qty) || qty === it.entry.qty) return;
    setBusy(it.index);
    await onSave([{ op: 'qty', index: it.index, qty }]);
    setBusy(null);
  };

  return (
    <div class="shelf">
      <div class="shelf-bar">
        <input class="shelf-search" type="search" placeholder="Search parts, values, notes" value={query} onInput={(e) => setQuery((e.target as HTMLInputElement).value)} aria-label="Search the shelf" />
        <div class="seg" role="group" aria-label="Card picture">
          <button class={show === 'model' ? 'on' : ''} aria-pressed={show === 'model'} onClick={() => setShow('model')}>Model</button>
          <button class={show === 'photo' ? 'on' : ''} aria-pressed={show === 'photo'} onClick={() => setShow('photo')}>Photo</button>
        </div>
        <span class="muted shelf-count">
          {visible.length} of {items.length} entries · {modelled} drawn from the parts library
          {placeholders ? ` · ${placeholders} placeholders` : ''}
          {live ? '' : ' · read-only snapshot'}
        </span>
      </div>
      <div class="bin-chips" role="group" aria-label="Bins">
        <button class={`fchip${bin === null ? ' on' : ''}`} onClick={() => setBin(null)}>All</button>
        {bins.map((b) => (
          <button key={b} class={`fchip${bin === b ? ' on' : ''}`} onClick={() => setBin(bin === b ? null : b)} title={model.bins?.[b] ?? b}>
            <span class="mono">{b}</span>{model.bins?.[b] ? <span class="bin-name">{model.bins[b]}</span> : null}
          </button>
        ))}
      </div>
      {model.inventoryError ? <div class="shelf-error">{model.inventoryError}</div> : null}

      <div class="shelf-body">
        {bins.filter((b) => visible.some((it) => String(it.entry.bin ?? 'unsorted') === b)).map((b) => (
          <section key={b} class="bin">
            <h2><span class="mono">{b}</span> {model.bins?.[b] ?? ''}</h2>
            <div class="cards">
              {visible.filter((it) => String(it.entry.bin ?? 'unsorted') === b).map((it) => {
                const q = it.entry.qty;
                const out = q === 0 || q === '~0';
                const picture = show === 'photo' || !canPreview(it.def) ? (it.photos[0] ? 'photo' : canPreview(it.def) ? 'model' : 'none') : 'model';
                return (
                  <article key={it.index} class={`card${out ? ' out' : ''}${it.entry.placeholder ? ' placeholder' : ''}`}>
                    <button
                      class={`card-pic ${picture}`}
                      onClick={() => it.photos.length && setLightbox({ photos: it.photos, i: 0, title: it.title })}
                      title={it.photos.length ? 'Open the photo' : 'No photo'}
                      disabled={!it.photos.length}
                    >
                      {picture === 'model' ? <PartPreview def={it.def!} part={it.entry} />
                        : picture === 'photo' ? <img src={photoUrl(it.photos[0])} alt={it.title} loading="lazy" />
                        : <span class="muted">no picture</span>}
                      {it.photos.length > 1 ? <span class="pic-count">{it.photos.length}</span> : null}
                    </button>
                    <div class="card-text">
                      <h3 title={String(it.entry.part ?? '')}>{it.title}</h3>
                      {it.detail ? <p class="card-detail">{it.detail}</p> : null}
                      {it.entry.note ? <p class={`card-note${doubtful(it.entry) ? ' doubt' : ''}`}>{String(it.entry.note)}</p> : null}
                      <p class="card-id mono muted">{String(it.entry.part ?? it.entry.kit)}{it.entry.new ? ' · not in the library' : ''}</p>
                    </div>
                    <div class="qty" aria-label={`Quantity of ${it.title}`}>
                      {live ? (
                        <>
                          <button class="qbtn" aria-label="One fewer" disabled={busy === it.index || stepQty(q, -1) === undefined || out} onClick={() => save(it, stepQty(q, -1)!)}>−</button>
                          {editing === it.index ? (
                            <input
                              class="qinput mono"
                              autoFocus
                              defaultValue={qtyText(q)}
                              onBlur={(e) => { setEditing(null); const v = (e.target as HTMLInputElement).value.trim(); save(it, /^\d+$/.test(v) ? Number(v) : v); }}
                              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditing(null); }}
                            />
                          ) : (
                            <button class="qval mono" onClick={() => setEditing(it.index)} title="Type a count, ~N or some">{qtyText(q)}</button>
                          )}
                          <button class="qbtn" aria-label="One more" disabled={busy === it.index || stepQty(q, 1) === undefined} onClick={() => save(it, stepQty(q, 1)!)}>+</button>
                        </>
                      ) : (
                        <span class="qval mono">{qtyText(q)}</span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        ))}
        {!visible.length ? <div class="empty">Nothing on the shelf matches.</div> : null}
      </div>

      {lightbox ? (
        <div class="lightbox" role="dialog" aria-label={lightbox.title} onClick={() => setLightbox(null)}>
          <img src={photoUrl(lightbox.photos[lightbox.i])} alt={lightbox.title} />
          <div class="lightbox-bar" onClick={(e) => e.stopPropagation()}>
            <span>{lightbox.title}</span>
            <span class="mono muted">{lightbox.photos[lightbox.i]}</span>
            {lightbox.photos.length > 1 ? (
              <button class="fchip" onClick={() => setLightbox({ ...lightbox, i: (lightbox.i + 1) % lightbox.photos.length })}>
                Next ({lightbox.i + 1}/{lightbox.photos.length})
              </button>
            ) : null}
            <button class="fchip" onClick={() => setLightbox(null)}>Close</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
