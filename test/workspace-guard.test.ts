// A guard: every SQL statement in src/server that touches a table with a workspace_id column must mention workspace_id,
// and nothing may hard-code the workspace. Tables are discovered from the schema, so a new workspace table is covered at once.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { workspaceTables } from './workspace-tables.ts';

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
}

/** Every string or template literal that is a SQL statement (starts with a verb). Template literals nest, so this reads them properly. */
function statements(source: string): Array<{ sql: string; line: number }> {
  const out: Array<{ sql: string; line: number }> = [];
  const literal = (start: number): number => {
    // `start` is at a quote; returns the index after the closing one.
    const quote = source[start]!;
    let i = start + 1;
    while (i < source.length && source[i] !== quote) {
      if (source[i] === '\\') i += 2;
      else if (quote === '`' && source[i] === '$' && source[i + 1] === '{') {
        let depth = 1;
        i += 2;
        while (i < source.length && depth) {
          const c = source[i]!;
          if (c === '`' || c === "'" || c === '"') i = literal(i);
          else {
            if (c === '{') depth++;
            if (c === '}') depth--;
            i++;
          }
        }
      } else i++;
    }
    return i + 1;
  };
  for (let i = 0; i < source.length; ) {
    const c = source[i]!;
    if (c === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i++;
    } else if (c === '/' && source[i + 1] === '*') {
      i = source.indexOf('*/', i + 2) + 2;
    } else if (c === '`' || c === "'" || c === '"') {
      const end = literal(i);
      const text = source.slice(i + 1, end - 1);
      if (/^\s*(SELECT|INSERT|UPDATE|DELETE|INSERT OR IGNORE|WITH)\b/i.test(text) && /\b(FROM|INTO|UPDATE|JOIN)\b/i.test(text)) {
        out.push({ sql: text, line: source.slice(0, i).split('\n').length });
      }
      i = end;
    } else i++;
  }
  return out;
}

const touches = (sql: string, table: string) => new RegExp(`\\b(FROM|INTO|UPDATE|JOIN)\\s+${table}\\b`, 'i').test(sql);

test('the tables that carry a workspace are the ones this guard knows about', () => {
  assert.deepEqual(workspaceTables(), ['campaigns', 'contacts', 'flyers', 'media', 'schedules', 'settings', 'social_posts', 'social_releases', 'suppressions']);
});

test('every query on a workspace table names workspace_id', () => {
  const tables = workspaceTables();
  const problems: string[] = [];
  for (const file of files('src/server')) {
    if (file.endsWith('src/server/db.ts')) continue; // the schema
    for (const { sql, line } of statements(readFileSync(file, 'utf8'))) {
      const hit = tables.filter((t) => touches(sql, t));
      if (hit.length && !/workspace_id/.test(sql)) problems.push(`${file}:${line} touches ${hit.join(', ')} without workspace_id: ${sql.replace(/\s+/g, ' ').slice(0, 90)}`);
    }
  }
  assert.deepEqual(problems, []);
});

test('no code hard-codes a workspace', () => {
  const problems: string[] = [];
  for (const file of files('src/server')) {
    if (file.endsWith('src/server/db.ts')) continue;
    const source = readFileSync(file, 'utf8');
    source.split('\n').forEach((text, i) => {
      if (/\bWORKSPACE\b/.test(text) || /workspace_id\s*=\s*1\b/.test(text) || /workspace_id[^)]*\)\s*VALUES\s*\(\s*1\b/.test(text)) problems.push(`${file}:${i + 1}: ${text.trim().slice(0, 100)}`);
    });
  }
  assert.deepEqual(problems, []);
});
