import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Workspace, INVENTORY_FILE, type Tree, type Entry } from '../viewer/workspace.ts';
import { ROOT } from '../src/library.ts';

/** The real parts library and a fixture project, held in memory like a folder on disk. */
class MemoryTree implements Tree {
  name = 'Fiddler';
  writable = true;
  files = new Map<string, { text: string; modified: number }>();
  clock = 1;
  put(path: string, text: string) { this.files.set(path, { text, modified: this.clock++ }); }
  async file(path: string) {
    const f = this.files.get(path);
    return f ? new File([f.text], path.split('/').pop()!, { lastModified: f.modified }) : null;
  }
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
  async write(path: string, text: string) { this.put(path, text); }
}

function folder(): MemoryTree {
  const t = new MemoryTree();
  for (const id of readdirSync(join(ROOT, 'parts'))) t.put(`parts/${id}/part.yaml`, readFileSync(join(ROOT, 'parts', id, 'part.yaml'), 'utf8'));
  t.put('projects/night-light/build.yaml', readFileSync(join(ROOT, 'test/fixtures/night-light.yaml'), 'utf8'));
  t.put('projects/night-light/firmware/main.cpp', '// code lives beside the spec\n');
  t.put('projects/notes-only/README.md', 'not a project: no build.yaml\n');
  t.put(INVENTORY_FILE, readFileSync(join(ROOT, 'test/fixtures/inventory.yaml'), 'utf8'));
  return t;
}

test('opens a Fiddler folder: library, projects with a build.yaml, inventory', async () => {
  const ws = await Workspace.open(folder());
  assert.ok(ws.lib.has('esp32-s3-devkitc-1'));
  assert.deepEqual(ws.projects, ['night-light']);
  await ws.setProject('night-light');
  const m = ws.model();
  assert.equal(m.file, 'projects/night-light/build.yaml');
  assert.equal(m.spec.project, 'night-light');
  assert.ok(m.inventory.length > 0);
});

test('refuses a folder without parts/', async () => {
  const t = new MemoryTree();
  t.put('projects/x/build.yaml', 'spec: 1\n');
  await assert.rejects(Workspace.open(t), /no parts folder/);
});

test('edits save to the folder, and undo puts the text back', async () => {
  const t = folder();
  const ws = await Workspace.open(t);
  await ws.setProject('night-light');
  const before = t.files.get('projects/night-light/build.yaml')!.text;
  await ws.edit([{ op: 'add-wire', from: 'a60', to: 'top-@60', color: 'red' }], ws.model().version);
  const after = t.files.get('projects/night-light/build.yaml')!.text;
  assert.ok(after.includes('{ from: a60, to: top-@60, color: red }'));
  assert.equal(await ws.step(true), 'done');
  assert.equal(t.files.get('projects/night-light/build.yaml')!.text, before);
  assert.equal(await ws.step(true), 'empty');
});

test('changes made outside the app show up on the next poll, and stale edits are refused', async () => {
  const t = folder();
  const ws = await Workspace.open(t);
  await ws.setProject('night-light');
  const stale = ws.model().version;
  assert.equal(await ws.poll(), false);
  // Claude Code rewrites the spec.
  t.put('projects/night-light/build.yaml', t.files.get('projects/night-light/build.yaml')!.text.replace('project: night-light', 'project: night-light-2'));
  assert.equal(await ws.poll(), true);
  assert.equal(ws.model().spec.project, 'night-light-2');
  await assert.rejects(ws.edit([{ op: 'delete-wire', index: 0 }], stale), /changed on disk/);
});

test('shelf edits write inventory.yaml', async () => {
  const t = folder();
  const ws = await Workspace.open(t);
  const m = ws.model();
  const i = m.inventory.findIndex((e) => typeof e.qty === 'number');
  await ws.editInventory([{ op: 'qty', index: i, qty: 42 }], m.inventoryVersion);
  assert.equal(ws.model().inventory[i].qty, 42);
  assert.ok(t.files.get(INVENTORY_FILE)!.text.includes('qty: 42'));
});

test('a new project folder appears without reopening', async () => {
  const t = folder();
  const ws = await Workspace.open(t);
  t.put('projects/plant-sensor/build.yaml', 'spec: 1\nproject: plant-sensor\nnets: []\n');
  for (let i = 0; i < 4; i++) await ws.poll();
  assert.deepEqual(ws.projects, ['night-light', 'plant-sensor']);
});

test('new projects get a starter spec that passes the check, and a folder of their own', async () => {
  const t = folder();
  const ws = await Workspace.open(t);
  await ws.createProject('plant-sensor', 'Waters the "basil"', 'esp32-doit-devkit-v1');
  assert.equal(ws.project, 'plant-sensor');
  assert.deepEqual(ws.projects, ['night-light', 'plant-sensor']);
  const m = ws.model();
  assert.equal(m.file, 'projects/plant-sensor/build.yaml');
  assert.equal(m.spec.description, 'Waters the "basil"');
  assert.deepEqual(m.issues.filter((i) => i.level === 'error'), []);
  assert.equal(ws.summaries.find((p) => p.name === 'night-light')!.files, 1); // its firmware/main.cpp
  await assert.rejects(ws.createProject('plant-sensor', '', 'esp32-doit-devkit-v1'), /already exists/);
  await assert.rejects(ws.createProject('Plant Sensor', '', 'esp32-doit-devkit-v1'), /lowercase/);
  await assert.rejects(ws.createProject('x', '', 'led'), /not a board/);
  // Closing leaves no project open; the model has no spec.
  await ws.setProject(null);
  assert.equal(ws.model().spec, null);
});
