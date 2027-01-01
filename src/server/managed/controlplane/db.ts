// The control plane's own database: who the customers are and nothing they make. It never holds a workspace's content or credentials.
// It is encrypted at rest with a key derived from the master key, and it is a different file from every workspace's.
import { hkdfSync } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DB } from '../../db.ts';

export const CP_DB_FILE = 'controlplane.db';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cp_accounts (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, terms_at INTEGER NOT NULL, language TEXT NOT NULL DEFAULT 'en');
CREATE TABLE IF NOT EXISTS cp_workspaces (
  id INTEGER PRIMARY KEY AUTOINCREMENT, account_id INTEGER NOT NULL REFERENCES cp_accounts(id), name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','deleted')),
  created_at INTEGER NOT NULL, next_due INTEGER, last_seen INTEGER);
CREATE INDEX IF NOT EXISTS cp_ws_account ON cp_workspaces(account_id);
CREATE TABLE IF NOT EXISTS cp_links (
  hash TEXT PRIMARY KEY, email TEXT NOT NULL, purpose TEXT NOT NULL CHECK (purpose IN ('customer','admin')),
  accepted_terms INTEGER NOT NULL DEFAULT 0, language TEXT NOT NULL DEFAULT 'en', expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cp_sessions (
  hash TEXT PRIMARY KEY, account_id INTEGER REFERENCES cp_accounts(id), kind TEXT NOT NULL CHECK (kind IN ('customer','admin')),
  admin_email TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
-- An operator's own passkeys: the second step after the emailed link.
CREATE TABLE IF NOT EXISTS cp_passkeys (
  id TEXT PRIMARY KEY, email TEXT NOT NULL, public_key BLOB NOT NULL, counter INTEGER NOT NULL, transports TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL, last_used_at INTEGER);
CREATE TABLE IF NOT EXISTS cp_tokens (
  hash TEXT PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES cp_workspaces(id), name TEXT NOT NULL,
  created_at INTEGER NOT NULL, revoked_at INTEGER, last_used_at INTEGER,
  -- What it may do (read, edit, send). NULL: a device of its owner's, which can do what they can, and is locked out when they are.
  scopes TEXT);
CREATE TABLE IF NOT EXISTS cp_hosts (hostname TEXT PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES cp_workspaces(id));
-- A private link mailed to the operators to decide one request. Single use, hashed, expires.
CREATE TABLE IF NOT EXISTS cp_decisions (hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES cp_accounts(id), expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cp_audit (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, workspace_id INTEGER, detail TEXT NOT NULL DEFAULT '');
`;

export function cpKey(master: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), 'shoutfetti/managed/v1/controlplane/database', 32));
}

export function openCpDb(root: string, master: Buffer): DB {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const path = join(root, CP_DB_FILE);
  const db = new DB(path, cpKey(master));
  db.check();
  db.exec('PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; PRAGMA busy_timeout = 5000; PRAGMA temp_store = MEMORY; PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  // Texting is available to every workspace (it runs on the customer's own phone or carrier account); this is the operator's kill switch.
  // (The older `texting` column, an opt-in flag, is no longer read.)
  if (!db.prepare("SELECT 1 FROM pragma_table_info('cp_workspaces') WHERE name = 'texting'").get()) db.exec('ALTER TABLE cp_workspaces ADD COLUMN texting INTEGER NOT NULL DEFAULT 0');
  if (!db.prepare("SELECT 1 FROM pragma_table_info('cp_workspaces') WHERE name = 'texting_off'").get()) db.exec('ALTER TABLE cp_workspaces ADD COLUMN texting_off INTEGER NOT NULL DEFAULT 0');
  // The key that opens a workspace for work that runs by itself. Only where its owner chose that, and gone when they take it back.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('cp_workspaces') WHERE name = 'service_key'").get()) db.exec('ALTER TABLE cp_workspaces ADD COLUMN service_key TEXT');
  if (!db.prepare("SELECT 1 FROM pragma_table_info('cp_tokens') WHERE name = 'scopes'").get()) db.exec('ALTER TABLE cp_tokens ADD COLUMN scopes TEXT');
  // When a token stops working. NULL: no end, as for every token made before there was a choice.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('cp_tokens') WHERE name = 'expires_at'").get()) db.exec('ALTER TABLE cp_tokens ADD COLUMN expires_at INTEGER');
  // When an operator's session passed the passkey step. Without it the session opens nothing but that step.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('cp_sessions') WHERE name = 'passkey_at'").get()) db.exec('ALTER TABLE cp_sessions ADD COLUMN passkey_at INTEGER');
  // The licensing service's account for this customer, the last status it reported, and when we last asked. No payment details.
  for (const [col, def] of [['approval', "TEXT NOT NULL DEFAULT 'approved'"], ['lic_id', 'TEXT'], ['lic_status', 'TEXT'], ['lic_checked_at', 'INTEGER'], ['lic_paused', 'INTEGER NOT NULL DEFAULT 0'], ['lic_plan', 'TEXT'], ['lic_source', 'TEXT'], ['lic_period_end', 'INTEGER'], ['lic_period', 'TEXT'], ['lic_cancelling', 'INTEGER NOT NULL DEFAULT 0'], ['lic_manage_url', 'TEXT']] as const) {
    if (!db.prepare("SELECT 1 FROM pragma_table_info('cp_accounts') WHERE name = ?").get(col)) db.exec(`ALTER TABLE cp_accounts ADD COLUMN ${col} ${def}`);
  }
  chmodSync(path, 0o600);
  return db;
}

export interface Workspace { id: number; accountId: number; name: string; status: 'active' | 'suspended' | 'deleted'; createdAt: number; nextDue: number | null; lastSeen: number | null; texting: boolean }
export interface Account { id: number; email: string; createdAt: number; language: string }

export const workspaceOf = (r: Record<string, unknown>): Workspace => ({
  id: Number(r.id), accountId: Number(r.account_id), name: String(r.name), status: r.status as Workspace['status'],
  createdAt: Number(r.created_at), nextDue: r.next_due === null ? null : Number(r.next_due), lastSeen: r.last_seen === null ? null : Number(r.last_seen), texting: Number(r.texting_off) !== 1,
});

export function audit(db: DB, actor: string, action: string, workspaceId: number | null, detail = ''): void {
  db.prepare('INSERT INTO cp_audit (at, actor, action, workspace_id, detail) VALUES (?, ?, ?, ?, ?)').run(Date.now(), actor, action, workspaceId, detail.slice(0, 300));
}
