import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePg, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite, PgliteDatabase } from 'drizzle-orm/pglite';
import { Pool } from 'pg';
import * as schema from './schema.ts';

export type JuraganDb = NodePgDatabase<typeof schema> | PgliteDatabase<typeof schema>;

declare global {
  var _juraganPgPool: Pool | undefined;
  var _juraganPglite: PGlite | undefined;
  var _juraganDb: JuraganDb | undefined;
}

const isTestMemory =
  process.env.TEST_USE_MEMORY_DB === 'true' ||
  process.env.VITEST === 'true' ||
  process.env.NODE_ENV === 'test';

export function getDatabaseEngine(): 'postgres' | 'pglite' {
  return process.env.DATABASE_URL ? 'postgres' : 'pglite';
}

export function getDb(): JuraganDb {
  if (global._juraganDb) {
    return global._juraganDb;
  }

  if (process.env.DATABASE_URL) {
    if (!global._juraganPgPool) {
      global._juraganPgPool = new Pool({
        connectionString: process.env.DATABASE_URL,
        max: 15,
        connectionTimeoutMillis: 15000,
      });
      global._juraganPgPool.on('error', (err) => {
        console.error('PostgreSQL pool error:', err);
      });
    }
    global._juraganDb = drizzlePg(global._juraganPgPool, { schema });
    return global._juraganDb;
  }

  // Embedded PostgreSQL (PGlite) fallback when DATABASE_URL is not configured (local preview / tests)
  if (!global._juraganPglite) {
    if (isTestMemory) {
      global._juraganPglite = new PGlite();
    } else {
      const dataDir = path.resolve(process.cwd(), '.data', 'juraganfx-pg');
      fs.mkdirSync(dataDir, { recursive: true });
      global._juraganPglite = new PGlite(dataDir);
    }
  }
  global._juraganDb = drizzlePglite(global._juraganPglite, { schema });
  return global._juraganDb;
}

export let db: JuraganDb = getDb();

export async function ensureDatabaseReady(): Promise<void> {
  if (process.env.DATABASE_URL) {
    return;
  }
  getDb();
  if (!global._juraganPglite) return;
  try {
    await global._juraganPglite.waitReady;
    await global._juraganPglite.exec('SELECT 1;');
  } catch (err) {
    if (isTestMemory) throw err;
    console.warn('Recovering local PGlite preview store after unclean shutdown:', err instanceof Error ? err.message : err);
    try {
      await global._juraganPglite.close();
    } catch {
      // Ignore close errors on corrupted instance
    }
    const dataDir = path.resolve(process.cwd(), '.data', 'juraganfx-pg');
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.mkdirSync(dataDir, { recursive: true });
    global._juraganPglite = new PGlite(dataDir);
    global._juraganDb = drizzlePglite(global._juraganPglite, { schema });
    db = global._juraganDb;
    await global._juraganPglite.waitReady;
  }
}

export async function executeRawSql(sqlText: string): Promise<void> {
  await ensureDatabaseReady();
  const pool = global._juraganPgPool;
  if (pool) {
    await pool.query(sqlText);
    return;
  }
  const pglite = global._juraganPglite;
  if (pglite) {
    await pglite.exec(sqlText);
  }
}

export async function closeDatabase(): Promise<void> {
  if (global._juraganPgPool) {
    await global._juraganPgPool.end();
    global._juraganPgPool = undefined;
  }
  if (global._juraganPglite) {
    await global._juraganPglite.close();
    global._juraganPglite = undefined;
  }
  global._juraganDb = undefined;
}
