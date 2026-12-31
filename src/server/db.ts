import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';

type Value = null | number | bigint | string | Uint8Array;
export type Row = Record<string, Value>;
export interface Statement {
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: unknown[]): Row | undefined;
  all(...params: unknown[]): Row[];
}

/**
 * The database. SQLite with the page cipher built in (SQLite3 Multiple Ciphers, ChaCha20-Poly1305 on every page), so the file, its
 * write-ahead log and its journal are encrypted as a whole and queries and search work as they always did. Without a key it is a plain
 * database, which is only how an install that has not been protected yet runs.
 */
/**
 * What a workspace is allowed to use, decided by whoever opens its database (never by the workspace's own data or requests).
 * Self-hosted installs allow everything. A managed workspace starts with texting off: see docs/MANAGED-TEXTING-POLICY.md.
 */
export interface Policy {
  texting: boolean;
}
export const SELF_MANAGED_POLICY: Policy = Object.freeze({ texting: true });

export class DB {
  readonly #raw: Database.Database;
  /**
   * The workspace every query made through this handle belongs to. Self-hosted installs always have workspace 1. A handle for another
   * workspace comes from `forWorkspace`, so the workspace travels with the connection into every function instead of being a global.
   */
  readonly workspace: number;
  readonly policy: Policy;
  readonly #owner: boolean;
  constructor(path: string, key: Buffer | null = null, readonly = false, shared?: { raw: Database.Database; workspace: number; policy: Policy }) {
    this.policy = shared?.policy ?? SELF_MANAGED_POLICY;
    if (shared) {
      this.#raw = shared.raw;
      this.workspace = shared.workspace;
      this.#owner = false;
    } else {
      this.#raw = new Database(path, { readonly });
      this.workspace = 1;
      this.#owner = true;
      if (key) {
        this.#raw.pragma("cipher = 'chacha20'");
        this.#raw.pragma(`key = "x'${key.toString('hex')}'"`);
      }
    }
  }
  /** The same connection, seen as another workspace. Closing the view leaves the connection open. */
  forWorkspace(id: number, policy: Policy = this.policy): DB {
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('A workspace id is a positive whole number.');
    return new DB('', null, false, { raw: this.#raw, workspace: id, policy: Object.freeze({ ...policy }) });
  }
  /** The same connection and workspace under a stricter or looser policy. Only the code that opens a workspace should call this. */
  withPolicy(policy: Policy): DB {
    return this.forWorkspace(this.workspace, policy);
  }
  /** Fails here, rather than later in some query, when the key is wrong or the file is not a database. */
  check(): void {
    this.#raw.prepare('SELECT count(*) FROM sqlite_master').get();
  }
  exec(sql: string): void {
    this.#raw.exec(sql);
  }
  prepare(sql: string): Statement {
    const statement = this.#raw.prepare(sql);
    const bind = (params: unknown[]) => params.map((p) => (p instanceof Uint8Array && !Buffer.isBuffer(p) ? Buffer.from(p.buffer, p.byteOffset, p.byteLength) : p));
    const returns = statement.reader;
    return {
      run: (...params) => statement.run(...bind(params)),
      get: (...params) => (returns ? (statement.get(...bind(params)) as Row | undefined) : undefined),
      all: (...params) => (returns ? (statement.all(...bind(params)) as Row[]) : []),
    };
  }
  close(): void {
    if (this.#owner) this.#raw.close();
  }
  get open(): boolean {
    return this.#raw.open;
  }
}

const MIGRATIONS = [
  `
  CREATE TABLE workspaces (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
  INSERT INTO workspaces (id, name) VALUES (1, 'My business');

  CREATE TABLE settings (
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
    key TEXT NOT NULL, value TEXT NOT NULL,
    PRIMARY KEY (workspace_id, key)
  );

  CREATE TABLE contacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
    first_name TEXT NOT NULL DEFAULT '', last_name TEXT NOT NULL DEFAULT '',
    preferred_name TEXT NOT NULL DEFAULT '',
    phone TEXT, email TEXT,
    birth_month INTEGER, birth_day INTEGER, birth_year INTEGER,
    street TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '',
    region TEXT NOT NULL DEFAULT '', postal_code TEXT NOT NULL DEFAULT '',
    skin_type TEXT NOT NULL DEFAULT '', shade TEXT NOT NULL DEFAULT '',
    favorite_products TEXT NOT NULL DEFAULT '', last_order TEXT NOT NULL DEFAULT '',
    reorder_date TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]', custom TEXT NOT NULL DEFAULT '{}',
    sms_status TEXT NOT NULL DEFAULT 'unknown'
      CHECK (sms_status IN ('unknown','pending','opted_in','opted_out','undeliverable')),
    email_status TEXT NOT NULL DEFAULT 'unknown'
      CHECK (email_status IN ('unknown','pending','opted_in','opted_out','undeliverable')),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX contacts_phone ON contacts(workspace_id, phone) WHERE phone IS NOT NULL;
  CREATE INDEX contacts_email ON contacts(workspace_id, email);

  CREATE TABLE consent_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    channel TEXT NOT NULL CHECK (channel IN ('sms','email')),
    status TEXT NOT NULL, address TEXT, source TEXT NOT NULL,
    wording TEXT NOT NULL DEFAULT '', evidence TEXT NOT NULL DEFAULT '',
    actor TEXT NOT NULL, at TEXT NOT NULL
  );
  CREATE TRIGGER consent_events_append_only BEFORE UPDATE ON consent_events
  BEGIN SELECT RAISE(ABORT, 'consent history cannot be edited'); END;

  -- Outlives the contact, so a deleted and re-imported person stays opted out.
  CREATE TABLE suppressions (
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
    channel TEXT NOT NULL CHECK (channel IN ('sms','email')),
    address TEXT NOT NULL, at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, channel, address)
  );

  CREATE TABLE campaigns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
    name TEXT NOT NULL, parts TEXT NOT NULL, audience TEXT NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL
  );
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    body TEXT NOT NULL, segments INTEGER NOT NULL, status TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    UNIQUE (run_id, contact_id)
  );

  -- A previewed change waiting for confirmation.
  CREATE TABLE plans (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL,
    digest TEXT NOT NULL, actor TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE TABLE audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL,
    actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE passkeys (
    id TEXT PRIMARY KEY, public_key BLOB NOT NULL, counter INTEGER NOT NULL,
    transports TEXT NOT NULL DEFAULT '[]', label TEXT NOT NULL,
    created_at TEXT NOT NULL, last_used_at TEXT
  );
  CREATE TABLE sessions (
    hash TEXT PRIMARY KEY, passkey_id TEXT REFERENCES passkeys(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE TABLE challenges (
    id TEXT PRIMARY KEY, challenge TEXT NOT NULL, kind TEXT NOT NULL,
    grant_hash TEXT, expires_at INTEGER NOT NULL
  );
  CREATE TABLE one_time_codes (hash TEXT PRIMARY KEY, kind TEXT NOT NULL);
  CREATE TABLE api_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    scopes TEXT NOT NULL, created_at TEXT NOT NULL, expires_at INTEGER NOT NULL,
    last_used_at TEXT, revoked_at TEXT
  );
  `,
  // 2: flyers
  `
  CREATE TABLE media (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
    kind TEXT NOT NULL CHECK (kind IN ('photo','font')),
    name TEXT NOT NULL, data BLOB NOT NULL, sha TEXT NOT NULL,
    width INTEGER, height INTEGER, created_at TEXT NOT NULL
  );
  CREATE TABLE flyers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
    name TEXT NOT NULL, doc TEXT NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  ALTER TABLE campaigns ADD COLUMN flyer_id INTEGER REFERENCES flyers(id) ON DELETE RESTRICT;
  ALTER TABLE runs ADD COLUMN flyer_name TEXT NOT NULL DEFAULT '';
  `,
  // 3: texting
  `
  -- Kept apart from "settings" so credentials can never be returned with ordinary settings.
  CREATE TABLE texting (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  ALTER TABLE contacts ADD COLUMN sms_hold TEXT NOT NULL DEFAULT '';
  ALTER TABLE campaigns ADD COLUMN direct_number INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN state TEXT NOT NULL DEFAULT 'done';
  ALTER TABLE runs ADD COLUMN note TEXT NOT NULL DEFAULT '';
  ALTER TABLE runs ADD COLUMN next_at INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN wave_size INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN wave_gap_minutes INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN wave_sent INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN flyer_doc TEXT NOT NULL DEFAULT '';

  CREATE TABLE outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('campaign','confirm','reply','stop_reply','forward','test')),
    run_id INTEGER REFERENCES runs(id) ON DELETE CASCADE,
    campaign_id INTEGER REFERENCES campaigns(id) ON DELETE CASCADE,
    contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
    to_phone TEXT NOT NULL, body TEXT NOT NULL,
    flyer_values TEXT NOT NULL DEFAULT '{}',
    attachments TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL CHECK (status IN
      ('queued','sending','sent','delivered','undelivered','failed','skipped','cancelled','unknown')),
    reason TEXT NOT NULL DEFAULT '', sid TEXT UNIQUE,
    queued_at INTEGER NOT NULL, not_before INTEGER NOT NULL DEFAULT 0, attempted_at INTEGER
  );
  -- At most one live copy of a message per person, whatever restarts or retries happen.
  CREATE UNIQUE INDEX outbox_once ON outbox(campaign_id, contact_id)
    WHERE kind = 'campaign' AND status NOT IN ('skipped','cancelled','failed');
  CREATE INDEX outbox_status ON outbox(status, not_before);

  CREATE TABLE inbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_phone TEXT NOT NULL, contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
    body TEXT NOT NULL, pictures INTEGER NOT NULL DEFAULT 0, keyword TEXT NOT NULL DEFAULT '',
    flagged INTEGER NOT NULL DEFAULT 0, read INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL
  );
  CREATE TABLE inbox_media (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    inbox_id INTEGER NOT NULL REFERENCES inbox(id) ON DELETE CASCADE,
    type TEXT NOT NULL, data BLOB NOT NULL
  );
  -- Remembered even if the message itself is deleted, so nothing is handled twice.
  CREATE TABLE seen_inbound (sid TEXT PRIMARY KEY, at INTEGER NOT NULL);

  -- Someone has asked to subscribe and has not yet replied YES.
  CREATE TABLE signups (
    phone TEXT PRIMARY KEY, source TEXT NOT NULL, wording TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '{}', at INTEGER NOT NULL
  );
  CREATE TABLE signup_attempts (phone TEXT NOT NULL, at INTEGER NOT NULL);

  -- Pictures Twilio may fetch for a short time, by an address nobody can guess.
  CREATE TABLE public_media (
    token TEXT PRIMARY KEY, type TEXT NOT NULL, data BLOB NOT NULL, sha TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
  `,
  // 4: email
  `
  CREATE TABLE email (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  ALTER TABLE contacts ADD COLUMN email_hold TEXT NOT NULL DEFAULT '';
  ALTER TABLE campaigns ADD COLUMN channel TEXT NOT NULL DEFAULT 'sms' CHECK (channel IN ('sms','email'));
  ALTER TABLE campaigns ADD COLUMN subject TEXT NOT NULL DEFAULT '[]';

  CREATE TABLE email_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('campaign','confirm','test')),
    run_id INTEGER REFERENCES runs(id) ON DELETE CASCADE,
    campaign_id INTEGER REFERENCES campaigns(id) ON DELETE CASCADE,
    contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
    to_email TEXT NOT NULL,
    -- Travels in a header, so bounce reports can be matched to something really sent.
    ref TEXT NOT NULL UNIQUE,
    subject TEXT NOT NULL, body TEXT NOT NULL, flyer_values TEXT NOT NULL DEFAULT '{}',
    -- Only test messages carry their own flyer; campaign messages use their send's copy.
    flyer_doc TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN
      ('queued','sending','sent','bounced','failed','skipped','cancelled','unknown')),
    reason TEXT NOT NULL DEFAULT '', tries INTEGER NOT NULL DEFAULT 0,
    queued_at INTEGER NOT NULL, not_before INTEGER NOT NULL DEFAULT 0, attempted_at INTEGER
  );
  CREATE UNIQUE INDEX email_once ON email_outbox(campaign_id, contact_id)
    WHERE kind = 'campaign' AND status NOT IN ('skipped','cancelled','failed');
  CREATE INDEX email_status ON email_outbox(status, not_before);

  CREATE TABLE email_signups (
    email TEXT PRIMARY KEY, wording TEXT NOT NULL, details TEXT NOT NULL DEFAULT '{}', at INTEGER NOT NULL
  );
  CREATE TABLE email_signup_attempts (email TEXT NOT NULL, at INTEGER NOT NULL);
  -- Ties the text and email halves of one sign-up form together once each is proven.
  CREATE TABLE signup_links (submission TEXT PRIMARY KEY, contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE);
  -- Addresses that permanently reject mail.
  CREATE TABLE email_bounces (address TEXT PRIMARY KEY, detail TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE email_notices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    address TEXT NOT NULL, contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, detail TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL
  );
  -- Reports already handled, so a repeat has no effect.
  CREATE TABLE seen_mail (key TEXT PRIMARY KEY, at INTEGER NOT NULL);
  `,
  // 5: languages
  `
  -- Empty means the business's default language for customers.
  ALTER TABLE contacts ADD COLUMN language TEXT NOT NULL DEFAULT '';
  -- What an automatic reply was about, so it is not repeated whatever language it was in.
  ALTER TABLE outbox ADD COLUMN topic TEXT NOT NULL DEFAULT '';
  `,
  // 6: social posts
  `
  CREATE TABLE social (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  -- The files are kept on disk, not in the database: videos can be very large.
  CREATE TABLE social_media (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL, file TEXT NOT NULL UNIQUE, mime TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('image','gif','video')),
    size INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
    duration REAL, sha TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL
  );
  CREATE TABLE social_posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
    content TEXT NOT NULL, media TEXT NOT NULL, destinations TEXT NOT NULL,
    scheduled_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN
      ('draft','queued','uploading','sending','scheduled','published','partial','failed','cancelled','unknown','held')),
    remote_ids TEXT NOT NULL DEFAULT '[]', references_ TEXT NOT NULL DEFAULT '[]',
    results TEXT NOT NULL DEFAULT '{}', note TEXT NOT NULL DEFAULT '',
    row_key TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, not_before INTEGER NOT NULL DEFAULT 0,
    check_at INTEGER NOT NULL DEFAULT 0, actor TEXT NOT NULL, created_at TEXT NOT NULL
  );
  -- The same post cannot be waiting or scheduled twice, however often a file is run.
  CREATE UNIQUE INDEX social_once ON social_posts(row_key) WHERE state NOT IN ('draft','failed','cancelled');
  `,
  // 7: changing a post SmartPost already has
  `
  -- The SmartPost post a waiting change is for. Empty for a new post.
  ALTER TABLE social_posts ADD COLUMN replaces INTEGER;
  `,
  // 8: sending from the Cloudflare Worker while this computer is off
  `
  -- '' sent from this computer. 'pending': waiting to be handed to the Worker. 'active': the Worker has it.
  ALTER TABLE runs ADD COLUMN cloud TEXT NOT NULL DEFAULT '';
  -- The last outbox id already staged on the Worker, so a restart carries on where it stopped.
  ALTER TABLE runs ADD COLUMN cloud_cursor INTEGER NOT NULL DEFAULT 0;
  -- The state last told to the Worker (pause, resume, cancel), to know what still needs saying.
  ALTER TABLE runs ADD COLUMN cloud_pushed TEXT NOT NULL DEFAULT '';
  `,
  // 9: repeating sends
  `
  -- A message that goes out again on a schedule: every month or week, or around a holiday or a date.
  CREATE TABLE schedules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
    -- The message to repeat. Each time, a fresh copy of it is sent, because one message goes to a person only once.
    campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    rule TEXT NOT NULL,
    -- '' for the message's own audience; 'this' or 'next' to send to people whose birthday is in that month.
    birthdays TEXT NOT NULL DEFAULT '',
    -- After this moment it stops repeating. 0 means never.
    ends_at INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    next_at INTEGER NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  -- Every time one came due, so nothing is sent twice however often the app restarts.
  CREATE TABLE schedule_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    schedule_id INTEGER NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
    due_at INTEGER NOT NULL, at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('sending','sent','skipped')),
    note TEXT NOT NULL DEFAULT '', run_id INTEGER, queued INTEGER NOT NULL DEFAULT 0,
    UNIQUE (schedule_id, due_at)
  );
  -- The copies a schedule makes are listed under the schedule, not among the messages.
  ALTER TABLE campaigns ADD COLUMN schedule_id INTEGER;
  `,
  // 10: posting straight to Facebook and Instagram, without SmartPost
  `
  -- Who publishes a post: 'smartpost' (SmartPost holds and publishes it) or 'direct' (Shoutfetti, through Meta).
  ALTER TABLE social_posts ADD COLUMN source TEXT NOT NULL DEFAULT 'smartpost';
  -- One row for each account in a direct post, so each can succeed or fail on its own.
  CREATE TABLE social_direct (
    post_id INTEGER NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL,
    -- pending: not started. scheduled: Facebook holds it for its time. ready: Instagram has the pictures, waiting for its time.
    -- publishing: asked to publish and no answer yet (never repeated). published, failed.
    state TEXT NOT NULL CHECK (state IN ('pending','scheduled','ready','publishing','published','failed')),
    -- The post on Facebook, or the Instagram media made ready for publishing.
    remote_id TEXT NOT NULL DEFAULT '',
    container TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '',
    tries INTEGER NOT NULL DEFAULT 0,
    -- When this account's post needs looking at next.
    due_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (post_id, account_id)
  );
  `,
  // 11: short links
  `
  -- Links on this business's own address that go to a long one, so texts and posts stay short. Counted when followed.
  CREATE TABLE short_links (
    code TEXT PRIMARY KEY, url TEXT NOT NULL UNIQUE, label TEXT NOT NULL DEFAULT '',
    clicks INTEGER NOT NULL DEFAULT 0, last_click TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
  );
  -- A text message can have its links shortened as it is made, so the preview shows what will really be sent.
  ALTER TABLE campaigns ADD COLUMN shorten_links INTEGER NOT NULL DEFAULT 0;
  `,
  // 12: live chat
  `
  -- One row for each website that shows the chat. The public key is not secret: it is in the page. What it allows is limited
  -- to the listed addresses (origins) and to starting and continuing a conversation.
  CREATE TABLE chat_sites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL, key TEXT NOT NULL UNIQUE, origins TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL DEFAULT 1,
    -- Conversations with no message for this many days are deleted. 0 keeps them until the owner deletes them.
    retain_days INTEGER NOT NULL DEFAULT 90,
    created_at TEXT NOT NULL
  );
  CREATE TABLE chat_conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    site_id INTEGER NOT NULL REFERENCES chat_sites(id) ON DELETE CASCADE,
    -- Only a hash: the visitor's browser keeps the secret that lets it carry on the conversation.
    secret_hash TEXT NOT NULL,
    -- 'chat': started while the owner was there. 'message': left while they were away.
    kind TEXT NOT NULL CHECK (kind IN ('chat','message')),
    name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
    contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
    page TEXT NOT NULL DEFAULT '', language TEXT NOT NULL DEFAULT 'en',
    ip_hash TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
    unread INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, last_at INTEGER NOT NULL
  );
  CREATE INDEX chat_conversations_last ON chat_conversations(last_at);
  CREATE TABLE chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
    sender TEXT NOT NULL CHECK (sender IN ('visitor','owner')),
    body TEXT NOT NULL, at INTEGER NOT NULL
  );
  CREATE INDEX chat_messages_conversation ON chat_messages(conversation_id, id);
  -- Things to refuse: a visitor (hash of their address), an email address or its domain, or a word in a message.
  CREATE TABLE chat_blocks (
    kind TEXT NOT NULL CHECK (kind IN ('visitor','email','word')),
    value TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', at TEXT NOT NULL,
    PRIMARY KEY (kind, value)
  );
  CREATE TABLE chat_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  `
  -- Secrets that used to be files beside the database (secrets.key, edge.key). Kept here so they sit inside the encrypted file.
  CREATE TABLE vault_secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  `
  -- Hosted edition: which scheduled posts are sealed in the send queue (so they go out while this workspace is locked), and the
  -- encrypted copies of their files. box_key opens the sign-ins that come back in an answer; seq is the last answer taken in.
  CREATE TABLE send_sealed (
    post_id INTEGER PRIMARY KEY, envelope TEXT NOT NULL, fingerprint TEXT NOT NULL, prints TEXT NOT NULL,
    box_key TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0, sealed_at INTEGER NOT NULL
  );
  CREATE TABLE send_media (sha TEXT PRIMARY KEY, blob TEXT NOT NULL, key TEXT NOT NULL);
  `,
  // 15: release campaigns
  `
  -- The posts for one release of an app. They are not calendar drafts, so nothing that schedules drafts by itself can touch them.
  CREATE TABLE social_releases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
    app TEXT NOT NULL, version TEXT NOT NULL,
    -- waiting: for a person's yes. approved: posts go out as stores have the version. done, cancelled.
    state TEXT NOT NULL CHECK (state IN ('waiting','approved','done','cancelled')),
    body TEXT NOT NULL,
    -- What the yes was given to. Anything different needs a new one.
    approved_digest TEXT NOT NULL DEFAULT '',
    -- When each platform was first seen to have the version, and what became of each post.
    live TEXT NOT NULL DEFAULT '{}', made TEXT NOT NULL DEFAULT '{}',
    note TEXT NOT NULL DEFAULT '', check_at INTEGER NOT NULL DEFAULT 0,
    actor TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX social_releases_once ON social_releases(workspace_id, app, version) WHERE state IN ('waiting','approved');
  `,
];

export const DB_FILE = 'shoutfetti.db';
/** How many schema versions this app knows. A database from a newer one cannot be read. */
export const MIGRATIONS_COUNT = MIGRATIONS.length;

/**
 * Opens (and brings up to date) the database in a folder. `key` is the database key from the vault; with it the file is encrypted,
 * without it the file is plain. Temporary tables and sort spill stay in memory, so nothing readable is ever written beside the file.
 */
export function openDb(dataDir: string | ':memory:', upTo = MIGRATIONS.length, key: Buffer | null = null, file = DB_FILE): DB {
  let path = ':memory:';
  if (dataDir !== ':memory:') {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    path = join(dataDir, file);
  }
  const db = new DB(path, key);
  try {
    db.check();
  } catch (error) {
    db.close();
    throw error;
  }
  db.exec('PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; PRAGMA busy_timeout = 5000; PRAGMA temp_store = MEMORY;');
  if (path !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
    chmodSync(path, 0o600);
  }
  migrate(db, upTo);
  return db;
}

function migrate(db: DB, upTo: number): void {
  const version = Number(db.prepare('PRAGMA user_version').get()!.user_version);
  if (version > MIGRATIONS.length) {
    throw new Error('This database was made by a newer version of Shoutfetti. Update before opening it.');
  }
  for (let i = version; i < upTo; i++) {
    transaction(db, () => {
      db.exec(MIGRATIONS[i]!);
      db.exec(`PRAGMA user_version = ${i + 1}`);
    });
  }
}

const flat = (sql: unknown) => String(sql ?? '').replace(/\s+/g, ' ').trim();
let ownTriggers: Set<string> | null = null;

/**
 * Whether a database that came from somewhere else holds anything that acts by itself: a trigger this app did not write, a view, or a
 * virtual table. A trigger runs inside our own statements, so it could undo whatever is cleared or checked. Ask before anything else is
 * done to the file, upgrading it included.
 */
export function actsByItself(db: DB): boolean {
  if (!ownTriggers) {
    const fresh = openDb(':memory:');
    ownTriggers = new Set(fresh.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").all().map((r) => `${r.name} ${flat(r.sql)}`));
    fresh.close();
  }
  return db.prepare('SELECT type, name, sql FROM sqlite_master').all().some((r) =>
    (r.type === 'trigger' ? !ownTriggers!.has(`${r.name} ${flat(r.sql)}`) : r.type !== 'table' && r.type !== 'index')
    || (r.type === 'table' && !/^CREATE TABLE\b/i.test(flat(r.sql))));
}

/**
 * Makes sure a workspace row exists and returns a handle for it. The managed edition gives every workspace its own database file, where this is
 * the only workspace; a shared file (tests, or a future pooled mode) can hold several, and the handle keeps each one to its own rows.
 */
export function createWorkspace(db: DB, id: number, name: string, policy: Policy = db.policy): DB {
  const handle = db.forWorkspace(id, policy);
  db.prepare('INSERT OR IGNORE INTO workspaces (id, name) VALUES (?, ?)').run(id, name.slice(0, 80));
  return handle;
}

export function transaction<T>(db: DB, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function now(): string {
  return new Date().toISOString();
}

export function audit(db: DB, actor: string, action: string, detail = ''): void {
  db.prepare('INSERT INTO audit (at, actor, action, detail) VALUES (?, ?, ?, ?)').run(now(), actor, action, detail);
}
