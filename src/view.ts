import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, readdirSync, watch, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { loadLibrary, ROOT, PARTS_DIR } from './library.ts';
import { buildModel, textVersion, photoDir, INVENTORY_PATH, type ViewModel } from './model.ts';
import { applyInventoryEdits, type InventoryOp } from './inventory-edit.ts';
import { applyEdits, EditError, type EditOp } from './edit.ts';

const VIEWER_HTML = join(ROOT, 'App', 'fiddler.html');

function viewerHtml(): string | undefined {
  return existsSync(VIEWER_HTML) ? readFileSync(VIEWER_HTML, 'utf8') : undefined;
}

/** The viewer page with a model embedded, so it works as a standalone file. */
function embed(html: string, model: ViewModel): string {
  const json = JSON.stringify(model).replace(/</g, '\\u003c');
  return html.replace('<!--MODEL-->', `<script>window.__MODEL__ = ${json};</script>`);
}

export function exportView(file: string, out: string, inventory = INVENTORY_PATH, photos = false): number {
  const html = viewerHtml();
  if (!html) return missingBuild();
  const path = resolve(file);
  const model = buildModel(path, relative(process.cwd(), path), loadLibrary(), false, inventory);
  // A snapshot has no server to fetch photos from, so they travel inside it when asked for.
  if (photos) model.photoUrls = photoDataUrls(inventory);
  writeFileSync(out, embed(html, model));
  console.log(`wrote ${out}`);
  return 0;
}

