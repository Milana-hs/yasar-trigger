# GitGuard

A 10-second cancellation window in front of a GitHub commit. The server owns the deadline; the browser only displays it.

- `/` is a public **demo**. Its button runs a fake countdown in the browser and never calls the API.
- `/trigger` asks for a password. Only after sign-in can the button schedule the real operation.

When the window closes, the backend commits `index.html` and `style.css` from `study-planner-app` to `DivinaMiracline/study-planner-app@main` through the GitHub API (blobs, tree, commit, then a fast-forward-only ref update).

## Modes

`EXECUTION_MODE` is set per environment and anything unrecognised means `dry-run`.

| mode | what happens at the deadline |
|---|---|
| `mock` | nothing, no network |
| `dry-run` (default) | reads GitHub, checks push access, reports which files would be committed; **writes nothing** |
| `live` | creates the commit |

An operation never runs more live than it was created as, nor more live than the server is configured now.

## Local setup

```
npm install
npm run sync-payload        # copies index.html/style.css from ../study-planner-app (override with SOURCE_DIR)
GG_PASSWORD='...' npm run hash-password   # prints PASSWORD_HASH
cp .dev.vars.example .dev.vars            # fill PASSWORD_HASH and SESSION_SECRET
npm run dev                 # http://localhost:8788  (migrations are applied first)
npm test
```

Re-run `sync-payload` whenever the local files change. `deploy` and `dev` do it for you.

Check that the real commit would work, without writing anything:

```
GITHUB_TOKEN=<token> npm run verify-setup
```

## Going live

1. The account behind `GITHUB_TOKEN` needs **write access** to the target repo. The repo owner can add that account as a collaborator, or point `TARGET_REPO` at a fork.
2. Create a fine-grained token limited to that one repo with *Contents: Read and write*.
3. `wrangler d1 create gitguard`, put the id in `wrangler.toml`, then `npm run db:remote`.
4. Set secrets: `wrangler pages secret put PASSWORD_HASH`, `SESSION_SECRET`, `GITHUB_TOKEN`.
5. Deploy with `npm run deploy` (direct upload). The payload module is gitignored, so Git-integrated builds would not include it.
6. Run once in `dry-run`, confirm the summary lists the two files, then set `EXECUTION_MODE = "live"`.

## How it behaves

- **Atomic transitions.** Cancel and claim are each one conditional `UPDATE ... WHERE status = 'scheduled'`. Exactly one can win. A cancel is reported as successful only if that update changed the row.
- **One at a time.** A partial unique index allows a single scheduled or executing operation per target, so double clicks cannot double fire.
- **Survives refresh and other tabs.** State lives in D1; clients compute remaining time from the server's `executeAt` and clock offset.
- **Execution.** A `waitUntil` timer fires at the deadline, and every status or list read also picks up anything due. Both use the same atomic claim, so it runs at most once and never before the deadline. If the instance dies before the timer fires and nobody opens the page, it runs on the next read, late rather than early.
- **Idempotent writes.** Files already identical on the remote are skipped, so retrying after an `unknown` outcome (timeout after writes began) is safe.
- **Auth.** The password is stored only as a salted PBKDF2-SHA256 hash. Login is rate limited (5 failures per 15 minutes per IP), sessions are HMAC-signed HttpOnly SameSite=Strict cookies lasting 30 minutes, and writes need a custom header plus a same-origin check.
- **Client input.** The browser can only pick an operation type from an allowlist. Repo, branch, files and delay are server-side.

## Notes

- Keep this repo private, or leave `functions/_lib/payload.generated.js` ignored, since it holds the content that will be committed.
- Cloudflare Workers limit PBKDF2 to 100,000 iterations, which is what the hash uses. A short password is the weakest part, so prefer a longer one if this is ever exposed.
- Not built yet: a retry endpoint, multiple users, workflow-trigger or redeploy operations.
