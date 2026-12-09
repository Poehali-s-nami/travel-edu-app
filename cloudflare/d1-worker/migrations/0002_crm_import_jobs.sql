CREATE TABLE crm_import_jobs (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','paused','completed','expired')),
  encrypted_input TEXT,
  total INTEGER NOT NULL CHECK (total > 0),
  processed INTEGER NOT NULL DEFAULT 0 CHECK (processed >= 0 AND processed <= total),
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_id TEXT,
  lease_until INTEGER,
  result_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX crm_import_single_active ON crm_import_jobs ((1))
  WHERE status IN ('queued','running','paused');

CREATE INDEX crm_import_jobs_by_actor ON crm_import_jobs (actor_id, created_at DESC);
