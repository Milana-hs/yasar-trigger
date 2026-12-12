import { decodeBase64, encodeBase64 } from './auth.js';

const API = 'https://api.github.com';

class GitHubError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Same hash git uses for a blob, so we can compare against the remote tree without uploading.
export async function gitBlobSha(bytes) {
  const header = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(header.length + bytes.length);
  all.set(header);
  all.set(bytes, header.length);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', all));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Commit the payload files to target.repo@target.branch.
 *   mock    - no network at all
 *   dry-run - reads only: checks access and works out exactly what would be committed
 *   live    - blobs -> tree -> commit -> fast-forward ref update (never forced)
 * Never throws; always returns { status, summary, externalId? } with no secrets in the text.
 */
export async function runCommit({ env, target, mode, payload, fetchImpl = fetch }) {
  if (mode === 'mock') return { status: 'succeeded', summary: 'Mock mode: no request was sent to GitHub.' };

  const token = env.GITHUB_TOKEN;
  if (!token) return { status: 'failed', summary: 'GITHUB_TOKEN is not configured on the server.' };

  let wrote = false;
  const call = async (method, path, body) => {
    const res = await fetchImpl(`${API}/repos/${target.repo}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'gitguard',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new GitHubError(res.status, String(data.message ?? res.statusText));
    return data;
  };

  try {
    const repo = await call('GET', '');
    if (!repo.permissions?.push) {
      return { status: 'failed', summary: `The token's account has no push access to ${target.repo}.` };
    }

    const ref = await call('GET', `/git/ref/heads/${target.branch}`);
    const headSha = ref.object.sha;
    const headCommit = await call('GET', `/git/commits/${headSha}`);
    const baseTree = headCommit.tree.sha;
    const remote = await call('GET', `/git/trees/${baseTree}?recursive=1`);
    if (remote.truncated) return { status: 'failed', summary: 'Remote tree is too large to compare safely.' };

    const remoteShas = new Map(remote.tree.filter((t) => t.type === 'blob').map((t) => [t.path, t.sha]));
    const changed = [];
    for (const file of payload.files) {
      const bytes = decodeBase64(file.base64);
      const sha = await gitBlobSha(bytes);
      if (remoteShas.get(file.path) !== sha) changed.push({ path: file.path, bytes });
    }

    const where = `${target.repo}@${target.branch}`;
    if (!changed.length) return { status: 'succeeded', summary: `Nothing to commit: ${where} already matches.` };

    const names = changed.map((c) => c.path).join(', ');
    if (mode !== 'live') {
      return {
        status: 'succeeded',
        summary: `Dry run OK: would commit ${changed.length} file(s) (${names}) to ${where}. Nothing was written.`,
      };
    }

    wrote = true;
    const entries = [];
    for (const c of changed) {
      const blob = await call('POST', '/git/blobs', { content: encodeBase64(c.bytes), encoding: 'base64' });
      entries.push({ path: c.path, mode: '100644', type: 'blob', sha: blob.sha });
    }
    const tree = await call('POST', '/git/trees', { base_tree: baseTree, tree: entries });
    const commit = await call('POST', '/git/commits', { message: payload.message, tree: tree.sha, parents: [headSha] });
    await call('PATCH', `/git/refs/heads/${target.branch}`, { sha: commit.sha, force: false });
    return {
      status: 'succeeded',
      summary: `Committed ${changed.length} file(s) (${names}) to ${where} as ${commit.sha.slice(0, 7)}.`,
      externalId: commit.sha,
    };
  } catch (e) {
    const timedOut = e?.name === 'TimeoutError' || e?.name === 'AbortError';
    const detail =
      e instanceof GitHubError
        ? `GitHub responded ${e.status}: ${e.message}`
        : timedOut
          ? 'The request to GitHub timed out'
          : 'Unexpected error while contacting GitHub';
    const summary = detail.replaceAll(token, '***').slice(0, 300);
    if (wrote && !(e instanceof GitHubError)) {
      return {
        status: 'unknown',
        summary: `${summary}. The commit may or may not have landed; running again is safe because unchanged files are skipped.`,
      };
    }
    return { status: 'failed', summary };
  }
}
