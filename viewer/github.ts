// The Fiddler folder as a GitHub repo, for the web app on GitHub Pages: an iPad
// cannot open a folder, so this reads the public repo and saves by committing to it.
//
// Anyone can read. Saving needs the owner's token, which stays in this browser's
// storage and is only ever sent to api.github.com. Edits apply here at once and are
// committed after a short pause, so a burst of changes to a file is one commit.
// Until then they are kept in storage too, so a closed tab or lost signal loses nothing.

import type { Entry, Tree } from './workspace.ts';

export interface Repo { owner: string; name: string; branch: string }

const API = 'https://api.github.com';
const RAW = 'https://raw.githubusercontent.com';
const TOKEN_KEY = 'fiddler.github.token';
const SAVE_AFTER_MS = 2500;
/** GitHub allows 60 calls an hour without a token and 5000 with one. */
const CHECK_MS = { reader: 150_000, owner: 10_000 };
/** Read up front, together: the files the app parses. Everything else loads when asked for. */
const PARSED = /^(?:parts\/[^/]+\/part|projects\/[^/]+\/build|inventory\/inventory)\.yaml$/;

/** The repo this page belongs to: owner.github.io/name/, or ?github=owner/name on a local test server. */
export function hostedRepo(loc: Pick<Location, 'hostname' | 'pathname' | 'search'> = location): Repo | null {
  const pages = /^([a-z0-9-]+)\.github\.io$/i.exec(loc.hostname);
  const name = loc.pathname.split('/')[1];
  if (pages && name) return { owner: pages[1], name, branch: 'main' };
  if (loc.hostname === 'localhost' || loc.hostname === '127.0.0.1') {
    const m = /^([\w-]+)\/([\w.-]+)$/.exec(new URLSearchParams(loc.search).get('github') ?? '');
    if (m) return { owner: m[1], name: m[2], branch: 'main' };
  }
  return null;
}

const store = {
  get(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } },
  set(key: string, value: string | null) {
    try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* storage may be blocked */ }
  },
};
export const savedToken = () => store.get(TOKEN_KEY);
export const rememberToken = (token: string | null) => store.set(TOKEN_KEY, token);

export class GitHubError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

async function call(path: string, token: string | null, init: RequestInit = {}): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/vnd.github+json', ...(init.headers as Record<string, string>) };
  if (token) headers.Authorization = `Bearer ${token}`;
  let r: Response;
  try { r = await fetch(`${API}${path}`, { ...init, headers, cache: 'no-store' }); } catch { throw new GitHubError(0, 'Could not reach GitHub'); }
  if (r.ok) return r;
  const limited = r.status === 429 || (r.status === 403 && r.headers.get('x-ratelimit-remaining') === '0');
  if (limited) throw new GitHubError(429, `GitHub's hourly limit is used up; ${token ? 'try again later' : 'sign in, or try again later'}`);
  const said = await r.json().then((b) => b?.message, () => undefined);
  throw new GitHubError(r.status, said ?? `GitHub answered ${r.status}`);
}

const repoPath = (r: Repo) => `/repos/${r.owner}/${r.name}`;
const encodePath = (p: string) => p.split('/').map(encodeURIComponent).join('/');

export function toBase64(text: string): string {
  let s = '';
  for (const b of new TextEncoder().encode(text)) s += String.fromCharCode(b);
  return btoa(s);
}

/** Why a token cannot be used here, or null. Storing a loose blob is the one harmless way to test saving. */
export async function tokenProblem(repo: Repo, token: string): Promise<string | null> {
  try {
    await call(`${repoPath(repo)}/git/blobs`, token, { method: 'POST', body: JSON.stringify({ content: 'fiddler access check', encoding: 'utf-8' }) });
    return null;
  } catch (e) {
    const { status, message } = e as GitHubError;
    if (status === 401) return 'GitHub does not accept this token. Check that it was copied whole and has not expired.';
    if (status === 403 || status === 404) return `This token cannot save to ${repo.owner}/${repo.name}. Give it that repository, with Contents set to "Read and write".`;
    return message;
  }
}

interface Node { sha: string | undefined; modified: number }
/** A change not committed yet. `base` is the blob it was made on; undefined for a new file. */
interface Pending { text: string; base: string | undefined }

