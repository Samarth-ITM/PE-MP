import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createPostgresDb, SqliteDb, type Db } from './db.js';

export interface DatabaseHealth {
  connected: boolean;
  schemaVersion: number;
  engine: 'sqlite' | 'postgres';
}

/** Opens a local SQLite database (used for local runs and tests). */
export function openDatabase(databasePath: string): SqliteDb {
  if (databasePath !== ':memory:' && !databasePath.startsWith('file:')) {
    const resolvedDir = path.dirname(path.resolve(databasePath));
    fs.mkdirSync(resolvedDir, { recursive: true });
  }

  const raw = new DatabaseSync(databasePath);
  raw.exec('PRAGMA foreign_keys = ON;');
  if (databasePath !== ':memory:') {
    raw.exec('PRAGMA journal_mode = WAL;');
  }
  return new SqliteDb(raw);
}

/**
 * Opens the configured database: PostgreSQL when DATABASE_URL is set (hosted),
 * otherwise the local SQLite file at DATABASE_PATH.
 */
export function openConfiguredDatabase(options: {
  databaseUrl?: string | null;
  databasePath: string;
  databaseSsl?: string | null;
}): Db {
  if (options.databaseUrl) {
    return createPostgresDb(options.databaseUrl, options.databaseSsl);
  }
  return openDatabase(options.databasePath);
}

/** Verifies database connectivity and returns the latest applied schema version. */
export async function checkDatabaseHealth(db: Db): Promise<DatabaseHealth> {
  const ping = await db.get<{ ok: number }>('SELECT 1 AS ok');
  if (!ping || Number(ping.ok) !== 1) {
    throw new Error('Database connectivity check failed.');
  }

  const existsSql =
    db.dialect === 'postgres'
      ? "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'schema_migrations'"
      : "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'";
  const tableExists = await db.get<{ name: string }>(existsSql);

  if (!tableExists) {
    return { connected: true, schemaVersion: 0, engine: db.dialect };
  }

  const row = await db.get<{ version: number }>(
    'SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations'
  );

  return { connected: true, schemaVersion: Number(row?.version ?? 0), engine: db.dialect };
}
