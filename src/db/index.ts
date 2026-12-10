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

// The engine actually bound by getDb(). Reading process.env here
// would lie whenever dotenv loads after this module (the bug that
// made /api/health report "postgres" while the server ran PGlite).
let boundEngine: 'postgres' | 'pglite' | null = null;

export function getDatabaseEngine(): 'postgres' | 'pglite' {
  if (boundEngine) return boundEngine;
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
    boundEngine = 'postgres';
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
  boundEngine = 'pglite';
  global._juraganDb = drizzlePglite(global._juraganPglite, { schema });
  return global._juraganDb;
}

export let db: JuraganDb = getDb();

export async function ensureDatabaseReady(): Promise<void> {
  if (process.env.DATABASE_URL) {
    return;
  }
  const sentinel = path.resolve(process.cwd(), '.data', 'DB_QUARANTINED');
  if (fs.existsSync(sentinel)) {
    throw new Error(
      'Database store was previously quarantined (.data/DB_QUARANTINED exists). Restore the quarantined store and remove the sentinel file before starting.'
    );
  }
  getDb();
  if (!global._juraganPglite) return;
  try {
    await global._juraganPglite.waitReady;
    await global._juraganPglite.exec('SELECT 1;');
  } catch (err) {
    if (isTestMemory) throw err;
    // NEVER delete the data directory automatically: a transient startup
    // error (lock contention, unclean shutdown) must not destroy every
    // user, wallet, signal, and commission record. Quarantine the store
    // instead and refuse to boot until an operator restores it.
    const errMsg = err instanceof Error ? err.message : String(err);
    try {
      await global._juraganPglite.close();
    } catch {
      // Ignore close errors on corrupted instance
    }
    const dataDir = path.resolve(process.cwd(), '.data', 'juraganfx-pg');
    const quarantineDir = `${dataDir}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(dataDir, quarantineDir);
    } catch {
      // If the directory cannot be moved, leave it untouched.
    }
    const sentinel = path.resolve(process.cwd(), '.data', 'DB_QUARANTINED');
    try {
      fs.mkdirSync(path.dirname(sentinel), { recursive: true });
      fs.writeFileSync(
        sentinel,
        `Database quarantined at ${new Date().toISOString()}\nMoved to: ${quarantineDir}\nStartup error: ${errMsg}\nRestore the quarantined directory to .data/juraganfx-pg and delete this file before restarting.\n`
      );
    } catch {
      // Sentinel write failure must not mask the original error.
    }
    console.error(
      `FATAL: PGlite store failed to start and was quarantined at ${quarantineDir}. Refusing to boot with an empty database. Restore the quarantined store and remove .data/DB_QUARANTINED before restarting. Error: ${errMsg}`
    );
    throw new Error(`Database store quarantined at ${quarantineDir}: ${errMsg}`);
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
