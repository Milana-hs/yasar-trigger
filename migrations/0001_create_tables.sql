CREATE TABLE operations (
  id                    TEXT PRIMARY KEY,
  operation_type        TEXT NOT NULL,
  repository            TEXT NOT NULL,
  target                TEXT NOT NULL,
  mode                  TEXT NOT NULL CHECK (mode IN ('mock', 'dry-run', 'live')),
  status                TEXT NOT NULL CHECK (status IN ('scheduled', 'cancelled', 'executing', 'succeeded', 'failed', 'unknown')),
  created_at            INTEGER NOT NULL,
  execute_at            INTEGER NOT NULL,
  cancelled_at          INTEGER,
  started_at            INTEGER,
  completed_at          INTEGER,
  result_summary        TEXT,
  external_operation_id TEXT
);

-- At most one scheduled/executing operation per target: duplicate clicks cannot double-fire.
CREATE UNIQUE INDEX operations_one_active ON operations (target) WHERE status IN ('scheduled', 'executing');
CREATE INDEX operations_created ON operations (created_at DESC);

CREATE TABLE events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id TEXT NOT NULL,
  at           INTEGER NOT NULL,
  event        TEXT NOT NULL,
  detail       TEXT
);
CREATE INDEX events_operation ON events (operation_id, id);

CREATE TABLE login_attempts (
  ip TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX login_attempts_ip ON login_attempts (ip, at);
