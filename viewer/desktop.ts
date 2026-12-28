// The Fiddler folder in the desktop app (src-tauri/). The Rust side holds the
// folder and answers a few file commands; window.__TAURI__ is Tauri's own global,
// so this page needs no Tauri package and still runs unchanged in a browser.

import type { Entry, Tree } from './workspace.ts';

interface TauriGlobal { core: { invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> } }

const tauri = (): TauriGlobal | undefined => (window as any).__TAURI__;
const invoke = <T>(cmd: string, args?: Record<string, unknown>) => tauri()!.core.invoke<T>(cmd, args);

const FOLDER_KEY = 'fiddler.folder';

export const isDesktop = () => tauri() !== undefined;

export class DesktopTree implements Tree {
  writable = true;
  name: string;
  constructor(name: string) { this.name = name; }

  async file(path: string): Promise<File | null> {
    const modified = await invoke<number | null>('stat', { rel: path });
    if (modified === null) return null;
    const bytes = await invoke<ArrayBuffer>('read', { rel: path });
    return new File([bytes], path.split('/').pop()!, { lastModified: modified });
  }

  list(dir: string): Promise<Entry[]> { return invoke<Entry[]>('list', { rel: dir }); }

  async write(path: string, text: string): Promise<void> { await invoke('write', { rel: path, text }); }
}

/** The system folder picker; null when it is cancelled. */
export const pickDesktopPath = () => invoke<string | null>('pick_folder');

export async function openDesktopPath(path: string): Promise<DesktopTree> {
  return new DesktopTree(await invoke<string>('open_folder', { path }));
}

/** The folder opened last time. */
export function savedDesktopPath(): string | null {
  try { return localStorage.getItem(FOLDER_KEY); } catch { return null; }
}

export function rememberDesktopPath(path: string | null): void {
  try { if (path) localStorage.setItem(FOLDER_KEY, path); else localStorage.removeItem(FOLDER_KEY); } catch { /* storage may be blocked */ }
}
