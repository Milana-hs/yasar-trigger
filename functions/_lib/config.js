// Everything the browser must not be able to choose lives here or in server env.

export const OPERATION_TYPES = ['github_commit'];
export const DELAY_MS = 10_000;
export const STALE_EXECUTING_MS = 90_000;
export const SESSION_TTL_MS = 30 * 60 * 1000;
export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;

const MODES = ['mock', 'dry-run', 'live'];

// Weakest first. An operation never runs "more live" than it was created as,
// nor more live than the server is currently configured.
export function weakerMode(a, b) {
  return MODES.indexOf(a) <= MODES.indexOf(b) ? a : b;
}

// Anything unset or unrecognised falls back to dry-run, never live.
export function modeFrom(env) {
  return MODES.includes(env.EXECUTION_MODE) ? env.EXECUTION_MODE : 'dry-run';
}

export function targetFrom(env) {
  const repo = env.TARGET_REPO || 'DivinaMiracline/study-planner-app';
  const branch = env.TARGET_BRANCH || 'main';
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[\w./-]+$/.test(branch) || branch.includes('..')) {
    throw new Error('Invalid target configuration');
  }
  const [owner, name] = repo.split('/');
  return { owner, name, repo, branch };
}
