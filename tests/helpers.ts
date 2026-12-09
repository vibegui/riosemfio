import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";

// Workers-only API, used by the admin checks.
(crypto.subtle as any).timingSafeEqual ??= (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Just enough of D1 over bun:sqlite, with the real migrations applied. */
export function fakeD1() {
  const db = new Database(":memory:");
  const dir = new URL("../migrations/", import.meta.url).pathname;
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(dir + f, "utf8"));
  const prepare = (sql: string) => {
    let args: any[] = [];
    const stmt = {
      bind: (...a: any[]) => ((args = a), stmt),
      run: async () => ({ meta: { changes: db.prepare(sql).run(...args).changes } }),
      all: async () => ({ results: db.prepare(sql).all(...args) }),
      allSync: () => db.prepare(sql).all(...args),
      first: async () => db.prepare(sql).get(...args) ?? null,
    };
    return stmt;
  };
  const batch = async (stmts: any[]) => db.transaction(() => stmts.map((s) => ({ results: s.allSync() })))();
  return { prepare, batch, raw: db } as any;
}

/** Just enough of R2 over a Map. */
export function fakeR2() {
  const store = new Map<string, Uint8Array>();
  return {
    store,
    get: async (k: string) => {
      const b = store.get(k);
      return b ? { body: b, size: b.length, httpMetadata: { contentType: "image/jpeg" }, arrayBuffer: async () => b.buffer } : null;
    },
    put: async (k: string, b: Uint8Array) => void store.set(k, b),
    delete: async (k: string | string[]) => void [k].flat().forEach((x) => store.delete(x)),
  } as any;
}
