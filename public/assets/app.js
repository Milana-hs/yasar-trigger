// One UI, two backends. "demo" (public page) is entirely in-memory and cannot reach the server;
// "live" (/trigger) talks to the authenticated API. The server owns the deadline in both
// cases - the browser only renders time remaining from the executeAt it is given.

const MODE = document.body.dataset.mode;
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ACTIVE = ['scheduled', 'executing'];
const CIRC = 2 * Math.PI * 54;

/* ------------------------------------------------------------------ APIs */

function liveApi() {
  async function request(method, path, payload) {
    let res;
    try {
      res = await fetch(path, {
        method,
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-gitguard': '1' },
        body: payload === undefined ? undefined : JSON.stringify(payload),
      });
    } catch {
      return { status: 0, data: { message: 'Network error. Check your connection.' } };
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !path.startsWith('/api/auth/')) showLogin();
    return { status: res.status, data };
  }
  return {
    me: () => request('GET', '/api/auth/me'),
    login: (password) => request('POST', '/api/auth/login', { password }),
    logout: () => request('POST', '/api/auth/logout'),
    list: () => request('GET', '/api/operations'),
    create: () => request('POST', '/api/operations', { operationType: 'github_commit' }),
    get: (id) => request('GET', `/api/operations/${encodeURIComponent(id)}`),
    cancel: (id) => request('POST', `/api/operations/${encodeURIComponent(id)}/cancel`),
  };
}

function demoApi() {
  const ops = [];
  const config = { repository: 'example/demo-project', branch: 'main', mode: 'demo', delaySeconds: 10 };
  const now = () => new Date().toISOString();
  const settle = (op) => {
    if (op.status === 'scheduled' && Date.now() >= Date.parse(op.executeAt)) {
      op.status = 'succeeded';
      op.completedAt = now();
      op.resultSummary = 'Demo only: nothing was sent to GitHub.';
    }
    return op;
  };
  return {
    async list() {
      ops.forEach(settle);
      return { status: 200, data: { serverNow: now(), config, operations: [...ops].reverse() } };
    },
    async create() {
      ops.forEach(settle);
      const active = ops.find((o) => ACTIVE.includes(o.status));
      if (active) return { status: 409, data: { operation: active, serverNow: now() } };
      const t = Date.now();
      const op = {
        id: `demo_${t}`, status: 'scheduled', mode: 'demo',
        createdAt: new Date(t).toISOString(), executeAt: new Date(t + 10_000).toISOString(), resultSummary: null,
      };
      ops.push(op);
      return { status: 201, data: { operation: op, serverNow: now() } };
    },
    async get(id) {
      const op = settle(ops.find((o) => o.id === id));
      return { status: 200, data: { operation: op, serverNow: now() } };
    },
    async cancel(id) {
      const op = settle(ops.find((o) => o.id === id));
      if (op.status === 'scheduled') {
        op.status = 'cancelled';
        op.cancelledAt = now();
        return { status: 200, data: { result: 'cancelled', operation: op } };
      }
      return { status: 409, data: { result: 'already_finished', message: 'The operation has already finished.', operation: op } };
    },
  };
}

const api = MODE === 'live' ? liveApi() : demoApi();

/* ----------------------------------------------------------------- state */

const S = { op: null, offset: 0, config: null, busy: false, error: '', polling: false };

const remainingMs = () => (S.op ? Date.parse(S.op.executeAt) - (Date.now() + S.offset) : 0);
const totalMs = () => (S.config?.delaySeconds ?? 10) * 1000;

function uiState() {
  if (S.busy) return 'scheduling';
  if (!S.op) return 'idle';
  if (S.op.status === 'scheduled') return remainingMs() > 0 ? 'countdown' : 'starting';
  return S.op.status;
}

const COPY = {
  idle: ['Ready', 'Starts a 10-second window. You can cancel any time before it ends.', 'Push to GitHub'],
  scheduling: ['Scheduling', 'Asking the server to schedule the operation...', null],
  countdown: ['Pushing in', 'Cancel now to stop it. Once the timer ends it cannot be undone.', null],
  starting: ['Starting', 'Time is up. Checking whether it can still be cancelled...', null],
  executing: ['Running', 'The operation has started and can no longer be cancelled.', null],
  cancelled: ['Cancelled', 'Cancelled before the deadline. Nothing was sent.', 'Start again'],
  succeeded: ['Done', '', 'Start another'],
  failed: ['Failed', '', 'Start again'],
  unknown: ['Outcome unknown', 'The result could not be confirmed. Check the repository before trying again.', 'Start again'],
};
const GLYPH = { cancelled: '-', succeeded: '✓', failed: '✕', unknown: '?' };

function render() {
  const state = uiState();
  const [label, text, startLabel] = COPY[state];
  $('panel').dataset.state = state;
  $('stateLabel').textContent = label;

  const message = $('message');
  message.classList.toggle('error', Boolean(S.error));
  message.textContent = S.error || (S.op?.resultSummary && !['countdown', 'starting'].includes(state) ? S.op.resultSummary : text);

  const start = $('start');
  start.hidden = startLabel === null;
  if (startLabel) start.textContent = startLabel === 'Push to GitHub' && MODE === 'demo' ? 'Push Code' : startLabel;
  start.disabled = S.busy;

  const cancel = $('cancel');
  cancel.hidden = !['countdown', 'starting'].includes(state);

  const rem = remainingMs();
  let fraction = 1;
  let num = String(totalMs() / 1000);
  if (state === 'countdown') {
    fraction = Math.max(0, Math.min(1, rem / totalMs()));
    num = String(Math.max(1, Math.ceil(rem / 1000)));
  } else if (state === 'starting' || state === 'executing') {
    fraction = 0.28;
    num = '0';
  } else if (GLYPH[state]) {
    num = GLYPH[state];
  }
  const bar = $('bar');
  bar.setAttribute('stroke-dasharray', String(CIRC));
  bar.setAttribute('stroke-dashoffset', String(CIRC * (1 - fraction)));
  $('num').textContent = num;
}

