// Control-plane settings, all from the environment so the same container runs on a NAS or a cloud host.
import { checkLicenceAddress } from './licensing.ts';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseMasterKey } from '../keys.ts';

export interface CpConfig {
  /** The public https address people type. Cookies and the proxy's Host header use it. */
  origin: string;
  host: string;
  port: number;
  root: string;
  master: Buffer;
  /** open: anyone may sign up. approval: anyone may ask, nothing works until an operator approves. closed: only existing accounts can sign in. */
  signup: 'open' | 'approval' | 'closed';
  /** A plan key every new workspace is comped onto until billing exists. null: a new workspace waits for the operator to comp it. */
  defaultPlan: string | null;
  /** Operator email addresses (lowercase). Empty means the admin view is off. */
  operators: string[];
  /** Print a new operator setup code at start (SHOUTFETTI_CP_OPERATOR_CODE=1), for an operator who lost their passkey. */
  operatorCode: boolean;
  /**
   * Who may choose "keeps working while locked" (the service then holds a key that opens their workspace): the operators' own accounts,
   * unless SHOUTFETTI_CP_KEEP_OPEN names others (addresses, or `off`). The terms promise everyone else that no such key exists.
   */
  keepOpen: string[];
  /** Until a real sender is set: log sign-in links for operators only (never customers') so the owner can get in. */
  mailStub: boolean;
  smtp: { host: string; port: number; security: 'tls' | 'starttls' | 'none'; username: string; password: string; from: string } | null;
  idleMs: number;
  /** Where decrypted scratch copies live: a tmpfs mount in a container. */
  scratchBase: string | null;
  /** The folder holding the built public marketing site, or null for none. */
  siteDir: string | null;
  /** The folder of root-only secret files holding the service's own developer apps (`shared_<network>`), or null for none. */
  sharedAppsDir: string | null;
  /** Whether customers may start checkout and open the portal (SHOUTFETTI_CP_BILLING_OPEN=1). Off until the owner has set up the payment provider's test mode at the licensing service. */
  billingOpen: boolean;
  /** Whether the cheaper own-keys plan can be assigned (SHOUTFETTI_CP_OWN_KEYS=1). Off. */
  ownKeys: boolean;
  /** The licensing service's origin (SHOUTFETTI_CP_LICENCE_URL), where the payment provider's webhook is forwarded. Null when unset. */
  licenceUrl: string | null;
  /** The margin level every plan must clear (a share of the price, 0.3 = 30%). */
  minMargin: number;
  /** Whole-service ceilings for the shared apps. */
  caps: { perDay: Partial<Record<string, number>>; perMonth: Partial<Record<string, number>> };
  /** The PUBLIC half of the send key. With it, scheduled posts go out through the send worker while a workspace is locked. Null: they wait for an unlock. */
  sendKey: Buffer | null;
  /** The key the send worker proves itself with when a post goes through one of the service's own developer apps. */
  workerKey: Buffer | null;
  /** How a workspace process is started. Overridden in tests. */
  workerCommand: string[];
}

/** A 32-byte key in base64, from a file or given outright. Null when neither is set or the file is empty or absent. */
function keyFile(file: string | undefined, value: string | undefined): Buffer | null {
  let text = value ?? '';
  if (file) {
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      text = '';
    }
  }
  if (!text.trim()) return null;
  const key = Buffer.from(text.trim(), 'base64');
  if (key.length !== 32) throw new Error(`${file ?? 'The send key'} is not a 32-byte key in base64.`);
  return key;
}

const emailOk = (value: string) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value);

