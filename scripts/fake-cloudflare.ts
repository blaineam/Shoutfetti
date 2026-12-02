// Cloudflare's D1 and KV, stood in for by node:sqlite and a map, so the Worker runs for real in tests.
import { DatabaseSync } from 'node:sqlite';
import worker, { type Env } from '../edge/worker.ts';

export function fakeCloudflare(edge: string, key: string, extra: Partial<Env> = {}) {
  const sql = new DatabaseSync(':memory:');
  const statement = (text: string, values: Array<string | number | null> = []) => ({
    bind: (...next: Array<string | number | null>) => statement(text, next),
    run: async () => sql.prepare(text).run(...values),
    first: async () => (sql.prepare(text).get(...values) ?? null) as never,
    all: async () => ({ results: sql.prepare(text).all(...values) as never[] }),
  });
  const files = new Map<string, { value: ArrayBuffer; metadata: { type: string } }>();
  const env: Env = {
    DB: {
      prepare: (text: string) => statement(text) as never,
      batch: async (list) => { const out: unknown[] = []; for (const s of list as Array<{ run(): Promise<unknown> }>) out.push(await s.run()); return out; },
    },
    FILES: {
      put: async (name, value, options) => { files.set(name, { value, metadata: options.metadata }); },
      getWithMetadata: async (name) => ({ value: files.get(name)?.value ?? null, metadata: (files.get(name)?.metadata ?? null) as never }),
    },
    EDGE_KEY: key,
    ...extra,
  };
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`${edge}${path}`, init), env);
  const rows = (text: string) => sql.prepare(text).all() as Array<Record<string, any>>;
  return { env, call, rows, files, sql };
}
