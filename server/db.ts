import { mkdirSync, readFileSync } from "node:fs";
import { PGlite, types as plTypes } from "@electric-sql/pglite";
import pg from "pg";

export type Row = Record<string, any>;
export interface Q {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Q {
  /** Inside the callback use only the `q` it receives, never the outer db. */
  tx<T>(fn: (q: Q) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const schema = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");

/** Postgres when a URL is given, otherwise an embedded Postgres stored in `dir` (or memory). */
export async function openDb(url?: string, dir?: string): Promise<Db> {
  if (url) {
    pg.types.setTypeParser(1082, (v) => v); // keep dates as YYYY-MM-DD
    const pool = new pg.Pool({ connectionString: url, max: 10 });
    pool.on("error", (e) => console.error("Idle database connection failed:", e.message));
    const wrap = (c: pg.Pool | pg.PoolClient): Q => ({
      query: async (sql, params) => (await c.query(sql, params as any[])).rows as any,
    });
    const db: Db = {
      ...wrap(pool),
      async tx(fn) {
        const c = await pool.connect();
        try {
          await c.query("BEGIN");
          const out = await fn(wrap(c));
          await c.query("COMMIT");
          return out;
        } catch (e) {
          await c.query("ROLLBACK").catch(() => {});
          throw e;
        } finally {
          c.release();
        }
      },
      close: () => pool.end(),
    };
    await db.tx(async (q) => {
      await q.query("SELECT pg_advisory_xact_lock(727001)"); // one instance migrates at a time
      await q.query(schema);
    });
    return db;
  }

  if (dir) mkdirSync(dir, { recursive: true });
  const lite = new PGlite(dir);
  // Passed per query because constructor-level parsers don't apply inside transactions.
  const opts = { parsers: { [plTypes.DATE]: (v: string) => v } };
  await lite.exec(schema);
  return {
    query: async (sql, params) => (await lite.query(sql, params as any[], opts)).rows as any,
    tx: (fn) =>
      lite.transaction((t) =>
        fn({ query: async (sql, params) => (await t.query(sql, params as any[], opts)).rows as any }),
      ) as any,
    close: () => lite.close(),
  };
}
