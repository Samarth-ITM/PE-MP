import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';
import { openDatabase } from '../src/db/connection.js';
import { createPostgresDb, type Db } from '../src/db/db.js';

/**
 * Test databases. By default every test uses in-memory SQLite.
 * Set TEST_DATABASE_URL to run the same suite against PostgreSQL: each test then
 * gets its own schema, and reopening the same "file path" reopens the same schema
 * (so restart/persistence tests stay meaningful).
 */
export const TEST_PG_URL = process.env.TEST_DATABASE_URL?.trim() || null;
export const usingPostgres = Boolean(TEST_PG_URL);

export async function openTestDatabase(pathOrMemory = ':memory:'): Promise<Db> {
  if (!TEST_PG_URL) return openDatabase(pathOrMemory);
  const schema =
    pathOrMemory === ':memory:'
      ? `t_${randomBytes(6).toString('hex')}`
      : `f_${createHash('sha1').update(pathOrMemory).digest('hex').slice(0, 12)}`;
  const admin = new pg.Client({ connectionString: TEST_PG_URL });
  await admin.connect();
  await admin.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
  await admin.end();
  const url = new URL(TEST_PG_URL);
  url.searchParams.set('options', `-c search_path=${schema}`);
  return createPostgresDb(url.toString(), 'disable');
}

/** Lists user tables in either engine. */
export async function listTables(db: Db): Promise<string[]> {
  const sql =
    db.dialect === 'postgres'
      ? 'SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() ORDER BY table_name'
      : "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name";
  return (await db.all<{ name: string }>(sql)).map((r) => r.name);
}
