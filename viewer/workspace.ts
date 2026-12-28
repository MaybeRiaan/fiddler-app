// The Fiddler folder, opened in the browser. The app reads parts/, projects/ and
// inventory/ straight from disk, writes edits back, and polls for changes made
// elsewhere (Claude Code, an editor), so no server is needed.
//
// Chrome and Edge get a writable folder through the File System Access API; other
// browsers can still open the folder read-only through a directory <input>. The
// desktop app (src-tauri/) reads and writes through its own commands (desktop.ts), and
// the web app reads and commits to the GitHub repo it is published from (github.ts).

import { parse } from 'yaml';
import { partDef, type Library } from '../src/parts.ts';
import { buildViewModel, textVersion, type ViewModel } from '../src/view-model.ts';
import { applyEdits, EditError, type EditOp } from '../src/edit.ts';
import { applyInventoryEdits, type InventoryOp } from '../src/inventory-edit.ts';
import { projectNameProblem, starterSpec } from '../src/new-project.ts';
import { isDesktop, openDesktopPath, pickDesktopPath, rememberDesktopPath, savedDesktopPath } from './desktop.ts';

export const INVENTORY_FILE = 'inventory/inventory.yaml';
export const PHOTO_DIR = 'inventory/photos';
const PHOTO_EXT = /\.(jpe?g|png|webp)$/i;

export interface Entry { name: string; kind: 'file' | 'directory' }

/** A folder tree the workspace can read, and write when `writable`. Paths use '/'. */
export interface Tree {
  name: string;
  writable: boolean;
  file(path: string): Promise<File | null>;
  list(dir: string): Promise<Entry[]>;
  write(path: string, text: string): Promise<void>;
  /** Looks for outside changes, for a tree that is not simply read afresh each time. */
  refresh?(): Promise<void>;
  /** An address a picture can load from, instead of reading every one up front. */
  url?(path: string): string;
}

// ---- Trees ----

export class HandleTree implements Tree {
  writable = true;
  private root: FileSystemDirectoryHandle;
  constructor(root: FileSystemDirectoryHandle) { this.root = root; }
  get name() { return this.root.name; }

  private async dir(parts: string[], create = false): Promise<FileSystemDirectoryHandle | null> {
    let d = this.root;
    for (const p of parts) {
      try { d = await d.getDirectoryHandle(p, { create }); } catch { return null; }
    }
    return d;
  }

  async file(path: string): Promise<File | null> {
    const parts = path.split('/');
    const d = await this.dir(parts.slice(0, -1));
    try { return d ? await (await d.getFileHandle(parts[parts.length - 1])).getFile() : null; } catch { return null; }
  }

  async list(dir: string): Promise<Entry[]> {
    const d = await this.dir(dir ? dir.split('/') : []);
    const out: Entry[] = [];
    if (!d) return out;
    for await (const h of (d as any).values() as AsyncIterable<FileSystemHandle>) out.push({ name: h.name, kind: h.kind });
    return out;
  }

  async write(path: string, text: string): Promise<void> {
    const parts = path.split('/');
    const d = await this.dir(parts.slice(0, -1), true);
    if (!d) throw new Error(`cannot open the folder for ${path}`);
    const w = await (await d.getFileHandle(parts[parts.length - 1], { create: true })).createWritable();
    await w.write(text);
    await w.close();
  }
}

/** A folder picked through <input webkitdirectory>: a snapshot of its files, read-only. */
class FileListTree implements Tree {
  writable = false;
  private files = new Map<string, File>();
  name: string;
  constructor(list: FileList) {
    const all = [...list];
    this.name = all[0]?.webkitRelativePath.split('/')[0] ?? 'folder';
    for (const f of all) this.files.set(f.webkitRelativePath.split('/').slice(1).join('/'), f);
  }
  async file(path: string) { return this.files.get(path) ?? null; }
  async list(dir: string): Promise<Entry[]> {
    const prefix = dir ? `${dir}/` : '';
    const seen = new Map<string, Entry>();
    for (const p of this.files.keys()) {
      if (!p.startsWith(prefix)) continue;
      const [head, ...rest] = p.slice(prefix.length).split('/');
      seen.set(head, { name: head, kind: rest.length ? 'directory' : 'file' });
    }
    return [...seen.values()];
  }
  async write(): Promise<void> { throw new EditError('this folder was opened read-only; use Chrome or Edge to save changes'); }
}

