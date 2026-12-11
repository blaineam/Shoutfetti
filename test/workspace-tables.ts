import { openDb } from '../src/server/db.ts';

/** The tables that carry a workspace_id, read from the schema. */
export function workspaceTables(): string[] {
  const db = openDb(':memory:');
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => String(r.name));
    return tables.filter((t) => t !== 'workspaces' && db.prepare(`SELECT 1 FROM pragma_table_info('${t}') WHERE name = 'workspace_id'`).get()).sort();
  } finally {
    db.close();
  }
}
