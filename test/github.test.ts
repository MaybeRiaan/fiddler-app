import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../src/library.ts';
import { GitHubTree, hostedRepo, tokenProblem } from '../viewer/github.ts';
import { Workspace, INVENTORY_FILE } from '../viewer/workspace.ts';

const REPO = { owner: 'someone', name: 'fiddler-app', branch: 'main' };
const SPEC = 'projects/night-light/build.yaml';
const sha = (s: string) => createHash('sha1').update(s).digest('hex');

/** Enough of GitHub to read a repo and commit to it. */
class FakeGitHub {
  commits: Map<string, string>[] = [];
  messages: string[] = [];
  auth: (string | null)[] = [];
  down = false;
  lag = 0; // answers for the branch head that still name the commit before
  loseAnswer = false;
  constructor(files: Record<string, string>) { this.commits.push(new Map(Object.entries(files))); }
  get files() { return this.commits[this.commits.length - 1]; }
  id(n = this.commits.length - 1) { return `commit${n}`; }
  commit(path: string, text: string, message = 'outside') { this.commits.push(new Map(this.files).set(path, text)); this.messages.push(message); }
  fetch = async (input: any, init: any = {}): Promise<Response> => {
    if (this.down) throw new TypeError('network');
    const url = new URL(String(input));
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    const token = init.headers?.Authorization ?? null;
    if (url.hostname === 'raw.githubusercontent.com') {
      assert.equal(token, null, 'the token only goes to the API');
      const [, , , commit, ...path] = decodeURIComponent(url.pathname).split('/');
      const text = this.commits[Number(commit.slice(6))]?.get(path.join('/'));
      return text === undefined ? new Response('', { status: 404 }) : new Response(text);
    }
    assert.equal(url.hostname, 'api.github.com');
    this.auth.push(token);
    if (token && token !== 'Bearer good') return json(token === 'Bearer reader' ? 403 : 401, { message: 'no' });
    const path = url.pathname.replace('/repos/someone/fiddler-app/', '');
    if (path === 'commits/main') return new Response(this.lag-- > 0 ? this.id(this.commits.length - 2) : this.id());
    if (path.startsWith('git/trees/')) return json(200, { tree: [...this.commits[Number(path.slice(16))]].map(([p, t]) => ({ path: p, type: 'blob', sha: sha(t) })) });
    if (path === 'git/blobs') return json(201, {});
    if (path.startsWith('contents/') && init.method === 'PUT') {
      const p = decodeURIComponent(path.slice(9));
      const body = JSON.parse(init.body);
      const now = this.files.get(p);
      if (now !== undefined && !body.sha) return json(422, { message: 'sha was not supplied' });
      if (body.sha && body.sha !== (now === undefined ? undefined : sha(now))) return json(409, { message: 'does not match' });
      const text = Buffer.from(body.content, 'base64').toString('utf8');
      this.commit(p, text, body.message);
      if (this.loseAnswer) { this.loseAnswer = false; throw new TypeError('network'); }
      return json(200, { content: { sha: sha(text) }, commit: { sha: this.id() } });
    }
    return json(404, { message: `not faked: ${path}` });
  };
}

function repoFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const id of readdirSync(join(ROOT, 'parts'))) files[`parts/${id}/part.yaml`] = readFileSync(join(ROOT, 'parts', id, 'part.yaml'), 'utf8');
  files[SPEC] = readFileSync(join(ROOT, 'test/fixtures/night-light.yaml'), 'utf8');
  files[INVENTORY_FILE] = readFileSync(join(ROOT, 'test/fixtures/inventory.yaml'), 'utf8');
  files['inventory/photos/a b.jpg'] = 'picture';
  return files;
}

let hub: FakeGitHub;
let notices: string[];
beforeEach(() => {
  const kept = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) };
  hub = new FakeGitHub(repoFiles());
  globalThis.fetch = hub.fetch as typeof fetch;
  notices = [];
});
async function open(token: string | null = 'good') {
  const tree = await GitHubTree.open(REPO, token);
  tree.onNotice = (m) => notices.push(m);
  const ws = await Workspace.open(tree);
  await ws.setProject('night-light');
  return { tree, ws };
}
const addWire = (ws: Workspace, n: number) => ws.edit([{ op: 'add-wire', from: `a${n}`, to: `top-@${n}`, color: 'red' }], ws.model().version);

test('the page knows its repo from its own address', () => {
  assert.deepEqual(hostedRepo({ hostname: 'someone.github.io', pathname: '/fiddler-app/', search: '' }), REPO);
  assert.equal(hostedRepo({ hostname: 'example.com', pathname: '/x/', search: '?github=a/b' }), null);
  assert.equal(hostedRepo({ hostname: '', pathname: '/C:/fiddler/App/fiddler.html', search: '' }), null);
});

