import { readFileSync } from 'node:fs';
import { config } from './config.ts';

export type Row = Record<string, any>;
export interface Queryable { q<T = any>(sql: string, params?: unknown[]): Promise<T[]> }
export interface Db extends Queryable { tx<T>(fn: (t: Queryable) => Promise<T>): Promise<T>; close(): Promise<void> }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT UNIQUE, password_hash TEXT, name TEXT NOT NULL,
  diet TEXT NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens JSONB NOT NULL DEFAULT '[]', city TEXT NOT NULL, address TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL,
  budget INTEGER NOT NULL DEFAULT 500, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS tokens (
  hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, cuisine TEXT NOT NULL, description TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL, rating REAL NOT NULL,
  open_hours TEXT NOT NULL, is_open BOOLEAN NOT NULL, price_band INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id), name TEXT NOT NULL,
  veg_type TEXT NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')), jain_friendly BOOLEAN NOT NULL,
  spice_level INTEGER NOT NULL, allergens JSONB NOT NULL, price INTEGER NOT NULL,
  prep_minutes INTEGER NOT NULL, rating REAL NOT NULL);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes(restaurant_id);
CREATE INDEX IF NOT EXISTS restaurants_city ON restaurants(city);
CREATE TABLE IF NOT EXISTS carts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT REFERENCES restaurants(id),
  extra_allergens JSONB NOT NULL DEFAULT '[]', extra_diet TEXT, share_code TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS cart_items (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, dish_id TEXT NOT NULL REFERENCES dishes(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0), added_by TEXT NOT NULL DEFAULT '',
  position BIGSERIAL, PRIMARY KEY (user_id, dish_id, added_by));
CREATE TABLE IF NOT EXISTS confirmations (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_hash TEXT NOT NULL, total INTEGER NOT NULL, expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id), status TEXT NOT NULL,
  items JSONB NOT NULL, total INTEGER NOT NULL, address TEXT NOT NULL, eta_minutes INTEGER NOT NULL,
  placed_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  next_transition_at TIMESTAMPTZ);
CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id, placed_at DESC);
`;

async function connect(): Promise<Db> {
  if (config.databaseUrl) {
    const pg = (await import('pg')).default;
    const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 8 });
    return {
      q: async (sql, p) => (await pool.query(sql, p as any[])).rows as any,
      async tx(fn) {
        const c = await pool.connect();
        try {
          await c.query('BEGIN');
          const out = await fn({ q: async (sql, p) => (await c.query(sql, p as any[])).rows as any });
          await c.query('COMMIT');
          return out;
        } catch (e) { await c.query('ROLLBACK'); throw e; }
        finally { c.release(); }
      },
      close: () => pool.end(),
    };
  }
  // Zero-setup Postgres (compiled to WASM) for local development, tests and evals.
  const { PGlite } = await import('@electric-sql/pglite');
  const lite = new PGlite(config.pgliteDir === 'memory' ? undefined : config.pgliteDir);
  await lite.waitReady;
  return {
    q: async (sql, p) => (await lite.query(sql, p as any[])).rows as any,
    tx: (fn) => lite.transaction((t) => fn({ q: async (sql, p) => (await t.query(sql, p as any[])).rows as any })) as any,
    close: () => lite.close(),
  };
}

export let db: Db;

export async function initDb(): Promise<Db> {
  if (db) return db;
  db = await connect();
  for (const stmt of SCHEMA.split(';').map((s) => s.trim()).filter(Boolean)) await db.q(stmt);
  await seed();
  return db;
}

/** Idempotent: ids are kept exactly as in the dataset. */
async function seed() {
  const [{ n }] = await db.q<{ n: number }>('SELECT count(*)::int AS n FROM dishes') as [{ n: number }];
  if (n >= 3000) return;
  const load = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), 'utf8')) as Row[];
  const insert = async (table: string, rows: Row[], json: string[] = []) => {
    const cols = Object.keys(rows[0]!);
    for (let i = 0; i < rows.length; i += 250) {
      const params: unknown[] = [];
      const values = rows.slice(i, i + 250).map((r) => `(${cols.map((c) => {
        params.push(json.includes(c) ? JSON.stringify(r[c]) : r[c]);
        return `$${params.length}`;
      }).join(',')})`);
      await db.q(`INSERT INTO ${table} (${cols.join(',')}) VALUES ${values.join(',')} ON CONFLICT (id) DO NOTHING`, params);
    }
  };
  await insert('restaurants', load('restaurants.json'));
  await insert('dishes', load('dishes.json'), ['allergens']);
}
