import type { DatabaseSync } from 'node:sqlite';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: '001_initial_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS workflows (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_platform TEXT NOT NULL CHECK (source_platform IN ('n8n', 'zapier')),
        external_workflow_id TEXT NOT NULL,
        name TEXT NOT NULL,
        owner_name TEXT,
        notification_destination TEXT,
        retry_callback_url TEXT,
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        UNIQUE (source_platform, external_workflow_id)
      );

      CREATE TABLE IF NOT EXISTS executions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workflow_id INTEGER NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
        source_platform TEXT NOT NULL CHECK (source_platform IN ('n8n', 'zapier')),
        external_execution_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('SUCCESS', 'FAILED', 'RUNNING', 'DELAYED')),
        is_delayed INTEGER NOT NULL DEFAULT 0 CHECK (is_delayed IN (0, 1)),
        started_at TEXT NOT NULL,
        completed_at TEXT,
        duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
        received_at TEXT NOT NULL,
        sanitized_error_message TEXT,
        error_category TEXT,
        is_retry INTEGER NOT NULL DEFAULT 0 CHECK (is_retry IN (0, 1)),
        parent_execution_id INTEGER REFERENCES executions(id) ON DELETE SET NULL,
        retry_attempt_number INTEGER NOT NULL DEFAULT 0 CHECK (retry_attempt_number >= 0),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        UNIQUE (source_platform, external_execution_id)
      );

      CREATE INDEX IF NOT EXISTS idx_executions_workflow_started
        ON executions (workflow_id, started_at DESC);

      CREATE INDEX IF NOT EXISTS idx_executions_workflow_received
        ON executions (workflow_id, received_at DESC);

      CREATE TABLE IF NOT EXISTS retry_states (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        original_execution_id INTEGER NOT NULL UNIQUE REFERENCES executions(id) ON DELETE CASCADE,
        workflow_id INTEGER NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
        latest_execution_id INTEGER REFERENCES executions(id) ON DELETE SET NULL,
        is_retryable INTEGER NOT NULL CHECK (is_retryable IN (0, 1)),
        attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
        max_attempts INTEGER NOT NULL DEFAULT 2 CHECK (max_attempts >= 0),
        status TEXT NOT NULL CHECK (
          status IN (
            'PENDING',
            'SCHEDULED',
            'DISPATCHED',
            'SUCCEEDED',
            'EXHAUSTED',
            'NON_RETRYABLE',
            'NO_CALLBACK',
            'CANCELLED'
          )
        ),
        scheduled_retry_at TEXT,
        last_attempt_at TEXT,
        last_decision_reason TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );

      CREATE INDEX IF NOT EXISTS idx_retry_states_status_scheduled
        ON retry_states (status, scheduled_retry_at);

      CREATE TABLE IF NOT EXISTS incidents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workflow_id INTEGER NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
        error_category TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED')),
        severity TEXT,
        failure_count INTEGER NOT NULL DEFAULT 1 CHECK (failure_count >= 0),
        first_failure_at TEXT NOT NULL,
        latest_failure_at TEXT NOT NULL,
        ai_summary TEXT,
        ai_summary_status TEXT,
        sanitized_diagnostic_error TEXT,
        acknowledged_at TEXT,
        resolved_at TEXT,
        resolution_method TEXT,
        recovery_execution_id INTEGER REFERENCES executions(id) ON DELETE SET NULL,
        last_alert_at TEXT,
        last_alert_severity TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );

      CREATE INDEX IF NOT EXISTS idx_incidents_grouping
        ON incidents (workflow_id, error_category, status);

      CREATE TABLE IF NOT EXISTS incident_executions (
        incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
        execution_id INTEGER NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
        association_type TEXT NOT NULL DEFAULT 'FAILURE',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        PRIMARY KEY (incident_id, execution_id)
      );

      CREATE INDEX IF NOT EXISTS idx_incident_executions_execution
        ON incident_executions (execution_id);

      CREATE TABLE IF NOT EXISTS alert_attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
        workflow_id INTEGER NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
        channel TEXT NOT NULL,
        destination TEXT,
        trigger_reason TEXT NOT NULL,
        delivery_status TEXT NOT NULL CHECK (
          delivery_status IN ('PENDING', 'SENT', 'FAILED', 'SKIPPED')
        ),
        dedup_key TEXT,
        sanitized_payload_preview TEXT,
        sanitized_error_message TEXT,
        attempted_at TEXT NOT NULL,
        delivered_at TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );

      CREATE INDEX IF NOT EXISTS idx_alert_attempts_incident_time
        ON alert_attempts (incident_id, attempted_at DESC);
    `,
  },
  {
    version: 2,
    name: '002_phase2_incident_type',
    sql: `
      ALTER TABLE incidents
        ADD COLUMN incident_type TEXT NOT NULL DEFAULT 'FAILURE'
        CHECK (incident_type IN ('FAILURE', 'DELAY'));

      CREATE INDEX IF NOT EXISTS idx_incidents_type_grouping
        ON incidents (workflow_id, incident_type, error_category, status);
    `,
  },
  {
    version: 3,
    name: '003_phase6_retry_tracking',
    sql: `
      ALTER TABLE retry_states
        ADD COLUMN incident_id INTEGER REFERENCES incidents(id) ON DELETE SET NULL;

      CREATE TABLE IF NOT EXISTS retry_attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        retry_state_id INTEGER NOT NULL REFERENCES retry_states(id) ON DELETE CASCADE,
        attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
        status TEXT NOT NULL CHECK (
          status IN ('PENDING', 'DISPATCHED', 'FAILED', 'NO_CALLBACK')
        ),
        callback_status_code INTEGER,
        sanitized_error_message TEXT,
        dispatched_at TEXT NOT NULL,
        completed_at TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        UNIQUE (retry_state_id, attempt_number)
      );

      CREATE INDEX IF NOT EXISTS idx_retry_attempts_state
        ON retry_attempts (retry_state_id, attempt_number);
    `,
  },
  {
    version: 4,
    name: '004_phase6_retry_leases',
    sql: `
      ALTER TABLE retry_states
        ADD COLUMN claim_expires_at TEXT;

      ALTER TABLE retry_attempts
        ADD COLUMN idempotency_key TEXT;

      CREATE INDEX IF NOT EXISTS idx_retry_states_dispatched_lease
        ON retry_states (status, claim_expires_at);
    `,
  },
  {
    version: 5,
    name: '005_plain_language_context',
    sql: `
      ALTER TABLE executions
        ADD COLUMN failed_step TEXT;

      ALTER TABLE incidents
        ADD COLUMN failed_step TEXT;

      ALTER TABLE incidents
        ADD COLUMN ai_explanation TEXT;
    `,
  },
  {
    version: 6,
    name: '006_dashboard_keys',
    sql: `
      -- Keys entered in the dashboard (bring your own key). Values are encrypted; never returned by the API.
      CREATE TABLE IF NOT EXISTS app_settings (
        name TEXT PRIMARY KEY,
        value_encrypted TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
    `,
  },
  {
    version: 7,
    name: '007_accounts_sessions_agent_tokens',
    sql: `
      -- Dashboard accounts. Passwords are stored only as scrypt hashes.
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      -- Browser sessions. Only a SHA-256 hash of the cookie value is stored.
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      -- Read-only tokens that let an AI agent fetch open problems. Only a hash is stored.
      CREATE TABLE IF NOT EXISTS agent_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        label TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        token_hint TEXT NOT NULL,
        last_used_at TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
    `,
  },
];

/**
 * Ensures the schema_migrations table exists and applies pending migrations idempotently.
 */
export function runMigrations(db: DatabaseSync): number[] {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
  `);

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
    .all() as Array<{ version: number }>;
  const appliedVersions = new Set(appliedRows.map((row) => row.version));

  const appliedNow: number[] = [];
  const insertMigration = db.prepare(
    'INSERT INTO schema_migrations (version, name) VALUES (?, ?)'
  );

  for (const migration of MIGRATIONS) {
    if (appliedVersions.has(migration.version)) {
      continue;
    }

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(migration.sql);
      insertMigration.run(migration.version, migration.name);
      db.exec('COMMIT;');
      appliedNow.push(migration.version);
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }
  }

  return appliedNow;
}
