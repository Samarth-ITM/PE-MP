import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface DatabaseHealth {
  connected: boolean;
  schemaVersion: number;
}

/**
 * Opens a SQLite database connection and applies core pragmas.
 */
export function openDatabase(databasePath: string): DatabaseSync {
  if (databasePath !== ':memory:' && !databasePath.startsWith('file:')) {
    const resolvedDir = path.dirname(path.resolve(databasePath));
    fs.mkdirSync(resolvedDir, { recursive: true });
  }

  const db = new DatabaseSync(databasePath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (databasePath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  return db;
}

/**
 * Verifies database connectivity and returns the latest applied schema version.
 */
export function checkDatabaseHealth(db: DatabaseSync): DatabaseHealth {
  const ping = db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
  if (!ping || ping.ok !== 1) {
    throw new Error('SQLite connectivity check failed.');
  }

  const tableExists = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'"
    )
    .get() as { name: string } | undefined;

  if (!tableExists) {
    return { connected: true, schemaVersion: 0 };
  }

  const row = db
    .prepare('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations')
    .get() as { version: number };

  return {
    connected: true,
    schemaVersion: row.version,
  };
}
