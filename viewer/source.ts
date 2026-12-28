// Where the app's model comes from, and where its edits go:
//   folder   — the Fiddler folder opened in the browser (the normal case; see workspace.ts),
//              or the GitHub repo the web app is published from (github.ts)
//   server   — proto view, which serves this page over http and owns the files
//   snapshot — an exported file with the model inside it; read-only
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ViewModel } from '../src/view-model.ts';
import type { EditOp } from '../src/edit.ts';
import type { InventoryOp } from '../src/inventory-edit.ts';
import { canWriteFolders, folderFromInput, forgetFolder, pickFolder, savedFolder, Workspace, type ProjectSummary, type SavedFolder } from './workspace.ts';
import { isDesktop } from './desktop.ts';
import { GitHubError, GitHubTree, hostedRepo, rememberToken, savedToken, tokenProblem } from './github.ts';

export type Conn = 'live' | 'offline' | 'snapshot' | 'readonly';

export interface Result { ok: boolean; model?: ViewModel; error?: string; empty?: boolean }

export interface Actions {
  edit(ops: EditOp[]): Promise<Result>;
  undo(): Promise<Result>;
  redo(): Promise<Result>;
  inventory(ops: InventoryOp[]): Promise<Result>;
}

/** What the welcome screen needs while no folder is open. */
export interface FolderGate {
  saved?: string;
  canWrite: boolean;
  /** Running in the desktop app rather than a browser. */
  desktop: boolean;
  /** Last time's folder is being reopened; nothing to click yet. */
  restoring: boolean;
  busy: boolean;
  error: string | null;
  open: () => void;
  reopen: () => void;
  readOnly: (files: FileList) => void;
  /** The repo being opened, in the web app: there is no folder to pick. */
  repo?: string;
}

/** The web app's link to its repo. */
export interface GitHubInfo {
  repo: string;
  signedIn: boolean;
  /** Files changed here and not committed yet. */
  unsaved: number;
  /** Resolves to what is wrong with the token, or null once signed in. */
  signIn: (token: string) => Promise<string | null>;
  signOut: () => Promise<void>;
}

export interface FolderInfo {
  name: string;
  writable: boolean;
  projects: ProjectSummary[];
  project: string | null;
  /** Boards the parts library knows, with how many the inventory holds. */
  boards: { id: string; name: string; stock: number }[];
  setProject: (name: string | null) => void;
  /** Creates and opens a project; resolves to an error message, or null. */
  create: (name: string, description: string, board: string) => Promise<string | null>;
  change: () => void;
}

export interface Source {
  model: ViewModel | null;
  setModel: (m: ViewModel) => void;
  conn: Conn;
  error: string | null;
  actions: Actions | null;
  /** Set while the folder still has to be chosen or re-allowed. */
  gate: FolderGate | null;
  folder: FolderInfo | null;
  github: GitHubInfo | null;
  notice: { text: string } | null;
}

const POLL_MS = 1500;
const PROJECT_KEY = 'fiddler.project';

function storedProject(): string | null {
  const q = new URLSearchParams(location.search).get('project');
  if (q) return q;
  try { return localStorage.getItem(PROJECT_KEY); } catch { return null; }
}

async function serverResult(url: string, body: unknown): Promise<Result> {
  try {
    const r = await fetch(url, { method: 'POST', body: JSON.stringify(body) });
    const json = await r.json();
    return { ok: r.ok, model: json.model, error: r.ok ? undefined : json.error ?? `${r.status} ${r.statusText}`, empty: json.empty };
  } catch (e: any) {
    return { ok: false, error: `Could not reach proto view: ${e?.message ?? e}` };
  }
}

