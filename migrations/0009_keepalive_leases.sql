CREATE TABLE IF NOT EXISTS insb_keepalive_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  lease_ttl INTEGER NOT NULL DEFAULT 300 CHECK (lease_ttl BETWEEN 120 AND 3600),
  lease_name TEXT NOT NULL DEFAULT 'keepalive',
  rotate INTEGER NOT NULL DEFAULT 1 CHECK (rotate IN (0, 1)),
  rotate_margin_minutes INTEGER NOT NULL DEFAULT 10 CHECK (rotate_margin_minutes BETWEEN 1 AND 120),
  auto_resume INTEGER NOT NULL DEFAULT 1 CHECK (auto_resume IN (0, 1)),
  max_machines INTEGER NOT NULL DEFAULT 5 CHECK (max_machines BETWEEN 1 AND 200),
  updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO insb_keepalive_settings (id, updated_at) VALUES (1, '');
CREATE TABLE IF NOT EXISTS insb_keepalive_runtime (
  machine_id TEXT PRIMARY KEY,
  lease_expires_at TEXT NOT NULL DEFAULT '',
  last_kind TEXT NOT NULL DEFAULT '',
  run_left_minutes INTEGER,
  cooldown_until TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
