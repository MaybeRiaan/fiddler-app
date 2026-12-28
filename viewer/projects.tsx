import { useState } from 'preact/hooks';
import { projectNameProblem, slugify } from '../src/new-project.ts';
import type { FolderInfo } from './source.ts';

function ago(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const days = Math.round(s / 86400);
  return days < 30 ? `${days} d ago` : new Date(ms).toLocaleDateString();
}

/** Every project in projects/, and a form that starts a new one. */
export function Projects({ folder, onOpen }: { folder: FolderInfo; onOpen: (name: string) => void }) {
  const [creating, setCreating] = useState(folder.projects.length === 0);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [board, setBoard] = useState(folder.boards[0]?.id ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const name = slugify(title);
  const problem = title ? projectNameProblem(name, folder.projects.map((p) => p.name)) : null;
  const boardName = (id?: string) => folder.boards.find((b) => b.id === id)?.name ?? id ?? 'no board';

  const create = async (e: Event) => {
    e.preventDefault();
    if (!name || problem || busy) return;
    setBusy(true);
    const err = await folder.create(name, description, board);
    setBusy(false);
    if (err) setError(err);
    else onOpen(name);
  };

  return (
    <div class="projects">
      <div class="projects-head">
        <p class="muted">
          Each project is a folder in <span class="mono">projects/</span>: its <span class="mono">build.yaml</span>, and
          its firmware alongside. Claude Code sees the same files.
        </p>
        {!creating && folder.writable ? <button class="btn primary" onClick={() => setCreating(true)}>New project</button> : null}
      </div>

      {creating ? (
        <form class="new-project" onSubmit={create}>
          <h2>New project</h2>
          <label>
            <span>Name</span>
            <input autoFocus value={title} placeholder="Plant sensor" onInput={(e) => { setTitle((e.target as HTMLInputElement).value); setError(null); }} />
            <span class={`hint mono${problem ? ' bad' : ''}`}>{problem ?? (name ? `projects/${name}/build.yaml` : 'lowercase, hyphens: the folder name')}</span>
          </label>
          <label>
            <span>What it does</span>
            <input value={description} placeholder="Logs soil moisture and waters when dry" onInput={(e) => setDescription((e.target as HTMLInputElement).value)} />
          </label>
          <label>
            <span>Board</span>
            <select value={board} onChange={(e) => setBoard((e.target as HTMLSelectElement).value)}>
              {folder.boards.map((b) => <option key={b.id} value={b.id}>{b.name}{b.stock ? ` · ${b.stock} in stock` : ' · not in stock'}</option>)}
            </select>
          </label>
          {error ? <p class="welcome-error">{error}</p> : null}
          <div class="actions">
            <button class="btn primary" type="submit" disabled={!name || !!problem || busy}>Create and open</button>
            {folder.projects.length ? <button class="btn" type="button" onClick={() => { setCreating(false); setError(null); }}>Cancel</button> : null}
          </div>
          <p class="faint small">It starts as the board on a breadboard. Add parts in the designer, or ask Claude to design the circuit.</p>
        </form>
      ) : null}

      <div class="cards project-cards">
        {folder.projects.map((p) => (
          <button key={p.name} class={`card project-card${folder.project === p.name ? ' current' : ''}`} onClick={() => onOpen(p.name)}>
            <h3>{p.name}{folder.project === p.name ? <span class="open-tag">open</span> : null}</h3>
            {p.description ? <p class="card-detail">{p.description}</p> : <p class="card-detail muted">No description</p>}
            <p class="card-note">{boardName(p.board)}</p>
            <p class="card-id mono muted">
              {p.parts} part{p.parts === 1 ? '' : 's'} · {p.nets} net{p.nets === 1 ? '' : 's'}
              {p.files ? ` · ${p.files} other file${p.files === 1 ? '' : 's'}` : ''}{p.modified > 1 ? ` · ${ago(p.modified)}` : ''}
            </p>
          </button>
        ))}
      </div>
      {!folder.projects.length && !creating ? <div class="empty">No projects yet.</div> : null}
    </div>
  );
}