test('visitors can look but not save, and pictures are links', async () => {
  const { tree, ws } = await open(null);
  assert.equal(ws.writable, false);
  assert.deepEqual(ws.projects, ['night-light']);
  assert.equal(ws.model().photoUrls!['a b.jpg'], 'https://raw.githubusercontent.com/someone/fiddler-app/commit0/inventory/photos/a%20b.jpg');
  assert.ok(hub.auth.every((a) => a === null));
  await assert.rejects(tree.write(SPEC, 'x'), /Sign in/);
});

test('a burst of edits shows at once and becomes one commit', async () => {
  const { tree, ws } = await open();
  await addWire(ws, 60);
  await addWire(ws, 61);
  assert.equal(ws.model().spec.layout.breadboard.wires.filter((w: any) => /^a6[01]$/.test(w.from)).length, 2);
  assert.equal(hub.messages.length, 0);
  assert.equal(tree.unsaved, 1);
  await tree.flush();
  assert.deepEqual(hub.messages, [`Update ${SPEC} from the app`]);
  assert.match(hub.files.get(SPEC)!, /from: a61/);
  assert.equal(tree.unsaved, 0);
});

test('GitHub naming the old commit just after a save does not bring the old file back', async () => {
  const { tree, ws } = await open();
  await addWire(ws, 60);
  await tree.flush();
  hub.lag = 1;
  await tree.refresh(true);
  assert.equal(await ws.poll(), false);
  await addWire(ws, 61);
  await tree.flush();
  assert.match(hub.files.get(SPEC)!, /from: a60[\s\S]*from: a61/);
  assert.deepEqual(notices, []);
});

test('commits made elsewhere show up', async () => {
  const { tree, ws } = await open();
  hub.commit(SPEC, hub.files.get(SPEC)!.replace('project: night-light', 'project: renamed'));
  await tree.refresh(true);
  assert.equal(await ws.poll(), true);
  assert.equal(ws.model().spec.project, 'renamed');
});

test('when both sides changed a file, theirs stays and ours is saved beside it', async () => {
  const { tree, ws } = await open();
  await addWire(ws, 60);
  const theirs = hub.files.get(SPEC)!.replace('project: night-light', 'project: theirs');
  hub.commit(SPEC, theirs);
  await tree.refresh(true); // sees their commit while ours is still waiting
  await tree.flush();
  assert.equal(hub.files.get(SPEC), theirs);
  const copy = [...hub.files.keys()].find((p) => p.includes('.conflict-'))!;
  assert.match(copy, /^projects\/night-light\/build\.conflict-\d+\.yaml$/);
  assert.match(hub.files.get(copy)!, /from: a60/);
  assert.equal(notices.length, 1);
  await ws.poll();
  assert.equal(ws.model().spec.project, 'theirs');
  assert.equal(tree.unsaved, 0);
});

test('a save whose answer was lost is recognised, not taken for a conflict', async () => {
  const { tree, ws } = await open();
  await addWire(ws, 60);
  hub.loseAnswer = true;
  await tree.flush();
  assert.equal(tree.unsaved, 1);
  await tree.flush();
  assert.equal(tree.unsaved, 0);
  assert.equal(hub.messages.length, 1);
});

test('with no signal the edits are kept, also across a closed tab', async () => {
  const { tree, ws } = await open();
  await addWire(ws, 60);
  hub.down = true;
  await tree.flush();
  assert.equal(tree.unsaved, 1);
  assert.match(notices[0], /kept/);
  await tree.close();
  hub.down = false;
  const again = await open();
  assert.match(JSON.stringify(again.ws.model().spec.layout), /a60/);
  await again.tree.flush();
  assert.match(hub.files.get(SPEC)!, /from: a60/);
});

test('a new project is committed as a new file, with its accents intact', async () => {
  const { tree, ws } = await open();
  await ws.createProject('plant', 'Sensör µ', 'esp32-doit-devkit-v1');
  await tree.flush();
  assert.match(hub.files.get('projects/plant/build.yaml')!, /Sensör µ/);
  assert.deepEqual(hub.messages, ['Add projects/plant/build.yaml from the app']);
});

test('tokens that cannot save are explained', async () => {
  assert.equal(await tokenProblem(REPO, 'good'), null);
  assert.match((await tokenProblem(REPO, 'reader'))!, /Read and write/);
  assert.match((await tokenProblem(REPO, 'junk'))!, /does not accept/);
});