let frame = null;
function animate() {
  cancelAnimationFrame(frame);
  render();
  if (uiState() === 'countdown') frame = requestAnimationFrame(animate);
}

function renderHistory(list) {
  const ul = $('history');
  ul.replaceChildren();
  $('historyEmpty').hidden = list.length > 0;
  for (const op of list) {
    const li = document.createElement('li');
    const when = document.createElement('span');
    when.className = 'when';
    const tag = op.mode && op.mode !== 'live' ? ` · ${op.mode}` : '';
    when.textContent = new Date(op.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) + tag;
    const badge = document.createElement('span');
    badge.className = `badge ${op.status}`;
    badge.textContent = op.status;
    li.append(when, badge);
    if (op.resultSummary) {
      const what = document.createElement('span');
      what.className = 'what';
      what.textContent = op.resultSummary;
      li.append(what);
    }
    ul.append(li);
  }
}

/* --------------------------------------------------------------- behavior */

function adopt(op, serverNow) {
  S.op = op;
  if (serverNow) S.offset = Date.parse(serverNow) - Date.now();
}

async function refreshHistory() {
  const r = await api.list();
  if (r.status !== 200) return r;
  S.config = r.data.config;
  S.offset = Date.parse(r.data.serverNow) - Date.now();
  renderHistory(r.data.operations);
  return r;
}

// Follows the active operation until it reaches a terminal state. Safe to call repeatedly.
async function follow() {
  if (S.polling) return;
  S.polling = true;
  try {
    while (S.op && ACTIVE.includes(S.op.status)) {
      const rem = remainingMs();
      await sleep(S.op.status === 'scheduled' ? Math.min(1000, Math.max(150, rem + 50)) : 600);
      if (!S.op) break;
      const r = await api.get(S.op.id);
      if (r.status === 200) adopt(r.data.operation, r.data.serverNow);
      else if (r.status === 401) return;
      animate();
    }
  } finally {
    S.polling = false;
  }
  await refreshHistory();
  animate();
}

async function onStart() {
  S.error = '';
  S.busy = true;
  S.op = null;
  render();
  const r = await api.create();
  S.busy = false;
  if (r.status === 201 || r.status === 409) {
    adopt(r.data.operation, r.data.serverNow);
    if (r.status === 409) S.error = 'An operation was already pending. Following it instead.';
  } else {
    S.error = r.data.message || 'Could not schedule the operation.';
  }
  animate();
  follow();
}

async function onCancel() {
  if (!S.op) return;
  $('cancel').disabled = true;
  const r = await api.cancel(S.op.id);
  $('cancel').disabled = false;
  if (r.data.operation) adopt(r.data.operation);
  // Say exactly what the server reported; never claim a cancellation it did not confirm.
  S.error = r.status === 409 ? r.data.message || 'Too late to cancel.' : r.status === 200 ? '' : r.data.message || 'Cancel failed. Check the status.';
  animate();
  await refreshHistory();
  follow();
}

async function loadApp() {
  $('login')?.setAttribute('hidden', '');
  $('app').hidden = false;
  if ($('logout')) $('logout').hidden = false;
  const r = await refreshHistory();
  if (r.status !== 200) return;
  const cfg = S.config;
  $('repoName').textContent = cfg.repository;
  $('repoBranch').textContent = cfg.branch;
  const pill = $('modePill');
  if (MODE === 'live') {
    pill.hidden = false;
    pill.className = cfg.mode === 'live' ? 'pill live' : 'pill warn';
    pill.textContent = cfg.mode === 'live' ? 'Live' : cfg.mode === 'dry-run' ? 'Dry run' : 'Mock';
  }
  const active = r.data.operations.find((o) => ACTIVE.includes(o.status));
  if (active) {
    adopt(active, r.data.serverNow);
    follow();
  }
  animate();
}

function showLogin() {
  S.op = null;
  $('app').hidden = true;
  $('logout').hidden = true;
  $('login').hidden = false;
  $('password')?.focus();
}

/* ------------------------------------------------------------------ wiring */

$('start').addEventListener('click', onStart);
$('cancel').addEventListener('click', onCancel);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) animate(); // timers are throttled in background tabs; redraw from the deadline
});

if (MODE === 'live') {
  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const error = $('loginError');
    const btn = $('loginBtn');
    error.textContent = '';
    btn.disabled = true;
    const r = await api.login($('password').value);
    btn.disabled = false;
    $('password').value = '';
    if (r.status === 200) return loadApp();
    error.textContent =
      r.status === 401 ? 'Incorrect password.'
      : r.status === 429 ? 'Too many attempts. Try again later.'
      : r.status === 503 ? 'The server is not configured yet.'
      : r.data.message || 'Something went wrong.';
  });
  $('logout').addEventListener('click', async () => {
    await api.logout();
    showLogin();
  });
  const me = await api.me();
  if (me.data.authenticated) await loadApp();
  else showLogin();
} else {
  await loadApp();
}
