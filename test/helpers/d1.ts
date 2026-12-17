/**
 * A D1 stand-in over Node's built-in SQLite, with the real migrations applied,
 * so ingest and tool code runs against the actual schema in tests.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Env } from "../../src/env.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
type Db = InstanceType<typeof DatabaseSync>;
type Param = string | number | null;

class Statement {
  constructor(private readonly db: Db, private readonly sql: string, private readonly params: Param[] = []) {}
  bind(...params: Param[]): Statement {
    for (const p of params) if (p !== null && typeof p !== "string" && typeof p !== "number") throw new Error(`D1 cannot bind ${typeof p}: ${this.sql.slice(0, 60)}`);
    return new Statement(this.db, this.sql, params);
  }
  exec(): { results: Record<string, unknown>[]; success: true; meta: object } {
    const rows = this.db.prepare(this.sql).all(...this.params) as Record<string, unknown>[];
    return { results: rows.map((r) => ({ ...r })), success: true, meta: {} };
  }
  async all() {
    return this.exec();
  }
  async run() {
    return this.exec();
  }
  async first() {
    return this.exec().results[0] ?? null;
  }
}

export function testEnv(): Env {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync("migrations").sort()) db.exec(readFileSync(`migrations/${f}`, "utf8"));
  const d1 = {
    prepare: (sql: string) => new Statement(db, sql),
    batch: async (stmts: Statement[]) => {
      db.exec("BEGIN");
      try {
        const out = stmts.map((s) => s.exec());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
  return { DB: d1 as unknown as D1Database, WEEK_START: "monday" } as Env;
}
