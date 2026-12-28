import type { FolderGate } from './source.ts';

/** Shown until the Fiddler folder is open: the app reads and saves everything there. */
export function Welcome({ gate }: { gate: FolderGate }) {
  if (gate.restoring) return <div class="welcome">{gate.repo ? <p class="muted">Loading from GitHub…</p> : null}</div>;
  if (gate.repo) {
    return (
      <div class="welcome">
        <div class="welcome-card">
          <h1>Fiddler</h1>
          <p class="muted">Could not open <span class="mono">{gate.repo}</span> on GitHub.</p>
          {gate.error ? <p class="welcome-error">{gate.error}</p> : null}
          <div class="welcome-actions"><button class="btn primary" onClick={gate.reopen} disabled={gate.busy}>Try again</button></div>
        </div>
      </div>
    );
  }
  return (
    <div class="welcome">
      <div class="welcome-card">
        <h1>Fiddler</h1>
        <p class="muted">
          Fiddler works straight on its folder: the parts library, <span class="mono">inventory/</span> and
          every project under <span class="mono">projects/</span>. Edits save to those files, and changes
          made in Claude Code show up here within a couple of seconds.
        </p>
        {gate.canWrite ? (
          <div class="welcome-actions">
            {gate.saved ? (
              <>
                <button class="btn primary" onClick={gate.reopen} disabled={gate.busy}>Reopen {gate.saved}</button>
                <button class="btn" onClick={gate.open} disabled={gate.busy}>Choose another folder</button>
              </>
            ) : (
              <button class="btn primary" onClick={gate.open} disabled={gate.busy}>Open the Fiddler folder</button>
            )}
          </div>
        ) : (
          <div class="welcome-actions">
            <p class="warn-text">This browser cannot save to a folder. Open Fiddler in Chrome or Edge to edit; here it can only look.</p>
            <label class="btn file-pick">
              Open the folder read-only
              <input type="file" {...{ webkitdirectory: '' }} multiple onChange={(e) => {
                const files = (e.target as HTMLInputElement).files;
                if (files?.length) gate.readOnly(files);
              }} />
            </label>
          </div>
        )}
        {gate.error ? <p class="welcome-error">{gate.error}</p> : null}
        <p class="faint welcome-hint">
          Pick the folder that holds <span class="mono">App</span>, <span class="mono">parts</span>,{' '}
          <span class="mono">projects</span> and <span class="mono">inventory</span>.{' '}
          {gate.desktop
            ? 'Fiddler opens it again by itself next time.'
            : 'The browser asks once for permission to edit it, and again after a restart.'}
        </p>
      </div>
    </div>
  );
}
