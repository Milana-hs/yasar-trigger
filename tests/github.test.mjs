import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeBase64 } from '../functions/_lib/auth.js';
import { gitBlobSha, runCommit } from '../functions/_lib/github.js';

const TOKEN = 'ghp_SUPERSECRETTOKEN';
const target = { owner: 'o', name: 'r', repo: 'o/r', branch: 'main' };
const enc = (s) => new TextEncoder().encode(s);
const payload = {
  message: 'Update page',
  files: [
    { path: 'index.html', base64: encodeBase64(enc('<h1>new</h1>\r\n')) },
    { path: 'style.css', base64: encodeBase64(enc('body{}\r\n')) },
  ],
};

// Known git blob hash: `printf 'hello\n' | git hash-object --stdin`
test('gitBlobSha matches git', async () => {
  assert.equal(await gitBlobSha(enc('hello\n')), 'ce013625030ba8dba906f756967f9e9ca394464a');
});

// Tiny in-memory GitHub: records every request and answers the endpoints runCommit uses.
function fakeGitHub({ push = true, remoteFiles = {}, failOn, throwOn } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname.replace('/repos/o/r', '') || '/';
    const method = init.method;
    calls.push({ method, path, body: init.body ? JSON.parse(init.body) : undefined, auth: init.headers.authorization });
    if (throwOn === `${method} ${path}`) throw Object.assign(new Error('x'), { name: 'TimeoutError' });
    if (failOn === `${method} ${path}`) return Response.json({ message: 'Update is not a fast forward' }, { status: 422 });
    const route = `${method} ${path}`;
    if (route === 'GET /') return Response.json({ permissions: { push } });
    if (route === 'GET /git/ref/heads/main') return Response.json({ object: { sha: 'HEAD1' } });
    if (route === 'GET /git/commits/HEAD1') return Response.json({ tree: { sha: 'TREE1' } });
    if (route === 'GET /git/trees/TREE1') {
      return Response.json({ truncated: false, tree: Object.entries(remoteFiles).map(([p, sha]) => ({ path: p, sha, type: 'blob' })) });
    }
    if (route === 'POST /git/blobs') return Response.json({ sha: `BLOB${calls.length}` });
    if (route === 'POST /git/trees') return Response.json({ sha: 'TREE2' });
    if (route === 'POST /git/commits') return Response.json({ sha: 'abcdef1234567' });
    if (route === 'PATCH /git/refs/heads/main') return Response.json({});
    return Response.json({ message: 'Not Found' }, { status: 404 });
  };
  return { fetchImpl, calls };
}

const run = (mode, gh) => runCommit({ env: { GITHUB_TOKEN: TOKEN }, target, mode, payload, fetchImpl: gh.fetchImpl });

test('dry-run reports what would be committed and performs no writes', async () => {
  const gh = fakeGitHub();
  const r = await run('dry-run', gh);
  assert.equal(r.status, 'succeeded');
  assert.match(r.summary, /would commit 2 file\(s\) \(index\.html, style\.css\)/);
  assert.deepEqual(gh.calls.filter((c) => c.method !== 'GET'), []);
});

test('files already identical on the remote are skipped', async () => {
  const remoteFiles = { 'style.css': await gitBlobSha(enc('body{}\r\n')) };
  const gh = fakeGitHub({ remoteFiles });
  const r = await run('dry-run', gh);
  assert.match(r.summary, /would commit 1 file\(s\) \(index\.html\)/);
});

test('nothing to commit when the remote already matches', async () => {
  const remoteFiles = {
    'index.html': await gitBlobSha(enc('<h1>new</h1>\r\n')),
    'style.css': await gitBlobSha(enc('body{}\r\n')),
  };
  const gh = fakeGitHub({ remoteFiles });
  const r = await run('live', gh);
  assert.equal(r.status, 'succeeded');
  assert.match(r.summary, /Nothing to commit/);
  assert.deepEqual(gh.calls.filter((c) => c.method !== 'GET'), []);
});

test('live: blobs -> tree -> commit -> non-forced ref update, in order', async () => {
  const gh = fakeGitHub();
  const r = await run('live', gh);
  assert.equal(r.status, 'succeeded');
  assert.equal(r.externalId, 'abcdef1234567');
  const writes = gh.calls.filter((c) => c.method !== 'GET');
  assert.deepEqual(writes.map((c) => `${c.method} ${c.path}`), [
    'POST /git/blobs', 'POST /git/blobs', 'POST /git/trees', 'POST /git/commits', 'PATCH /git/refs/heads/main',
  ]);
  const byRoute = (m, p) => writes.find((c) => c.method === m && c.path === p).body;
  assert.equal(byRoute('POST', '/git/trees').base_tree, 'TREE1');
  assert.deepEqual(byRoute('POST', '/git/commits').parents, ['HEAD1']);
  assert.equal(byRoute('PATCH', '/git/refs/heads/main').force, false);
});

test('no push permission fails before anything is written', async () => {
  const gh = fakeGitHub({ push: false });
  const r = await run('live', gh);
  assert.equal(r.status, 'failed');
  assert.match(r.summary, /no push access/);
  assert.equal(gh.calls.length, 1);
});

test('missing token fails without any network call', async () => {
  const gh = fakeGitHub();
  const r = await runCommit({ env: {}, target, mode: 'live', payload, fetchImpl: gh.fetchImpl });
  assert.equal(r.status, 'failed');
  assert.equal(gh.calls.length, 0);
});

test('mock mode never touches the network', async () => {
  const gh = fakeGitHub();
  const r = await run('mock', gh);
  assert.equal(r.status, 'succeeded');
  assert.equal(gh.calls.length, 0);
});

test('a rejected ref update (not fast-forward) is a plain failure', async () => {
  const r = await run('live', fakeGitHub({ failOn: 'PATCH /git/refs/heads/main' }));
  assert.equal(r.status, 'failed');
  assert.match(r.summary, /422/);
});

test('a timeout after writes began is "unknown", not "failed"', async () => {
  const r = await run('live', fakeGitHub({ throwOn: 'PATCH /git/refs/heads/main' }));
  assert.equal(r.status, 'unknown');
});

test('a timeout before any write is a plain failure', async () => {
  const r = await run('live', fakeGitHub({ throwOn: 'GET /git/ref/heads/main' }));
  assert.equal(r.status, 'failed');
});

test('the token is sent to GitHub but never appears in a result', async () => {
  for (const opts of [{}, { push: false }, { failOn: 'PATCH /git/refs/heads/main' }, { throwOn: 'GET /' }]) {
    const gh = fakeGitHub(opts);
    const r = await run('live', gh);
    assert.ok(!JSON.stringify(r).includes(TOKEN));
    assert.equal(gh.calls[0].auth, `Bearer ${TOKEN}`);
  }
});
