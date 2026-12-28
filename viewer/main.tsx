import { render } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ViewModel } from '../src/model.ts';
import type { EditOp } from '../src/edit.ts';
import { derive, wireKinds, WIRE_KINDS, type Derived, type Focus, type WireKind } from './derive.ts';
import { Breadboard, WIRE_COLORS, type CameraApi } from './board.tsx';
import { Icon } from './icons.tsx';
import { rotatedSpot, takenHoles } from './editing.ts';
import { BomPanel, PinsPanel, NetsPanel, IssuesPanel, DetailsPanel } from './panels.tsx';
import { Shelf } from './shelf.tsx';
import type { InventoryOp } from '../src/inventory-edit.ts';
import { useSource, type Result } from './source.ts';
import { Welcome } from './welcome.tsx';
import { Projects } from './projects.tsx';
import { GitHubAccess } from './access.tsx';
import './styles.css';

declare global {
  interface Window { __MODEL__?: ViewModel }
}

type Tab = 'part' | 'bom' | 'pins' | 'nets' | 'issues';
type Pinned = { kind: 'net' | 'ref' | 'wire'; id: string } | null;
type Page = 'projects' | 'design' | 'shelf';

const CONN_TITLES: Record<string, string> = {
  live: 'Saves to the Fiddler folder, and picks up changes made there',
  readonly: 'Opened read-only: this browser cannot save to the folder',
  snapshot: 'Exported snapshot; does not update',
  offline: 'Lost the folder or proto view; reopen it',
};

const GITHUB_TITLES: Record<string, string> = {
  live: 'Changes are committed to the GitHub repo a moment after you make them',
  readonly: 'Sign in with a GitHub token to make changes',
  offline: 'GitHub cannot be reached; changes are kept here until it can',
};

function fromHash(): Pinned {
  const m = /^#(net|ref|wire)=(.+)$/.exec(location.hash);
  return m ? { kind: m[1] as 'net' | 'ref' | 'wire', id: decodeURIComponent(m[2]) } : null;
}

/** Nets that reach the strip or rail a wire plugs into. */
function wireNets(d: Derived, index: number): Set<string> {
  const w = d.wires.find((x) => x.index === index);
  const root = w && d.conn.ofEnd(w.from);
  return new Set([...d.netRoots].filter(([, roots]) => root && roots.has(root)).map(([net]) => net));
}

/** Fingers rather than a mouse: the hints say so. */
const TOUCH = matchMedia('(pointer: coarse)').matches;

const storedEdit = () => {
  try { return localStorage.getItem('proto-edit') !== 'off'; } catch { return true; }
};