// ---- Remembering the folder between visits ----

function idb<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest): Promise<T | undefined> {
  return new Promise((resolve) => {
    try {
      const open = indexedDB.open('fiddler', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('handles');
      open.onerror = () => resolve(undefined);
      open.onsuccess = () => {
        const req = run(open.result.transaction('handles', mode).objectStore('handles'));
        req.onsuccess = () => resolve(req.result as T);
        req.onerror = () => resolve(undefined);
      };
    } catch {
      resolve(undefined);
    }
  });
}

export const canWriteFolders = () => isDesktop() || typeof (window as any).showDirectoryPicker === 'function';

/** The folder opened last time. `ready` is false while the browser wants a click to allow it again. */
export interface SavedFolder {
  name: string;
  ready(): Promise<boolean>;
  reopen(): Promise<Workspace>;
}

export async function savedFolder(): Promise<SavedFolder | undefined> {
  if (isDesktop()) {
    const path = savedDesktopPath();
    if (!path) return undefined;
    return {
      name: path.split(/[\\/]/).filter(Boolean).pop() ?? path,
      ready: async () => true,
      reopen: async () => Workspace.open(await openDesktopPath(path)),
    };
  }
  const h = await idb<FileSystemDirectoryHandle>('readonly', (s) => s.get('root'));
  if (!h) return undefined;
  return {
    name: h.name,
    ready: async () => (await (h as any).queryPermission({ mode: 'readwrite' }).catch(() => 'denied')) === 'granted',
    reopen: () => reopenFolder(h),
  };
}

export async function forgetFolder(): Promise<void> {
  if (isDesktop()) rememberDesktopPath(null);
  else await idb('readwrite', (s) => s.delete('root'));
}

async function reopenFolder(h: FileSystemDirectoryHandle): Promise<Workspace> {
  if ((await (h as any).requestPermission({ mode: 'readwrite' })) !== 'granted') throw new Error('Permission to edit the folder was not given');
  return Workspace.open(new HandleTree(h));
}

export async function pickFolder(): Promise<Workspace> {
  if (isDesktop()) {
    const path = await pickDesktopPath();
    if (!path) throw Object.assign(new Error('No folder picked'), { name: 'AbortError' });
    const ws = await Workspace.open(await openDesktopPath(path));
    rememberDesktopPath(path);
    return ws;
  }
  const h: FileSystemDirectoryHandle = await (window as any).showDirectoryPicker({ id: 'fiddler', mode: 'readwrite' });
  const ws = await Workspace.open(new HandleTree(h));
  await idb('readwrite', (s) => s.put(h, 'root'));
  return ws;
}

export async function folderFromInput(list: FileList): Promise<Workspace> {
  return Workspace.open(new FileListTree(list));
}

// ---- The workspace ----

interface Text { text: string; modified: number }

/** What the Projects page shows for each project, read from its build.yaml. */
export interface ProjectSummary {
  name: string;
  description?: string;
  board?: string;
  parts: number;
  nets: number;
  /** Other files in the project folder, e.g. firmware. */
  files: number;
  modified: number;
}

export class Workspace {
  lib: Library = new Map();
  projects: string[] = [];
  summaries: ProjectSummary[] = [];
  project: string | null = null;
  private spec: Text | null = null;
  private inventory: Text | null = null;
  private partsStamp = '';
  private photos: Record<string, string> = {};
  private polls = 0;
  private undo: { before: string; after: string }[] = [];
  private redo: { before: string; after: string }[] = [];

  private tree: Tree;
  private constructor(tree: Tree) { this.tree = tree; }

  get name() { return this.tree.name; }
  get writable() { return this.tree.writable; }
  get specPath() { return this.project ? `projects/${this.project}/build.yaml` : ''; }

  static async open(tree: Tree): Promise<Workspace> {
    const top = await tree.list('');
    if (!top.some((e) => e.name === 'parts' && e.kind === 'directory')) {
      throw new Error(`"${tree.name}" has no parts folder. Pick the Fiddler folder itself, the one holding App, parts, projects and inventory.`);
    }
    const ws = new Workspace(tree);
    await ws.loadParts();
    await ws.loadProjects();
    ws.inventory = await ws.read(INVENTORY_FILE);
    await ws.loadPhotos();
    return ws;
  }

  private async read(path: string): Promise<Text | null> {
    const f = await this.tree.file(path);
    return f ? { text: await f.text(), modified: f.lastModified } : null;
  }

  private async partFiles(): Promise<{ id: string; file: File }[]> {
    const out: { id: string; file: File }[] = [];
    for (const e of await this.tree.list('parts')) {
      if (e.kind !== 'directory') continue;
      const file = await this.tree.file(`parts/${e.name}/part.yaml`);
      if (file) out.push({ id: e.name, file });
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  private async loadParts(files?: { id: string; file: File }[]): Promise<void> {
    files ??= await this.partFiles();
    const lib: Library = new Map();
    for (const { id, file } of files) {
      try {
        const raw = parse(await file.text());
        if (raw?.id === id) lib.set(id, partDef(raw));
      } catch {
        // A part.yaml that does not parse is skipped; proto check reports it.
      }
    }
    this.lib = lib;
    this.partsStamp = files.map((f) => `${f.id}:${f.file.lastModified}`).join('|');
  }

  private async loadProjects(): Promise<void> {
    const summaries: ProjectSummary[] = [];
    for (const e of await this.tree.list('projects')) {
      if (e.kind !== 'directory') continue;
      const f = await this.tree.file(`projects/${e.name}/build.yaml`);
      if (!f) continue;
      let spec: any = null;
      try { spec = parse(await f.text()); } catch { /* still listed; the checker reports it */ }
      const files = (await this.tree.list(`projects/${e.name}`)).filter((x) => x.name !== 'build.yaml').length;
      summaries.push({
        name: e.name,
        description: typeof spec?.description === 'string' ? spec.description : undefined,
        board: typeof spec?.board?.part === 'string' ? spec.board.part : undefined,
        parts: Array.isArray(spec?.parts) ? spec.parts.length : 0,
        nets: Array.isArray(spec?.nets) ? spec.nets.length : 0,
        files,
        modified: f.lastModified,
      });
    }
    this.summaries = summaries.sort((a, b) => a.name.localeCompare(b.name));
    this.projects = this.summaries.map((p) => p.name);
    if (this.project && !this.projects.includes(this.project)) this.project = null;
  }

  /** Creates projects/<name>/build.yaml from the starter spec and opens it. */
  async createProject(name: string, description: string, board: string): Promise<void> {
    const problem = projectNameProblem(name, this.projects);
    if (problem) throw new EditError(problem);
    if (this.lib.get(board)?.category !== 'board') throw new EditError(`${board} is not a board in the parts library`);
    const path = `projects/${name}/build.yaml`;
    if (await this.tree.file(path)) throw new EditError(`${path} already exists`);
    await this.tree.write(path, starterSpec(name, description, board));
    await this.loadProjects();
    await this.setProject(name);
  }

  private async loadPhotos(): Promise<void> {
    for (const url of Object.values(this.photos)) URL.revokeObjectURL(url);
    this.photos = {};
    for (const e of await this.tree.list(PHOTO_DIR)) {
      if (e.kind !== 'file' || !PHOTO_EXT.test(e.name)) continue;
      if (this.tree.url) { this.photos[e.name] = this.tree.url(`${PHOTO_DIR}/${e.name}`); continue; }
      const f = await this.tree.file(`${PHOTO_DIR}/${e.name}`);
      if (f) this.photos[e.name] = URL.createObjectURL(f);
    }
  }

  async setProject(name: string | null): Promise<void> {
    this.project = name && this.projects.includes(name) ? name : null;
    this.spec = this.project ? await this.read(this.specPath) : null;
    this.undo = [];
    this.redo = [];
  }

  model(): ViewModel {
    const m = buildViewModel({
      specText: this.spec?.text ?? null,
      file: this.specPath,
      lib: this.lib,
      live: this.writable,
      inventoryText: this.inventory?.text ?? null,
    });
    m.photoUrls = this.photos;
    return m;
  }

  /** Looks for changes made outside the app; true when the model needs rebuilding. */
  async poll(): Promise<boolean> {
    await this.tree.refresh?.();
    this.polls++;
    let changed = false;
    if (this.project) {
      const f = await this.tree.file(this.specPath);
      if (!f) {
        await this.loadProjects();
        await this.setProject(null);
        return true;
      }
      if (f.lastModified !== this.spec?.modified) {
        const text = await f.text();
        if (text !== this.spec?.text) changed = true;
        this.spec = { text, modified: f.lastModified };
      }
    }
    const inv = await this.tree.file(INVENTORY_FILE);
    if ((inv?.lastModified ?? 0) !== (this.inventory?.modified ?? 0)) {
      const text = inv ? await inv.text() : null;
      if (text !== (this.inventory?.text ?? null)) changed = true;
      this.inventory = inv && text !== null ? { text, modified: inv.lastModified } : null;
    }
    // Parts, projects and photos change less often; look every few polls.
    if (this.polls % 4 === 0) {
      const files = await this.partFiles();
      if (files.map((f) => `${f.id}:${f.file.lastModified}`).join('|') !== this.partsStamp) {
        await this.loadParts(files);
        changed = true;
      }
      const stamp = () => this.summaries.map((p) => `${p.name}:${p.modified}:${p.files}`).join('|');
      const before = stamp();
      await this.loadProjects();
      if (stamp() !== before) changed = true;
      const photoNames = (await this.tree.list(PHOTO_DIR)).filter((e) => PHOTO_EXT.test(e.name)).map((e) => e.name).sort().join('|');
      if (photoNames !== Object.keys(this.photos).sort().join('|')) {
        await this.loadPhotos();
        changed = true;
      }
    }
    return changed;
  }

  /** Rereads a file just before writing it, so an edit never overwrites changes made elsewhere. */
  private async fresh(path: string, base: string | undefined, what: string): Promise<string> {
    const t = await this.read(path);
    const text = t?.text ?? '';
    if (textVersion(text) !== base) {
      await this.poll();
      throw new EditError(`${what} changed on disk; reloaded, try again`);
    }
    return text;
  }

  private async writeSpec(text: string): Promise<void> {
    await this.tree.write(this.specPath, text);
    this.spec = (await this.read(this.specPath)) ?? { text, modified: Date.now() };
  }

  async edit(ops: EditOp[], base: string | undefined): Promise<void> {
    if (!this.project) throw new EditError('no project is open');
    const text = await this.fresh(this.specPath, base, 'build.yaml');
    const next = applyEdits(text, ops);
    if (next === text) return;
    await this.writeSpec(next);
    this.undo.push({ before: text, after: next });
    this.redo.length = 0;
  }

  /** Steps through the app's own edits, and only while nothing else has touched the file. */
  async step(isUndo: boolean): Promise<'done' | 'empty'> {
    const [from, to] = isUndo ? [this.undo, this.redo] : [this.redo, this.undo];
    const step = from[from.length - 1];
    if (!step) return 'empty';
    const current = (await this.read(this.specPath))?.text;
    if (current !== (isUndo ? step.after : step.before)) {
      this.undo.length = this.redo.length = 0;
      await this.poll();
      throw new EditError('build.yaml was changed outside the app, so the undo history was cleared');
    }
    from.pop();
    to.push(step);
    await this.writeSpec(isUndo ? step.before : step.after);
    return 'done';
  }

  async editInventory(ops: InventoryOp[], base: string | undefined): Promise<void> {
    const text = await this.fresh(INVENTORY_FILE, base, 'inventory.yaml');
    const next = applyInventoryEdits(text, ops);
    if (next === text) return;
    await this.tree.write(INVENTORY_FILE, next);
    this.inventory = (await this.read(INVENTORY_FILE)) ?? { text: next, modified: Date.now() };
  }
}
