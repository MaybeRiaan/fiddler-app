import { useState } from 'preact/hooks';
import type { GitHubInfo } from './source.ts';

/** Signing in to save: a GitHub token, pasted once per device. */
export function GitHubAccess({ github, onClose }: { github: GitHubInfo; onClose: () => void }) {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [owner, name] = github.repo.split('/');

  const signIn = async (e: Event) => {
    e.preventDefault();
    if (!token.trim() || busy) return;
    setBusy(true);
    const problem = await github.signIn(token.trim());
    setBusy(false);
    if (problem) setError(problem); else onClose();
  };
  const signOut = async () => {
    setBusy(true);
    await github.signOut();
    onClose();
  };

  return (
    <div class="sheet" role="dialog" aria-modal="true" aria-label="GitHub access" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form class="welcome-card" onSubmit={signIn}>
        <h1>{github.signedIn ? 'GitHub access' : 'Sign in to edit'}</h1>
        {github.signedIn ? (
          <p class="muted">Changes are committed to <a href={`https://github.com/${github.repo}/commits`} target="_blank" rel="noreferrer">{github.repo}</a>, which is public. Paste a new token to replace the one on this device.</p>
        ) : (
          <>
            <p class="muted">Anyone can look around. To save changes, this device needs a GitHub token for <span class="mono">{github.repo}</span>.</p>
            <ol class="muted">
              <li>Open <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">GitHub's new token page</a>, signed in as {owner}.</li>
              <li>Repository access: only <span class="mono">{name}</span>.</li>
              <li>Permissions: Contents, read and write. Nothing else.</li>
              <li>Generate it, copy it, and paste it here.</li>
            </ol>
          </>
        )}
        <input class="token-input" type="password" autoComplete="off" autoCapitalize="off" spellcheck={false} placeholder="github_pat_…" aria-label="GitHub token" value={token} onInput={(e) => { setToken((e.target as HTMLInputElement).value); setError(null); }} />
        {error ? <p class="welcome-error" role="alert">{error}</p> : null}
        <div class="welcome-actions">
          <button class="btn primary" type="submit" disabled={!token.trim() || busy}>{busy ? 'Checking…' : github.signedIn ? 'Replace token' : 'Sign in'}</button>
          {github.signedIn ? <button class="btn danger" type="button" onClick={signOut} disabled={busy}>Sign out on this device</button> : null}
          <button class="btn" type="button" onClick={onClose}>Close</button>
        </div>
        <p class="faint welcome-hint">The token stays in this browser and is only sent to GitHub.</p>
      </form>
    </div>
  );
}