function App() {
  const source = useSource();
  const { model, setModel, conn, error, actions, folder, github, notice } = source;
  const [access, setAccess] = useState(false);
  const [pinned, setPinned] = useState<Pinned>(fromHash);
  const [tab, setTab] = useState<Tab>(() => (pinned?.kind === 'ref' || pinned?.kind === 'wire' ? 'part' : 'pins'));
  const [hoverRef, setHoverRef] = useState<string | null>(null);
  const [hoverNet, setHoverNet] = useState<string | null>(null);
  const [hand, setHand] = useState(false);
  const [palette, setPalette] = useState(false);
  const camera = useRef<CameraApi | null>(null);
  const zoomLabel = useRef<HTMLButtonElement>(null);
  // The zoom label follows the camera directly, so zooming never re-renders the app.
  const showZoom = (z: number) => { if (zoomLabel.current) zoomLabel.current.textContent = `${Math.round(z * 100)}%`; };
  const [editOn, setEditOn] = useState(storedEdit);
  const [chosenPage, setPage] = useState<Page>(() => (location.search.includes('shelf') ? 'shelf' : 'design'));
  // With the folder open and no project, Design has nothing to show: the project list stands in.
  const page: Page = folder && !folder.project && chosenPage === 'design' ? 'projects' : chosenPage;
  const [placing, setPlacing] = useState<string | null>(null);
  const [wireColor, setWireColor] = useState('auto');
  const [toast, setToast] = useState<string | null>(null);
  const modelRef = useRef(model);
  modelRef.current = model;
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});

  const d = useMemo(() => (model ? derive(model) : null), [model]);
  const kinds = useMemo(() => (model && d ? wireKinds(model, d) : new Map<number, Set<WireKind>>()), [d]);
  // Wire filter: kinds switched off, and a kind previewed on its own while its chip is hovered.
  const [hiddenKinds, setHiddenKinds] = useState<Set<WireKind>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem('proto.wireFilter') ?? '[]')); } catch { return new Set(); }
  });
  const [peekKind, setPeekKind] = useState<WireKind | null>(null);
  useEffect(() => {
    try { localStorage.setItem('proto.wireFilter', JSON.stringify([...hiddenKinds])); } catch { /* storage may be blocked */ }
  }, [hiddenKinds]);

  // The pinned net, part or wire lives in the URL hash, so a view can be linked.
  useEffect(() => {
    const hash = pinned ? `#${pinned.kind}=${encodeURIComponent(pinned.id)}` : '';
    if (location.hash !== hash) history.replaceState(null, '', hash || location.pathname + location.search);
  }, [pinned]);

  useEffect(() => {
    document.title = model?.spec?.project ? `${model.spec.project} · Fiddler` : 'Fiddler';
  }, [model?.spec?.project]);

  useEffect(() => {
    try { localStorage.setItem('proto-edit', editOn ? 'on' : 'off'); } catch { /* storage may be blocked */ }
  }, [editOn]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), Math.max(3500, toast.length * 70));
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => { if (notice) setToast(notice.text); }, [notice]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (source.gate) return <Welcome gate={source.gate} />;
  if (error) return <div class="splash">Could not load the spec: {error}</div>;
  if (!model || !d) return <div class="splash">Loading…</div>;

  const canEdit = conn === 'live' && !!actions;
  const editable = editOn && canEdit && d.hasLayout;
  // A wire shows unless one of its kinds is switched off; hovering a chip previews just that kind.
  const shownKind = (k: Set<WireKind> | undefined) =>
    !k || (peekKind ? k.has(peekKind) : ![...k].some((x) => hiddenKinds.has(x)));
  const kindCount = (id: WireKind) => [...kinds.values()].filter((k) => k.has(id)).length;
  const toggleKind = (id: WireKind, only: boolean) => setHiddenKinds((cur) => {
    if (only) return new Set(WIRE_KINDS.map((k) => k.id).filter((k) => k !== id));
    const next = new Set(cur);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const selected = pinned?.kind === 'ref' ? pinned.id : null;
  const selectedWire = pinned?.kind === 'wire' && d.wires.some((w) => String(w.index) === pinned.id) ? Number(pinned.id) : null;

  // Hover wins over the pinned selection, so you can explore without losing it.
  const focus: Focus | null = hoverNet
    ? { nets: new Set([hoverNet]) }
    : hoverRef
      ? { nets: d.refNets.get(hoverRef) ?? new Set(), ref: hoverRef }
      : pinned?.kind === 'net'
        ? { nets: new Set([pinned.id]) }
        : selected
          ? { nets: d.refNets.get(selected) ?? new Set(), ref: selected }
          : selectedWire !== null
            ? { nets: wireNets(d, selectedWire) }
            : null;

  /** Applies a result from the folder or proto view: the new model, and any message. */
  const settle = (r: Result, kind?: 'undo' | 'redo'): boolean => {
    if (r.model) setModel(r.model);
    if (!r.ok) setToast(r.error ?? 'That did not work');
    else if (r.empty) setToast(kind === 'undo' ? 'Nothing to undo' : 'Nothing to redo');
    return r.ok;
  };
  const send = async (url: string, ops?: EditOp[]): Promise<boolean> => {
    if (!actions) return false;
    if (url.endsWith('undo')) return settle(await actions.undo(), 'undo');
    if (url.endsWith('redo')) return settle(await actions.redo(), 'redo');
    return settle(await actions.edit(ops ?? []));
  };
  const onEdit = (ops: EditOp[]) => send('/api/edit', ops);
  /** Shelf quantity changes, written to inventory.yaml. */
  const onShelf = async (ops: InventoryOp[]): Promise<boolean> => (actions ? settle(await actions.inventory(ops)) : false);

  const openProject = async (name: string) => {
    setPinned(null);
    setPlacing(null);
    if (folder?.project !== name) await folder?.setProject(name);
    setPage('design');
  };
  const closeProject = async () => {
    setPinned(null);
    setPlacing(null);
    await folder?.setProject(null);
    setPage('projects');
  };

  const rotate = (ref: string) => {
    const pl = d.placements.get(ref);
    const part = d.parts.find((p) => p.ref === ref);
    const spot = model.spec?.layout?.breadboard?.place?.[ref];
    const def = part && model.defs[part.part];
    const next = pl && def && spot && rotatedSpot(ref, def, spot, pl, d.columns, takenHoles(d.placements.values(), d.wires, { ref }));
    if (next) onEdit([{ op: 'place', ref, at: next.at, off: next.off, rotate: next.rotate }]);
    else setToast(`${ref} has no room to turn here`);
  };
  const deleteWire = (index: number) => {
    setPinned(null);
    onEdit([{ op: 'delete-wire', index }]);
  };

  keyRef.current = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement)?.closest?.('input, textarea, select')) return;
    if (page !== 'design') return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'Escape') {
      if (palette) setPalette(false);
      else if (placing) setPlacing(null);
      else setPinned(null);
      return;
    }
    // Canvas navigation.
    if (mod && (e.key === '=' || e.key === '+')) { e.preventDefault(); camera.current?.zoomBy(1.15); return; }
    if (mod && e.key === '-') { e.preventDefault(); camera.current?.zoomBy(1 / 1.15); return; }
    if (mod && e.key === '0') { e.preventDefault(); camera.current?.fit(); return; }
    if (!mod && e.shiftKey && e.code === 'Digit1') { camera.current?.fit(); return; }
    if (!mod && e.shiftKey && e.code === 'Digit2' && selected) { camera.current?.focusRef(selected); return; }
    if (!mod && e.shiftKey && e.code === 'Digit0') { camera.current?.zoomTo(1); return; }
    if (!mod && !e.shiftKey && e.key.toLowerCase() === 'h') { setHand(true); return; }
    if (!mod && !e.shiftKey && e.key.toLowerCase() === 'v') { setHand(false); return; }
    if (!editable) return;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      send(e.shiftKey ? '/api/redo' : '/api/undo');
    } else if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      send('/api/redo');
    } else if (!mod && (e.key === 'Delete' || e.key === 'Backspace') && selectedWire !== null) {
      e.preventDefault();
      deleteWire(selectedWire);
    } else if (!mod && e.key.toLowerCase() === 'r' && selected && d.placements.has(selected)) {
      rotate(selected);
    }
  };

  const errors = model.issues.filter((i) => i.level === 'error').length;
  const warnings = model.issues.length - errors;
  const boardDef = d.board ? model.defs[d.board.part] : undefined;
  const same = (a: Pinned, b: Pinned) => !!a && !!b && a.kind === b.kind && a.id === b.id;
  const pick = (p: Pinned) => setPinned((cur) => (same(cur, p) ? null : p));
  // Picking a part or wire opens its details; picking it again unpins it.
  const pickDetail = (p: Pinned) => {
    if (!same(pinned, p)) setTab('part');
    pick(p);
  };
  const pickRef = (ref: string) => pickDetail({ kind: 'ref', id: ref });
  const pickWire = (index: number) => pickDetail({ kind: 'wire', id: String(index) });
  const panelProps = {
    model, d, focus,
    onHoverNet: setHoverNet,
    onPickNet: (net: string) => pick({ kind: 'net', id: net }),
    onPickRef: pickRef,
  };
  const hint = placing
    ? `${TOUCH ? 'Tap' : 'Click'} a hole, or a spot beside the board, to drop ${placing} (its first pin goes there).${TOUCH ? '' : ' Esc cancels.'}`
    : TOUCH
      ? editable ? 'Tap a part, then drag it · hold a hole, then drag for a wire · pinch to zoom' : 'Tap a part to inspect it · drag to look around · pinch to zoom'
    : editable
      ? 'Drag parts, on or off the board · drag from a hole or pin for a wire · scroll to pan, Ctrl+scroll to zoom'
      : 'Click a part to inspect it · scroll to pan, Ctrl+scroll to zoom · Shift+1 shows everything';

  return (
    <div class="app">
      {access && github ? <GitHubAccess github={github} onClose={() => setAccess(false)} /> : null}
      <header class="top">
        <div class="title">
          <h1>
            {page === 'shelf' ? 'Shelf' : page === 'projects' ? 'Projects' : model.spec?.project ?? 'Untitled'}
            {page === 'design' && folder?.project ? (
              <button class="close-project" onClick={closeProject} title="Close this project" aria-label="Close project">×</button>
            ) : null}
          </h1>
          {page === 'shelf' ? <p class="muted">Parts on hand, from inventory.yaml</p>
            : page === 'projects' ? <p class="muted">{folder?.projects.length ?? 0} in {folder?.name}/projects</p>
            : model.spec?.description ? <p class="muted">{model.spec.description}</p> : null}
        </div>
        <div class="seg pages" role="tablist" aria-label="Page">
          {folder ? <button role="tab" aria-selected={page === 'projects'} class={page === 'projects' ? 'on' : ''} onClick={() => setPage('projects')}>Projects</button> : null}
          <button role="tab" aria-selected={page === 'design'} class={page === 'design' ? 'on' : ''} disabled={!!folder && !folder.project} title={folder && !folder.project ? 'Open or create a project first' : undefined} onClick={() => setPage('design')}>Design</button>
          <button role="tab" aria-selected={page === 'shelf'} class={page === 'shelf' ? 'on' : ''} onClick={() => setPage('shelf')}>Shelf</button>
        </div>
        <div class="meta">
          {boardDef && page === 'design' ? <span class="chip">{boardDef.name}</span> : null}
          {page === 'design' ? <button class={`status ${errors ? 'bad' : warnings ? 'warn' : 'ok'}`} onClick={() => setTab('issues')}>
            {errors ? `${errors} error${errors > 1 ? 's' : ''}` : 'check passes'}
            {warnings ? ` · ${warnings} warning${warnings > 1 ? 's' : ''}` : ''}
          </button> : null}
          <span class={`conn ${conn}${github?.unsaved ? ' unsaved' : ''}`} title={github ? GITHUB_TITLES[conn] : CONN_TITLES[conn]}>
            <span class="dot" />{conn === 'readonly' ? 'read-only' : github && conn === 'live' ? (github.unsaved ? 'saving…' : 'saved') : github?.unsaved ? 'offline · unsaved' : conn}
          </span>
          {github ? (
            github.signedIn
              ? <button class="folder-chip mono" onClick={() => setAccess(true)} title="GitHub access">{github.repo}</button>
              : <button class="btn" onClick={() => setAccess(true)}>Sign in to edit</button>
          ) : folder ? (
            <button class="folder-chip mono" onClick={folder.change} title="Open another Fiddler folder">{folder.name}</button>
          ) : page === 'design' ? <span class="file mono muted" title={model.file}>{model.file}</span> : null}
        </div>
      </header>

      {page === 'projects' && folder ? (
        <main class="shelf-page">
          <Projects folder={folder} onOpen={openProject} />
          {toast ? <div class="toast" role="status">{toast}</div> : null}
        </main>
      ) : page === 'shelf' ? (
        <main class="shelf-page">
          <Shelf model={model} live={canEdit} onSave={onShelf} />
          {toast ? <div class="toast" role="status">{toast}</div> : null}
        </main>
      ) : (
      <main class="workspace">
        <section class="canvas" aria-label="Breadboard">
          {d.hasLayout ? (
            <Breadboard
              model={model}
              d={d}
              focus={focus}
              selected={selected}
              selectedWire={selectedWire}
              editable={editable}
              placing={editable ? placing : null}
              wireColor={wireColor}
              hand={hand}
              kinds={kinds}
              shownKind={shownKind}
              camera={camera}
              onZoom={showZoom}
              onHoverRef={setHoverRef}
              onPickRef={pickRef}
              onPickWire={pickWire}
              onClear={() => setPinned(null)}
              onEdit={onEdit}
              onPlaced={() => { setPlacing(null); }}
            />
          ) : (
            <div class="empty canvas-empty">
              {folder && !folder.project
                ? <span>No projects yet. Ask Claude to start one: it goes in <code>projects/&lt;name&gt;/build.yaml</code>, next to that project's code.</span>
                : <span>No breadboard layout in this spec yet. Add <code>layout.breadboard</code> to see it here.</span>}
            </div>
          )}

          {d.hasLayout ? (
            <div class="toolstrip" role="toolbar" aria-label="Canvas tools">
              <button class={`tool${hand ? '' : ' on'}`} onClick={() => setHand(false)} title="Select and move (V)" aria-pressed={!hand}>
                <Icon name="pointer" /><span>Select</span>
              </button>
              <button class={`tool${hand ? ' on' : ''}`} onClick={() => setHand(true)} title="Pan the canvas (H; or hold Space, or drag with the middle button)" aria-pressed={hand}>
                <Icon name="hand" /><span>Hand</span>
              </button>
              {canEdit ? (
                <>
                  <span class="tsep" />
                  <button class={`tool${editOn ? ' on' : ''}`} onClick={() => setEditOn(!editOn)} title={editOn ? 'Editing build.yaml: click to lock' : 'Locked: click to edit build.yaml'} aria-pressed={editOn}>
                    <Icon name={editOn ? 'unlock' : 'lock'} /><span>{editOn ? 'Editing' : 'Locked'}</span>
                  </button>
                  {editable ? (
                    <div class="wirepick">
                      <button class="tool" onClick={() => setPalette(!palette)} title="Colour for new wires" aria-expanded={palette}>
                        <span class="wire-dot" style={{ background: wireColor === 'auto' ? undefined : WIRE_COLORS[wireColor] }} data-auto={wireColor === 'auto' ? '' : undefined} />
                        <span>Wire</span>
                      </button>
                      {palette ? (
                        <div class="palette" role="radiogroup" aria-label="New wire colour">
                          <button role="radio" aria-checked={wireColor === 'auto'} class={`swatch auto${wireColor === 'auto' ? ' on' : ''}`} onClick={() => { setWireColor('auto'); setPalette(false); }} title="By what it carries">A</button>
                          {Object.entries(WIRE_COLORS).map(([name, hex]) => (
                            <button key={name} role="radio" aria-checked={wireColor === name} class={`swatch${wireColor === name ? ' on' : ''}`} style={{ background: hex }} onClick={() => { setWireColor(name); setPalette(false); }} title={name} />
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : null}

          {d.hasLayout && d.wires.length ? (
            <div class="filterbar" role="group" aria-label="Show wires" onPointerLeave={() => setPeekKind(null)}>
              <span class="filter-label">Wires</span>
              {WIRE_KINDS.filter((k) => kindCount(k.id)).map((k) => (
                <button
                  key={k.id}
                  class={`fchip k-${k.id}${hiddenKinds.has(k.id) ? '' : ' on'}`}
                  aria-pressed={!hiddenKinds.has(k.id)}
                  title={`${k.title}. Click to hide or show; Alt-click to show only these.`}
                  onPointerEnter={(e) => { if (e.pointerType !== 'touch') setPeekKind(k.id); }}
                  onClick={(e) => toggleKind(k.id, e.altKey)}
                >
                  <span class="kdot" />{k.label}<span class="kcount">{kindCount(k.id)}</span>
                </button>
              ))}
              {hiddenKinds.size ? <button class="fchip reset" onClick={() => setHiddenKinds(new Set())} title="Show every wire">All</button> : null}
            </div>
          ) : null}

          {d.hasLayout ? (
            <div class="zoombar">
              {editable ? (
                <>
                  <button class="zbtn" onClick={() => send('/api/undo')} title="Undo (Ctrl+Z)" aria-label="Undo"><Icon name="undo" /></button>
                  <button class="zbtn" onClick={() => send('/api/redo')} title="Redo (Ctrl+Y)" aria-label="Redo"><Icon name="redo" /></button>
                  <span class="zsep" />
                </>
              ) : null}
              <button class="zbtn" onClick={() => camera.current?.zoomBy(1 / 1.15)} title="Zoom out (Ctrl −)" aria-label="Zoom out"><Icon name="minus" /></button>
              <button class="zlabel" ref={zoomLabel} onClick={() => camera.current?.zoomTo(1)} title="Back to 100% (Shift 0)">100%</button>
              <button class="zbtn" onClick={() => camera.current?.zoomBy(1.15)} title="Zoom in (Ctrl +)" aria-label="Zoom in"><Icon name="plus" /></button>
              <button class="zbtn" onClick={() => camera.current?.fit()} title="Show everything (Shift 1)" aria-label="Show everything"><Icon name="fit" /></button>
            </div>
          ) : null}

          <div class="infopill">
            {focus && !placing ? (
              <span>
                {focus.ref ? <strong>{focus.ref} </strong> : null}
                {selectedWire !== null && !focus.ref && !hoverNet ? <strong>wire {selectedWire + 1} </strong> : null}
                <span class="mono">{[...focus.nets].join(' · ') || 'no nets'}</span>
              </span>
            ) : (
              <span class="muted">{hint}</span>
            )}
            {d.unplaced.length && !placing ? <span class="warn-text"> · Not placed: {d.unplaced.join(', ')}</span> : null}
          </div>
          {toast ? <div class="toast" role="status">{toast}</div> : null}
        </section>

        <aside class="panel">
          <nav class="tabs" role="tablist">
            {([['part', 'Details'], ['pins', 'Pin map'], ['nets', 'Nets'], ['bom', 'BOM'], ['issues', 'Issues']] as [Tab, string][]).map(([id, label]) => (
              <button key={id} role="tab" aria-selected={tab === id} class={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
                {label}
                {id === 'part' && (selected || selectedWire !== null) ? <span class="tab-ref mono">{selected ?? `wire ${selectedWire! + 1}`}</span> : null}
                {id === 'issues' && model.issues.length ? <span class={`count ${errors ? 'bad' : 'warn'}`}>{model.issues.length}</span> : null}
              </button>
            ))}
          </nav>
          <div class="panel-body">
            {tab === 'part' && (
              <DetailsPanel
                {...panelProps}
                selected={selected}
                selectedWire={selectedWire}
                editable={editable}
                placing={placing}
                onShowPins={() => setTab('pins')}
                onEdit={onEdit}
                onRotate={rotate}
                onDeleteWire={deleteWire}
                onPlace={(ref) => setPlacing(placing === ref ? null : ref)}
              />
            )}
            {tab === 'bom' && <BomPanel {...panelProps} />}
            {tab === 'pins' && <PinsPanel {...panelProps} />}
            {tab === 'nets' && <NetsPanel {...panelProps} />}
            {tab === 'issues' && <IssuesPanel {...panelProps} />}
          </div>
        </aside>
      </main>
      )}
    </div>
  );
}

render(<App />, document.getElementById('app')!);