export function useSource(): Source {
  const embedded = window.__MODEL__ ?? null;
  const [repo] = useState(() => (embedded || isDesktop() ? null : hostedRepo()));
  const hub = useRef<GitHubTree | null>(null);
  const [notice, setNotice] = useState<{ text: string } | null>(null);
  const [model, setModel] = useState<ViewModel | null>(embedded);
  const [mode, setMode] = useState<'snapshot' | 'server' | 'folder' | 'probing'>(
    embedded ? 'snapshot' : !repo && location.protocol.startsWith('http') && !isDesktop() ? 'probing' : 'folder',
  );
  const [conn, setConn] = useState<Conn>(embedded ? 'snapshot' : 'offline');
  const [error, setError] = useState<string | null>(null);
  const [ws, setWs] = useState<Workspace | null>(null);
  const [saved, setSaved] = useState<SavedFolder | undefined>();
  const [busy, setBusy] = useState(false);
  // True while last time's folder is being reopened, so the welcome card does not flash up.
  const [restoring, setRestoring] = useState(true);
  const [gateError, setGateError] = useState<string | null>(null);
  const [, bump] = useState(0);
  const modelRef = useRef(model);
  modelRef.current = model;

  // Served over http: proto view if it answers, otherwise the folder app on a web server.
  useEffect(() => {
    if (mode !== 'probing') return;
    fetch('/api/model')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error())))
      .then((m) => { setModel(m); setMode('server'); })
      .catch(() => setMode('folder'));
  }, [mode]);

  useEffect(() => {
    if (mode !== 'server') return;
    const events = new EventSource('/api/events');
    events.addEventListener('model', (e) => setModel(JSON.parse((e as MessageEvent).data)));
    events.onopen = () => setConn('live');
    events.onerror = () => setConn('offline');
    return () => events.close();
  }, [mode]);

  // Folder mode: reuse the folder from last time when the browser still allows it.
  useEffect(() => {
    if (mode !== 'folder' || ws || repo) return;
    savedFolder().then(async (s) => {
      setSaved(s);
      if (s && await s.ready()) {
        try { await start(await s.reopen()); } catch (e: any) { setGateError(String(e?.message ?? e)); }
      }
    }).finally(() => setRestoring(false));
  }, [mode]);

  const start = async (next: Workspace) => {
    const want = storedProject();
    await next.setProject(want && next.projects.includes(want) ? want : next.projects[0] ?? null);
    setWs(next);
    setModel(next.model());
    setConn(next.writable ? 'live' : 'readonly');
    setGateError(null);
  };

  // The web app: open the repo, signed in when a token is remembered.
  const openRepo = async () => {
    await hub.current?.close();
    const connect = async (token: string | null) => {
      const tree = await GitHubTree.open(repo!, token);
      tree.onChange = () => bump((n) => n + 1);
      tree.onNotice = (text) => setNotice({ text });
      hub.current = tree;
      return Workspace.open(tree);
    };
    try { return await connect(savedToken()); } catch (e) {
      if (!(e instanceof GitHubError && e.status === 401)) throw e;
      setNotice({ text: 'Your GitHub token has expired or was revoked. Tap the repo name to sign in again.' });
      return connect(null);
    }
  };
  useEffect(() => {
    if (repo) guarded(openRepo)().finally(() => setRestoring(false));
  }, []);

  // Leaving the page is the last chance to save straight away.
  useEffect(() => {
    if (!repo) return;
    const leave = () => { if (document.visibilityState === 'hidden') hub.current?.flush(); };
    document.addEventListener('visibilitychange', leave);
    return () => document.removeEventListener('visibilitychange', leave);
  }, []);

  const guarded = (run: () => Promise<Workspace>) => async () => {
    setBusy(true);
    try { await start(await run()); } catch (e: any) {
      if (e?.name !== 'AbortError') setGateError(String(e?.message ?? e));
    } finally { setBusy(false); }
  };

  // Pick up changes made outside the app (Claude Code, an editor) while it is in view.
  useEffect(() => {
    if (!ws) return;
    let running = false;
    const tick = async () => {
      if (running || document.visibilityState !== 'visible') return;
      running = true;
      try {
        if (await ws.poll()) setModel(ws.model());
        setConn(ws.writable ? 'live' : 'readonly');
      } catch {
        setConn('offline');
      } finally { running = false; }
    };
    const timer = setInterval(tick, POLL_MS);
    window.addEventListener('focus', tick);
    return () => { clearInterval(timer); window.removeEventListener('focus', tick); };
  }, [ws]);

  let actions: Actions | null = null;
  if (mode === 'server') {
    actions = {
      edit: (ops) => serverResult('/api/edit', { base: modelRef.current?.version, ops }),
      undo: () => serverResult('/api/undo', { base: modelRef.current?.version }),
      redo: () => serverResult('/api/redo', { base: modelRef.current?.version }),
      inventory: (ops) => serverResult('/api/inventory', { base: modelRef.current?.inventoryVersion, ops }),
    };
  } else if (ws) {
    const run = async (job: () => Promise<boolean | void>): Promise<Result> => {
      try {
        const empty = (await job()) === true;
        return { ok: true, model: ws.model(), empty };
      } catch (e: any) {
        return { ok: false, model: ws.model(), error: String(e?.message ?? e) };
      }
    };
    actions = {
      edit: (ops) => run(() => ws.edit(ops, modelRef.current?.version)),
      undo: () => run(async () => (await ws.step(true)) === 'empty'),
      redo: () => run(async () => (await ws.step(false)) === 'empty'),
      inventory: (ops) => run(() => ws.editInventory(ops, modelRef.current?.inventoryVersion)),
    };
  }

  const gate: FolderGate | null = mode === 'folder' && !ws ? {
    saved: saved?.name,
    canWrite: canWriteFolders(),
    desktop: isDesktop(),
    restoring,
    busy,
    error: gateError,
    open: guarded(pickFolder),
    reopen: guarded(repo ? openRepo : () => saved!.reopen()),
    repo: repo ? `${repo.owner}/${repo.name}` : undefined,
    readOnly: (files) => { guarded(() => folderFromInput(files))(); },
  } : null;

  const remember = (name: string | null) => {
    try { if (name) localStorage.setItem(PROJECT_KEY, name); else localStorage.removeItem(PROJECT_KEY); } catch { /* storage may be blocked */ }
  };
  const folder: FolderInfo | null = ws ? {
    name: ws.name,
    writable: ws.writable,
    projects: ws.summaries,
    project: ws.project,
    boards: [...ws.lib.values()].filter((d) => d.category === 'board').map((d) => ({
      id: d.id,
      name: d.name,
      stock: (model?.inventory ?? []).filter((e) => e.part === d.id && !e.placeholder).reduce((n, e) => n + (typeof e.qty === 'number' ? e.qty : 1), 0),
    })).sort((a, b) => b.stock - a.stock || a.name.localeCompare(b.name)),
    setProject: async (name) => {
      await ws.setProject(name);
      remember(name);
      setModel(ws.model());
      bump((n) => n + 1);
    },
    create: async (name, description, board) => {
      try {
        await ws.createProject(name, description, board);
      } catch (e: any) {
        return String(e?.message ?? e);
      }
      remember(name);
      setModel(ws.model());
      bump((n) => n + 1);
      return null;
    },
    change: async () => {
      await forgetFolder();
      setWs(null);
      setModel(null as unknown as ViewModel);
      setSaved(undefined);
      guarded(pickFolder)();
    },
  } : null;

  const github: GitHubInfo | null = repo && ws ? {
    repo: `${repo.owner}/${repo.name}`,
    signedIn: ws.writable,
    unsaved: hub.current?.unsaved ?? 0,
    signIn: async (token) => {
      const problem = await tokenProblem(repo, token);
      if (problem) return problem;
      rememberToken(token);
      try { await start(await openRepo()); return null; } catch (e: any) { return String(e?.message ?? e); }
    },
    signOut: async () => {
      await hub.current?.flush();
      if (hub.current?.unsaved) return;
      rememberToken(null);
      await guarded(openRepo)();
    },
  } : null;

  if (mode === 'probing' && !error) return { model: null, setModel, conn, error, actions, gate: null, folder: null, github, notice };
  return { model, setModel, conn, error, actions, gate, folder, github, notice };
}