export class GitHubTree implements Tree {
  /** Called when the saving state changes. */
  onChange: () => void = () => {};
  /** Called with something the user should know. */
  onNotice: (message: string) => void = () => {};
  private repo: Repo;
  private token: string | null;
  private commit = '';
  private nodes = new Map<string, Node>();
  private texts = new Map<string, string>(); // by blob sha
  private pending = new Map<string, Pending>();
  private outdated = new Set<string>(); // commits our own saves replaced; GitHub can briefly still report them
  private queue: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private checked = 0;
  private stamp = 1;
  private closed = false;

  constructor(repo: Repo, token: string | null) { this.repo = repo; this.token = token; }

  get name() { return `${this.repo.owner}/${this.repo.name}`; }
  get writable() { return this.token !== null; }
  get unsaved() { return this.pending.size; }
  private get pendingKey() { return `fiddler.github.pending.${this.name}`; }

  static async open(repo: Repo, token: string | null): Promise<GitHubTree> {
    const t = new GitHubTree(repo, token);
    await t.refresh(true);
    if (token) t.restore();
    return t;
  }

  /** One thing at a time, so a check never lands in the middle of a save. */
  private serial<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => {});
    return run;
  }

  // ---- reading ----

  /** Picks up new commits. Quietly does nothing if it looked recently. */
  refresh(force = false): Promise<void> {
    const due = CHECK_MS[this.token ? 'owner' : 'reader'];
    if (!force && Date.now() - this.checked < due) return Promise.resolve();
    this.checked = Date.now();
    if (this.pending.size && !this.timer) this.saveSoon(); // an earlier save failed: try again
    return this.serial(() => this.load());
  }

  private async load(): Promise<void> {
    const head = await (await call(`${repoPath(this.repo)}/commits/${this.repo.branch}`, this.token, { headers: { Accept: 'application/vnd.github.sha' } })).text();
    if (head === this.commit || this.outdated.has(head)) return;
    const { tree } = await (await call(`${repoPath(this.repo)}/git/trees/${head}?recursive=1`, this.token)).json() as { tree: { path: string; type: string; sha: string }[] };
    const files = tree.filter((n) => n.type === 'blob');
    await Promise.all(files.filter((n) => PARSED.test(n.path) && !this.texts.has(n.sha)).map((n) => this.fetchText(n.path, n.sha, head)));
    const first = !this.nodes.size;
    const next = new Map<string, Node>();
    for (const { path, sha } of files) {
      const old = this.nodes.get(path);
      next.set(path, old && (old.sha === sha || this.pending.has(path)) ? { ...old, sha } : { sha, modified: first ? 1 : this.tick() });
    }
    for (const path of this.pending.keys()) if (!next.has(path)) next.set(path, this.nodes.get(path) ?? { sha: undefined, modified: this.tick() });
    this.nodes = next;
    this.commit = head;
  }

  private tick(): number { return (this.stamp = Math.max(this.stamp + 1, Date.now())); }

  private async fetchText(path: string, sha: string, commit = this.commit): Promise<string> {
    let r = await fetch(this.rawUrl(path, commit)).catch(() => null);
    if (!r?.ok) r = await call(`${repoPath(this.repo)}/git/blobs/${sha}`, this.token, { headers: { Accept: 'application/vnd.github.raw+json' } });
    const text = await r.text();
    this.texts.set(sha, text);
    return text;
  }

  private rawUrl(path: string, commit = this.commit) { return `${RAW}/${this.repo.owner}/${this.repo.name}/${commit}/${encodePath(path)}`; }

  /** Pictures load straight from GitHub when they come into view. */
  url(path: string): string { return this.rawUrl(path); }

  async file(path: string): Promise<File | null> {
    const node = this.nodes.get(path);
    if (!node) return null;
    const text = this.pending.get(path)?.text ?? (node.sha ? this.texts.get(node.sha) ?? await this.fetchText(path, node.sha) : '');
    return new File([text], path.split('/').pop()!, { lastModified: node.modified });
  }

  async list(dir: string): Promise<Entry[]> {
    const prefix = dir ? `${dir}/` : '';
    const seen = new Map<string, Entry>();
    for (const p of this.nodes.keys()) {
      if (!p.startsWith(prefix)) continue;
      const [head, ...rest] = p.slice(prefix.length).split('/');
      seen.set(head, { name: head, kind: rest.length ? 'directory' : 'file' });
    }
    return [...seen.values()];
  }

  // ---- saving ----

  async write(path: string, text: string): Promise<void> {
    if (!this.token) throw new GitHubError(401, 'Sign in to save changes');
    this.stage(path, text, this.pending.get(path)?.base ?? this.nodes.get(path)?.sha);
    this.saveSoon();
  }

  private stage(path: string, text: string, base: string | undefined): void {
    this.pending.set(path, { text, base });
    this.nodes.set(path, { sha: this.nodes.get(path)?.sha, modified: this.tick() });
    this.keep();
  }

  /** Mirrors the unsaved changes to storage. */
  private keep(): void {
    if (this.closed) return;
    store.set(this.pendingKey, this.pending.size ? JSON.stringify([...this.pending]) : null);
    this.onChange();
  }

  /** Changes a closed tab left behind. */
  private restore(): void {
    let left: [string, Pending][] = [];
    try { left = JSON.parse(store.get(this.pendingKey) ?? '[]'); } catch { /* unreadable: nothing to restore */ }
    for (const [path, p] of left) this.stage(path, p.text, p.base);
    if (left.length) this.saveSoon();
  }

  /** Stops this tree, after any save under way; what is unsaved stays in storage for the next one. */
  async close(): Promise<void> {
    clearTimeout(this.timer);
    await this.queue;
    clearTimeout(this.timer);
    this.closed = true;
  }

  private saveSoon(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush(); }, SAVE_AFTER_MS);
  }

  /** Commits what is unsaved now. A failure keeps the changes for the next try. */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.pending.size) return Promise.resolve();
    return this.serial(async () => {
      for (const path of [...this.pending.keys()]) {
        try { await this.save(path); } catch (e) {
          const { status, message } = e as GitHubError;
          this.onNotice(status === 401 || status === 403 || status === 404
            ? 'Not saved: GitHub refused your token. Tap the repo name to sign in again; your changes are kept.'
            : `Not saved yet: ${message}. Your changes are kept and will be tried again.`);
          return;
        }
      }
    });
  }

  private put(path: string, text: string, sha: string | undefined, message: string) {
    return call(`${repoPath(this.repo)}/contents/${encodePath(path)}`, this.token, {
      method: 'PUT',
      body: JSON.stringify({ message, content: toBase64(text), sha, branch: this.repo.branch }),
    });
  }

  private async save(path: string): Promise<void> {
    const sent = this.pending.get(path);
    if (!sent) return;
    let r: Response;
    try {
      r = await this.put(path, sent.text, sent.base, `${sent.base ? 'Update' : 'Add'} ${path} from the app`);
    } catch (e) {
      // 409: the file changed since; 422: a new file turned out to exist already.
      if (![409, 422].includes((e as GitHubError).status)) throw e;
      return this.setAside(path);
    }
    const done = await r.json() as { content: { sha: string }; commit: { sha: string } };
    this.texts.set(done.content.sha, sent.text);
    if (this.commit) this.outdated.add(this.commit);
    const node = this.nodes.get(path);
    if (node) node.sha = done.content.sha;
    const now = this.pending.get(path);
    if (now?.text === sent.text) this.pending.delete(path);
    else if (now) { now.base = done.content.sha; this.saveSoon(); } // edited again while saving
    this.keep();
  }

  /** The file was changed elsewhere too: that version stays, and ours is saved beside it. */
  private async setAside(path: string): Promise<void> {
    const remote = async () => {
      this.outdated.clear();
      this.commit = '';
      await this.load();
      return this.nodes.get(path)?.sha;
    };
    const sha = await remote();
    const ours = this.pending.get(path)!;
    if (sha && (this.texts.get(sha) ?? await this.fetchText(path, sha)) === ours.text) {
      // Already there: an earlier save went through but its answer got lost.
      this.pending.delete(path);
      this.keep();
      return;
    }
    const copy = path.replace(/(\.[^./]+)?$/, `.conflict-${Date.now()}$1`);
    await this.put(copy, ours.text, undefined, `Keep the app's version of ${path}, which also changed elsewhere`);
    this.pending.delete(path);
    if (sha) this.nodes.set(path, { sha, modified: this.tick() }); else this.nodes.delete(path);
    this.keep();
    this.onNotice(`${path.split('/').pop()} was also changed elsewhere, so that version is shown. Yours is saved as ${copy.split('/').pop()}.`);
  }
}
