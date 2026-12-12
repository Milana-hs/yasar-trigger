// Minimal D1 look-alike over node:sqlite, using the real migration.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export function createDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../../migrations/0001_create_tables.sql', import.meta.url), 'utf8'));

  const prepare = (sql) => {
    const stmt = db.prepare(sql);
    let params = [];
    const api = {
      bind(...p) {
        params = p;
        return api;
      },
      runSync() {
        const r = stmt.run(...params);
        return { success: true, meta: { changes: Number(r.changes) } };
      },
      async run() {
        return api.runSync();
      },
      async first() {
        return stmt.get(...params) ?? null;
      },
      async all() {
        return { results: stmt.all(...params) };
      },
    };
    return api;
  };

  return {
    prepare,
    // Synchronous on purpose: D1 serialises batches, so two batches never interleave.
    async batch(statements) {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of statements) out.push(s.runSync());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}