export async function serveView(file: string, opts: { port: number; open: boolean; inventory?: string }): Promise<number> {
  const inventory = resolve(opts.inventory ?? INVENTORY_PATH);
  const html = viewerHtml();
  if (!html) return missingBuild();
  const path = resolve(file);
  if (!existsSync(path)) {
    console.error(`cannot read ${file}`);
    return 2;
  }
  const display = relative(process.cwd(), path) || basename(path);
  let lib = loadLibrary();
  const model = () => buildModel(path, display, lib, true, inventory);
  const clients = new Set<ServerResponse>();
  // Undo history for edits made from the viewer, as file texts before and after.
  const undo: { before: string; after: string }[] = [];
  const redo: { before: string; after: string }[] = [];

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const write = (text: string) => {
    writeFileSync(path, text);
    return model();
  };

  const handleEdit = async (req: IncomingMessage, res: ServerResponse, url: string) => {
    let body: { base?: string; ops?: EditOp[] };
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      return json(res, 400, { error: 'request body is not JSON' });
    }
    const text = readFileSync(path, 'utf8');
    if (body.base !== textVersion(text)) {
      return json(res, 409, { error: `${display} changed on disk; reloaded, try again`, model: model() });
    }
    if (url === '/api/edit') {
      try {
        const next = applyEdits(text, body.ops ?? []);
        if (next === text) return json(res, 200, { model: model() });
        undo.push({ before: text, after: next });
        redo.length = 0;
        return json(res, 200, { model: write(next) });
      } catch (e) {
        if (e instanceof EditError) return json(res, 422, { error: e.message });
        throw e;
      }
    }
    // Undo and redo only step through our own edits, and only while nothing else has touched the file.
    const isUndo = url === '/api/undo';
    const [from, to] = isUndo ? [undo, redo] : [redo, undo];
    const step = from[from.length - 1];
    if (!step) return json(res, 200, { model: model(), empty: true });
    if (text !== (isUndo ? step.after : step.before)) {
      undo.length = redo.length = 0;
      return json(res, 409, { error: `${display} was changed outside the viewer, so the undo history was cleared`, model: model() });
    }
    from.pop();
    to.push(step);
    return json(res, 200, { model: write(isUndo ? step.before : step.after) });
  };

  /** Shelf edits to inventory.yaml; refused if the file changed since the page loaded. */
  const handleInventory = async (req: IncomingMessage, res: ServerResponse) => {
    let body: { base?: string; ops?: InventoryOp[] };
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      return json(res, 400, { error: 'request body is not JSON' });
    }
    const text = existsSync(inventory) ? readFileSync(inventory, 'utf8') : '';
    if (body.base !== textVersion(text)) {
      return json(res, 409, { error: `${basename(inventory)} changed on disk; reloaded, try again`, model: model() });
    }
    try {
      const next = applyInventoryEdits(text, body.ops ?? []);
      if (next !== text) writeFileSync(inventory, next);
      return json(res, 200, { model: model() });
    } catch (e) {
      if (e instanceof EditError) return json(res, 422, { error: e.message });
      throw e;
    }
  };

  const photos = photoDir(inventory);
  const server = createServer((req, res) => {
    const url = req.url?.split('?')[0];
    if (req.method === 'POST' && (url === '/api/edit' || url === '/api/undo' || url === '/api/redo')) {
      handleEdit(req, res, url).catch((e) => json(res, 500, { error: String(e?.message ?? e) }));
    } else if (req.method === 'POST' && url === '/api/inventory') {
      handleInventory(req, res).catch((e) => json(res, 500, { error: String(e?.message ?? e) }));
    } else if (url?.startsWith('/photos/')) {
      // Plain file names only, so a request cannot climb out of the photo folder.
      const name = decodeURIComponent(url.slice('/photos/'.length));
      const type = PHOTO_TYPES[name.slice(name.lastIndexOf('.')).toLowerCase()];
      const file = join(photos, name);
      if (!type || /[\\/]|^\./.test(name) || !existsSync(file)) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': type, 'cache-control': 'max-age=3600' });
      res.end(readFileSync(file));
    } else if (url === '/' || url === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(html);
    } else if (url === '/api/model') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(model()));
    } else if (url === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(': connected\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
    } else {
      res.writeHead(404).end();
    }
  });

  // Editors often replace the file rather than write it, so watch the folder.
  let timer: NodeJS.Timeout | undefined;
  const push = (why: string) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!existsSync(path)) return;
      const data = JSON.stringify(model());
      for (const c of clients) c.write(`event: model\ndata: ${data}\n\n`);
      console.log(`${new Date().toLocaleTimeString()}  ${why} changed, updated ${clients.size} view(s)`);
    }, 80);
  };
  watch(dirname(path), (_event, name) => { if (name === basename(path)) push(display); });
  watch(PARTS_DIR, { recursive: true }, () => { lib = loadLibrary(); push('parts library'); });
  if (existsSync(dirname(inventory))) watch(dirname(inventory), (_event, name) => { if (name === basename(inventory)) push(basename(inventory)); });
  // Keep proxies from closing idle event streams.
  setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 25_000).unref();

  const port = await listen(server, opts.port);
  const url = `http://localhost:${port}/`;
  console.log(`proto view: ${display}\n${url}\nwatching for changes, Ctrl+C to stop`);
  if (opts.open) openBrowser(url);
  return new Promise(() => {}); // runs until interrupted
}

function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]]
    : ['xdg-open', [url]];
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
  // No browser opener available: the URL is already printed, so just carry on.
  child.on('error', () => {});
  child.unref();
}

function listen(server: ReturnType<typeof createServer>, port: number): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const attempt = (p: number, triesLeft: number) => {
      server.once('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE' && triesLeft > 0) attempt(p + 1, triesLeft - 1);
        else reject(err);
      });
      server.listen(p, '127.0.0.1', () => resolvePort(p));
    };
    attempt(port, 20);
  });
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1_000_000) req.destroy(new Error('request too large'));
    });
    req.on('end', () => resolveBody(data));
    req.on('error', reject);
  });
}

function photoDataUrls(inventory: string): Record<string, string> {
  const dir = photoDir(inventory);
  const urls: Record<string, string> = {};
  if (!existsSync(dir)) return urls;
  for (const name of readdirSync(dir)) {
    const type = PHOTO_TYPES[name.slice(name.lastIndexOf('.')).toLowerCase()];
    if (type) urls[name] = `data:${type};base64,${readFileSync(join(dir, name)).toString('base64')}`;
  }
  return urls;
}

const PHOTO_TYPES: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

function missingBuild(): number {
  console.error('The viewer is not built yet. Run `npm run build` in the fiddler folder first.');
  return 2;
}
