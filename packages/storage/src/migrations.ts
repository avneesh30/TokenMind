import type { Db } from './db.ts';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** Versioned, append-only migrations. Never edit a released migration; add a new one. */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial schema',
    sql: `
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  root_path TEXT NOT NULL UNIQUE,
  is_git INTEGER NOT NULL CHECK (is_git IN (0, 1)),
  git_common_dir TEXT,
  repo_fingerprint TEXT,
  status TEXT NOT NULL DEFAULT 'attached' CHECK (status IN ('attached', 'detached')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_activity_at TEXT
);
CREATE INDEX idx_projects_fingerprint ON projects (repo_fingerprint);

CREATE TABLE logical_conversations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_conversations_project ON logical_conversations (project_id, updated_at);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  logical_conversation_id TEXT REFERENCES logical_conversations (id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'blocked', 'completed', 'abandoned')),
  requirements_json TEXT NOT NULL DEFAULT '[]',
  next_action TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_tasks_project ON tasks (project_id, status);

CREATE TABLE physical_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  logical_conversation_id TEXT NOT NULL REFERENCES logical_conversations (id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  provider_session_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('native', 'managed')),
  state TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  parent_session_id TEXT REFERENCES physical_sessions (id) ON DELETE SET NULL,
  task_id TEXT REFERENCES tasks (id) ON DELETE SET NULL,
  model TEXT,
  branch TEXT,
  worktree_path TEXT,
  start_source TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  end_reason TEXT,
  last_event_at TEXT,
  event_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE (provider, provider_session_id)
);
CREATE INDEX idx_sessions_project ON physical_sessions (project_id, started_at);
CREATE INDEX idx_sessions_conversation ON physical_sessions (logical_conversation_id, sequence);

CREATE TABLE state_transitions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES physical_sessions (id) ON DELETE CASCADE,
  from_state TEXT NOT NULL,
  to_state TEXT NOT NULL,
  event TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_transitions_session ON state_transitions (session_id, created_at);

CREATE TABLE checkpoints (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  logical_conversation_id TEXT NOT NULL REFERENCES logical_conversations (id) ON DELETE CASCADE,
  physical_session_id TEXT NOT NULL REFERENCES physical_sessions (id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks (id) ON DELETE SET NULL,
  payload_json TEXT NOT NULL,
  checksum TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'claimed', 'superseded', 'invalid')),
  claimed_by_session_id TEXT REFERENCES physical_sessions (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  claimed_at TEXT
);
CREATE INDEX idx_checkpoints_project ON checkpoints (project_id, status, created_at);

CREATE TABLE memory_records (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('project_fact', 'architecture', 'convention', 'decision', 'checkpoint', 'error_solution', 'conversation')),
  scope TEXT NOT NULL DEFAULT 'project',
  summary TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  confidence REAL NOT NULL DEFAULT 1.0 CHECK (confidence >= 0 AND confidence <= 1),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invalidated', 'superseded')),
  superseded_by TEXT REFERENCES memory_records (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_memory_project ON memory_records (project_id, category, status);

CREATE VIRTUAL TABLE memory_fts USING fts5 (
  summary, body,
  content = 'memory_records', content_rowid = 'rowid',
  tokenize = 'porter unicode61'
);
CREATE TRIGGER memory_fts_ai AFTER INSERT ON memory_records BEGIN
  INSERT INTO memory_fts (rowid, summary, body) VALUES (new.rowid, new.summary, new.body);
END;
CREATE TRIGGER memory_fts_ad AFTER DELETE ON memory_records BEGIN
  INSERT INTO memory_fts (memory_fts, rowid, summary, body) VALUES ('delete', old.rowid, old.summary, old.body);
END;
CREATE TRIGGER memory_fts_au AFTER UPDATE OF summary, body ON memory_records BEGIN
  INSERT INTO memory_fts (memory_fts, rowid, summary, body) VALUES ('delete', old.rowid, old.summary, old.body);
  INSERT INTO memory_fts (rowid, summary, body) VALUES (new.rowid, new.summary, new.body);
END;

CREATE TABLE memory_sources (
  id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL REFERENCES memory_records (id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  session_id TEXT REFERENCES physical_sessions (id) ON DELETE SET NULL,
  event_id TEXT,
  file_path TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_memory_sources_memory ON memory_sources (memory_id);

CREATE TABLE attachments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  session_id TEXT REFERENCES physical_sessions (id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  path_ref TEXT NOT NULL,
  sha256 TEXT,
  consent INTEGER NOT NULL DEFAULT 0 CHECK (consent IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  dedupe_key TEXT NOT NULL UNIQUE,
  project_id TEXT REFERENCES projects (id) ON DELETE CASCADE,
  session_id TEXT REFERENCES physical_sessions (id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  hook_event_name TEXT,
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  claude_code_version TEXT,
  payload_json TEXT NOT NULL,
  handler_latency_ms REAL,
  injected_tokens_estimate INTEGER
);
CREATE INDEX idx_events_project ON events (project_id, seq);
CREATE INDEX idx_events_session ON events (session_id, seq);

CREATE TABLE usage_samples (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  session_id TEXT REFERENCES physical_sessions (id) ON DELETE SET NULL,
  source TEXT NOT NULL CHECK (source IN ('statusline', 'otel', 'transcript', 'cli_json')),
  quality TEXT NOT NULL CHECK (quality IN ('measured', 'derived', 'estimated')),
  request_id TEXT,
  model TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cache_creation_tokens INTEGER,
  cache_read_tokens INTEGER,
  context_window_size INTEGER,
  occupancy_percent REAL,
  claude_code_version TEXT,
  sampled_at TEXT NOT NULL,
  UNIQUE (source, request_id)
);
CREATE INDEX idx_usage_session ON usage_samples (session_id, sampled_at);

CREATE TABLE injections (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  session_id TEXT REFERENCES physical_sessions (id) ON DELETE SET NULL,
  event_id TEXT,
  kind TEXT NOT NULL,
  tokens_estimate INTEGER NOT NULL,
  record_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_injections_session ON injections (session_id, created_at);

CREATE TABLE model_registry (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('light', 'standard', 'strong')),
  context_limit INTEGER,
  available INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1)),
  source TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE routing_decisions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  session_id TEXT REFERENCES physical_sessions (id) ON DELETE SET NULL,
  task_id TEXT REFERENCES tasks (id) ON DELETE SET NULL,
  rule TEXT NOT NULL,
  inputs_json TEXT NOT NULL,
  recommended_tier TEXT NOT NULL,
  chosen_model TEXT,
  outcome TEXT,
  escalated INTEGER NOT NULL DEFAULT 0 CHECK (escalated IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE health_checks (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  check_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pass', 'warn', 'fail', 'skip')),
  message TEXT NOT NULL,
  fix TEXT,
  duration_ms REAL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_health_run ON health_checks (run_id);

CREATE TABLE anomalies (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  session_id TEXT REFERENCES physical_sessions (id) ON DELETE SET NULL,
  signal TEXT NOT NULL,
  count INTEGER NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE TABLE decisions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  session_id TEXT REFERENCES physical_sessions (id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  rule TEXT NOT NULL,
  inputs_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE validation_runs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'passed', 'failed', 'aborted')),
  version_matrix_json TEXT NOT NULL,
  results_json TEXT NOT NULL DEFAULT '[]',
  model_tokens INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE settings (
  scope TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects (id) ON DELETE CASCADE,
  patch_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((scope = 'global' AND project_id IS NULL) OR (scope = 'project:' || project_id))
);

CREATE TABLE handoff_jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  logical_conversation_id TEXT NOT NULL REFERENCES logical_conversations (id) ON DELETE CASCADE,
  predecessor_session_id TEXT NOT NULL REFERENCES physical_sessions (id) ON DELETE CASCADE,
  successor_session_id TEXT REFERENCES physical_sessions (id) ON DELETE SET NULL,
  checkpoint_id TEXT REFERENCES checkpoints (id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE workspace_leases (
  workspace_path TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  holder TEXT NOT NULL,
  purpose TEXT NOT NULL,
  acquired_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
`,
  },
  {
    version: 2,
    name: 'status line telemetry fields',
    sql: `
ALTER TABLE usage_samples ADD COLUMN reported_percent REAL;
ALTER TABLE usage_samples ADD COLUMN rate_limits_json TEXT;
ALTER TABLE usage_samples ADD COLUMN fingerprint TEXT;
CREATE INDEX idx_usage_project ON usage_samples (project_id, sampled_at);
`,
  },
  {
    version: 3,
    name: 'context reported by Claude Code to the plugin',
    // SQLite cannot change a CHECK constraint in place: rebuild usage_samples with the new source allowed.
    sql: `
CREATE TABLE usage_samples_v3 (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  session_id TEXT REFERENCES physical_sessions (id) ON DELETE SET NULL,
  source TEXT NOT NULL CHECK (source IN ('statusline', 'otel', 'transcript', 'cli_json', 'claude_code')),
  quality TEXT NOT NULL CHECK (quality IN ('measured', 'derived', 'estimated')),
  request_id TEXT,
  model TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cache_creation_tokens INTEGER,
  cache_read_tokens INTEGER,
  context_window_size INTEGER,
  occupancy_percent REAL,
  claude_code_version TEXT,
  sampled_at TEXT NOT NULL,
  reported_percent REAL,
  rate_limits_json TEXT,
  fingerprint TEXT,
  UNIQUE (source, request_id)
);
INSERT INTO usage_samples_v3 (id, project_id, session_id, source, quality, request_id, model, input_tokens, output_tokens, cache_creation_tokens,
  cache_read_tokens, context_window_size, occupancy_percent, claude_code_version, sampled_at, reported_percent, rate_limits_json, fingerprint)
SELECT id, project_id, session_id, source, quality, request_id, model, input_tokens, output_tokens, cache_creation_tokens,
  cache_read_tokens, context_window_size, occupancy_percent, claude_code_version, sampled_at, reported_percent, rate_limits_json, fingerprint
FROM usage_samples;
DROP TABLE usage_samples;
ALTER TABLE usage_samples_v3 RENAME TO usage_samples;
CREATE INDEX idx_usage_session ON usage_samples (session_id, sampled_at);
CREATE INDEX idx_usage_project ON usage_samples (project_id, sampled_at);
`,
  },
  {
    version: 4,
    name: 'secret shield vault',
    // Values hidden from the model (ADR 0011). `ciphertext` is AES-256-GCM; `fingerprint` is an HMAC of the value,
    // so the same value gets the same number without the database holding it in the clear.
    sql: `
CREATE TABLE shield_values (
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  n INTEGER NOT NULL,
  kind TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('secret', 'pii', 'pfi', 'phi')),
  fingerprint TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  first_session TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  uses INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, n),
  UNIQUE (project_id, fingerprint)
);
`,
  },
];

export function currentSchemaVersion(db: Db): number {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
  const row = db.get<{ v: number | null }>('SELECT MAX(version) AS v FROM schema_migrations');
  return Number(row?.v ?? 0);
}

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;

/** Apply pending migrations, each in its own transaction. Returns the versions applied. */
export function migrate(db: Db, migrations: Migration[] = MIGRATIONS): number[] {
  const current = currentSchemaVersion(db);
  if (current > LATEST_SCHEMA_VERSION && migrations === MIGRATIONS) {
    throw new Error(`Database schema version ${current} is newer than this TokenMind build (${LATEST_SCHEMA_VERSION}).`);
  }
  const applied: number[] = [];
  for (const m of migrations) {
    if (m.version <= current) continue;
    db.tx(() => {
      db.exec(m.sql);
      db.run('INSERT INTO schema_migrations (version, name, applied_at) VALUES ($v, $n, $t)', {
        v: m.version,
        n: m.name,
        t: new Date().toISOString(),
      });
    });
    applied.push(m.version);
  }
  return applied;
}
