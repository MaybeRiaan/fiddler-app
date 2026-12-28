import { readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { loadLibrary, ROOT } from './library.ts';
import { checkSpec, formatIssue } from './check.ts';
import { catalogueMarkdown } from './catalogue.ts';
import { serveView, exportView } from './view.ts';
import { buildBom, bomCsv } from './bom.ts';
import { loadInventory } from './model.ts';
import { parse } from 'yaml';

const CATALOGUE_PATH = join(ROOT, '.claude', 'skills', 'proto-spec', 'catalogue.md');

const USAGE = `proto — ESP32 build spec tools

Usage:
  proto check [build.yaml] [--json]   validate a spec (default ./build.yaml)
  proto view [build.yaml]             open the viewer; reloads when the file changes
      --port N                        port to start from (default 5199)
      --no-open                       don't open a browser
      --export out.html               write a standalone snapshot instead of serving
      --photos                        with --export: put the inventory photos inside it
      --inventory FILE                use another inventory file (default inventory/inventory.yaml)
  proto bom [build.yaml]              what the build needs: from inventory.yaml first, then to buy
      --csv                           CSV instead of a table
      --json                          JSON instead of a table
      --inventory FILE                use another inventory file
  proto parts                         list part ids
  proto catalogue [--write]           print the parts catalogue, or write it into the skill
`;

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  // --port and --export take a value; other flags are switches.
  const valued = new Set(['--port', '--export', '--inventory']);
  const options: Record<string, string> = {};
  const flags = new Set<string>();
  const args: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (valued.has(a)) options[a] = rest[++i] ?? '';
    else if (a.startsWith('--')) flags.add(a);
    else args.push(a);
  }

  switch (command) {
    case 'check':
      return check(args[0] ?? 'build.yaml', flags.has('--json'));
    case 'view':
      if (options['--export']) return exportView(args[0] ?? 'build.yaml', options['--export'], options['--inventory'], flags.has('--photos'));
      return serveView(args[0] ?? 'build.yaml', { port: Number(options['--port'] ?? 5199), open: !flags.has('--no-open'), inventory: options['--inventory'] });
    case 'bom':
      return bom(args[0] ?? 'build.yaml', flags.has('--csv') ? 'csv' : flags.has('--json') ? 'json' : 'table', options['--inventory']);
    case 'parts':
      for (const p of loadLibrary().values()) console.log(`${p.id.padEnd(24)} ${p.name}`);
      return 0;
    case 'catalogue': {
      const md = catalogueMarkdown(loadLibrary());
      if (flags.has('--write')) {
        writeFileSync(CATALOGUE_PATH, md);
        console.log(`wrote ${relative(process.cwd(), CATALOGUE_PATH)}`);
      } else {
        process.stdout.write(md);
      }
      return 0;
    }
    case undefined:
    case 'help':
    case '--help':
      process.stdout.write(USAGE);
      return 0;
    default:
      process.stderr.write(`unknown command "${command}"\n\n${USAGE}`);
      return 2;
  }
}

function check(file: string, json: boolean): number {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    console.error(`cannot read ${file}`);
    return 2;
  }
  const issues = checkSpec(text, loadLibrary());
  const errors = issues.filter((i) => i.level === 'error').length;
  const warnings = issues.length - errors;

  if (json) {
    console.log(JSON.stringify({ file, errors, warnings, issues }, null, 2));
  } else {
    for (const issue of issues) console.log(formatIssue(issue, file));
    console.log(errors || warnings ? `\n${errors} error(s), ${warnings} warning(s)` : `${file}: ok`);
  }
  return errors ? 1 : 0;
}

function bom(file: string, format: 'table' | 'csv' | 'json', inventoryPath?: string): number {
  let spec: any;
  try {
    spec = parse(readFileSync(file, 'utf8'));
  } catch (e: any) {
    console.error(`cannot read ${file}: ${String(e?.message ?? e).split('\n')[0]}`);
    return 2;
  }
  const lib = loadLibrary();
  const { inventory, error } = loadInventory(inventoryPath);
  if (error) console.error(`warning: ${error}`);
  const result = buildBom(spec, Object.fromEntries(lib), inventory);
  if (format === 'csv') { process.stdout.write(bomCsv(result.lines)); return 0; }
  if (format === 'json') { console.log(JSON.stringify(result, null, 2)); return 0; }

  const mark: Record<string, string> = { owned: 'have', substitute: 'swap', partial: 'some', buy: 'BUY ' };
  for (const l of result.lines) {
    const what = `${l.name}${l.detail ? ` (${l.detail})` : ''}`;
    console.log(`${mark[l.status]}  ${String(l.qty).padStart(2)}× ${what}${l.refs.length ? `  ${l.refs.join(' ')}` : ''}`);
    for (const t of l.takes) {
      console.log(`        ${t.count}× from ${t.label}${t.bin ? ` [${t.bin}]` : ''}${t.substitute ? ` — ${t.substitute}` : ''}${t.note ? ` (note: ${t.note})` : ''}`);
    }
    if (l.short && l.takes.length) console.log(`        buy ${l.short} more`);
  }
  const toBuy = result.lines.filter((l) => l.short > 0);
  console.log(`\n${result.lines.length} lines: ${result.lines.length - toBuy.length} covered from inventory, ${toBuy.length} to buy`);
  if (!result.stockEntries && result.placeholders) {
    console.log('inventory.yaml has only placeholder entries, so nothing counts as owned yet');
  }
  return 0;
}