export function loadCpConfig(env: NodeJS.ProcessEnv = process.env): CpConfig {
  const url = new URL(env.SHOUTFETTI_CP_ORIGIN || '');
  // Workspaces refuse any other plain-http address (their browser crypto and passkeys need a secure origin), so refuse it here, loudly, rather than let every workspace die at start.
  const local = url.hostname === 'localhost' || url.hostname.endsWith('.localhost');
  if (url.protocol !== 'https:' && !local) throw new Error('SHOUTFETTI_CP_ORIGIN must use https:// unless it is localhost. To rehearse on a server, use http://localhost:8800 and an SSH tunnel (ssh -N -L 8800:127.0.0.1:8800 <server>).');
  if (!env.SHOUTFETTI_MANAGED_ROOT) throw new Error('SHOUTFETTI_MANAGED_ROOT must name the folder that holds every workspace.');
  const signup = env.SHOUTFETTI_CP_SIGNUP === 'open' ? 'open' : env.SHOUTFETTI_CP_SIGNUP === 'approval' ? 'approval' : 'closed';
  const smtpHost = env.SHOUTFETTI_CP_SMTP_HOST;
  const from = env.SHOUTFETTI_CP_MAIL_FROM ?? '';
  if (smtpHost && !emailOk(from)) throw new Error('SHOUTFETTI_CP_MAIL_FROM must be an email address when SMTP is set.');
  const security = env.SHOUTFETTI_CP_SMTP_SECURITY ?? 'starttls';
  if (!['tls', 'starttls', 'none'].includes(security)) throw new Error('SHOUTFETTI_CP_SMTP_SECURITY must be tls, starttls or none.');
  return {
    origin: url.origin,
    host: env.SHOUTFETTI_CP_HOST || '127.0.0.1',
    port: Number(env.SHOUTFETTI_CP_PORT || 8800),
    root: resolve(env.SHOUTFETTI_MANAGED_ROOT),
    // A file (0600, outside the data folder, mounted read-only) keeps the key out of `docker inspect` and the environment.
    master: parseMasterKey(env.SHOUTFETTI_MANAGED_MASTER_KEY_FILE ? readFileSync(env.SHOUTFETTI_MANAGED_MASTER_KEY_FILE, 'utf8') : env.SHOUTFETTI_MANAGED_MASTER_KEY),
    signup,
    defaultPlan: env.SHOUTFETTI_CP_DEFAULT_PLAN || null,
    operators: (env.SHOUTFETTI_CP_OPERATORS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(emailOk),
    operatorCode: env.SHOUTFETTI_CP_OPERATOR_CODE === '1',
    keepOpen: (env.SHOUTFETTI_CP_KEEP_OPEN || env.SHOUTFETTI_CP_OPERATORS || '').split(',').map((e) => e.trim().toLowerCase()).filter(emailOk),
    mailStub: env.SHOUTFETTI_CP_MAIL_STUB === 'log',
    smtp: smtpHost
      ? {
          host: smtpHost, port: Number(env.SHOUTFETTI_CP_SMTP_PORT || 587), security: security as 'tls' | 'starttls' | 'none',
          username: env.SHOUTFETTI_CP_SMTP_USER ?? '', password: env.SHOUTFETTI_CP_SMTP_PASSWORD ?? '', from,
        }
      : null,
    idleMs: Math.max(60_000, Number(env.SHOUTFETTI_CP_IDLE_MINUTES || 20) * 60_000),
    scratchBase: env.SHOUTFETTI_CP_SCRATCH || null,
    siteDir: env.SHOUTFETTI_CP_SITE_DIR === undefined ? resolve(import.meta.dirname, '../../../../public-site') : env.SHOUTFETTI_CP_SITE_DIR || null,
    sharedAppsDir: env.SHOUTFETTI_CP_SHARED_DIR === undefined ? '/run/secrets' : env.SHOUTFETTI_CP_SHARED_DIR || null,
    sendKey: keyFile(env.SHOUTFETTI_SEND_PUBLIC_KEY_FILE, env.SHOUTFETTI_SEND_PUBLIC_KEY),
    workerKey: keyFile(env.SHOUTFETTI_WORKER_KEY_FILE, undefined),
    billingOpen: env.SHOUTFETTI_CP_BILLING_OPEN === '1',
    ownKeys: env.SHOUTFETTI_CP_OWN_KEYS === '1',
    licenceUrl: env.SHOUTFETTI_CP_LICENCE_URL ? checkLicenceAddress(env.SHOUTFETTI_CP_LICENCE_URL) : null,
    minMargin: Math.min(0.9, Math.max(0, Number(env.SHOUTFETTI_CP_MIN_MARGIN || 0.3))),
    caps: {
      perDay: { youtube: Number(env.SHOUTFETTI_CP_CAP_YOUTUBE_PER_DAY || 90), x: Number(env.SHOUTFETTI_CP_CAP_X_PER_DAY || 270) },
      perMonth: { x: Number(env.SHOUTFETTI_CP_CAP_X_PER_MONTH || 3000) },
    },
    workerCommand: [process.execPath, '--disable-warning=ExperimentalWarning', resolve(import.meta.dirname, '../workspace-main.ts')],
  };
}
