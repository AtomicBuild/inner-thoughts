// One entry per schema version. Never edit a shipped migration; add a new one.
export const MIGRATIONS: string[] = [
  // v1 — PRD 5B data model + ingestion bookkeeping
  `
  CREATE TABLE sessions (
    id            TEXT PRIMARY KEY,
    developer     TEXT NOT NULL,
    repository    TEXT,
    agent         TEXT NOT NULL,
    agent_version TEXT,
    model         TEXT,
    title         TEXT,
    git_branch    TEXT,
    started_at    TEXT NOT NULL,
    ended_at      TEXT NOT NULL,
    outcome       TEXT,
    status        TEXT NOT NULL DEFAULT 'captured',
    source_path   TEXT NOT NULL,
    ingested_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_sessions_started ON sessions(started_at DESC);
  CREATE INDEX idx_sessions_repository ON sessions(repository);

  CREATE TABLE events (
    id                  TEXT NOT NULL,
    session_id          TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    type                TEXT NOT NULL,
    role                TEXT NOT NULL,
    timestamp           TEXT NOT NULL,
    content             TEXT NOT NULL,
    parent_id           TEXT,
    tool_name           TEXT,
    tool_input          TEXT,
    tool_use_id         TEXT,
    is_error            INTEGER NOT NULL DEFAULT 0,
    is_meta             INTEGER NOT NULL DEFAULT 0,
    is_sidechain        INTEGER NOT NULL DEFAULT 0,
    agent_id            TEXT,
    model               TEXT,
    tokens_in           INTEGER,
    tokens_out          INTEGER,
    tokens_cache_read   INTEGER,
    tokens_cache_create INTEGER,
    seq                 INTEGER NOT NULL,
    -- A resumed session copies records (and uuids) from its parent, so ids only
    -- need to be unique within a session.
    PRIMARY KEY (session_id, id)
  );
  CREATE INDEX idx_events_session ON events(session_id, seq);

  CREATE VIRTUAL TABLE events_fts USING fts5(content, content='events', content_rowid='rowid');
  CREATE TRIGGER events_ai AFTER INSERT ON events BEGIN
    INSERT INTO events_fts(rowid, content) VALUES (new.rowid, new.content);
  END;
  CREATE TRIGGER events_ad AFTER DELETE ON events BEGIN
    INSERT INTO events_fts(events_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
  END;

  CREATE TABLE observations (
    id                   TEXT PRIMARY KEY,
    session_id           TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    category             TEXT NOT NULL,
    description          TEXT NOT NULL,
    evidence             TEXT NOT NULL,  -- JSON array of event ids
    suspected_root_cause TEXT,
    confidence           REAL NOT NULL,
    created_at           TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_observations_session ON observations(session_id);
  CREATE INDEX idx_observations_category ON observations(category);

  CREATE TABLE journal_entries (
    id               TEXT PRIMARY KEY,
    session_id       TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    task             TEXT NOT NULL,
    successes        TEXT NOT NULL,  -- JSON array
    friction         TEXT NOT NULL,  -- JSON array
    improvements     TEXT NOT NULL,  -- JSON array
    learning         TEXT NOT NULL,
    suggested_action TEXT,
    edited_by_user   INTEGER NOT NULL DEFAULT 0,
    created_at       TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_journal_session ON journal_entries(session_id);

  CREATE TABLE recommendations (
    id                TEXT PRIMARY KEY,
    journal_entry_id  TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
    proposed_action   TEXT NOT NULL,
    asset_type        TEXT NOT NULL,
    approval          TEXT NOT NULL DEFAULT 'pending',
    adoption          TEXT,
    subsequent_result TEXT,
    feedback          TEXT,
    created_at        TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE analyzer_runs (
    id             TEXT PRIMARY KEY,
    session_id     TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    stage          TEXT NOT NULL,
    prompt_version TEXT NOT NULL,
    model          TEXT NOT NULL,
    tokens_in      INTEGER,
    tokens_out     INTEGER,
    cost_usd       REAL,
    created_at     TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE jobs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    kind       TEXT NOT NULL,
    payload    TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'pending',
    attempts   INTEGER NOT NULL DEFAULT 0,
    error      TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_jobs_status ON jobs(status, id);

  CREATE TABLE checkpoints (
    source_path TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,
  // v2 — which ended_at an analysis covered, to redo analyses of sessions that
  // kept running after they were analyzed. NULL for analyses made before v2.
  `
  ALTER TABLE sessions ADD COLUMN analyzed_through TEXT;
  `,
  // v3 — which journal fields the developer edited (JSON list of column names),
  // so a re-analysis keeps that text. NULL with edited_by_user = 1: edited
  // before v3, field unknown, so every text field is kept.
  `
  ALTER TABLE journal_entries ADD COLUMN edited_fields TEXT;
  `,
];
