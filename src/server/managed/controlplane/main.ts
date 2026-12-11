// The control plane's entry point. Started only when SHOUTFETTI_MODE=managed. It owns the master key; workspace processes never get it.
import { serve } from '@hono/node-server';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { licensingFromEnv } from './licensing.ts';
import { NoServerKeys } from '../keys.ts';
import { WorkspaceStore } from '../store.ts';
import { billingFromEnv } from './stripe.ts';
import { SharedApps } from './shared-apps.ts';
import { UsageMeter } from '../usage.ts';
import { createControlPlane } from './app.ts';
import { loadCpConfig } from './config.ts';
import { openCpDb } from './db.ts';
import { LogMailer, NoMailer, SmtpMailer } from './mail.ts';
import { WorkerPool } from './pool.ts';
import { ControlPlane } from './service.ts';

function folderBytes(dir: string): number {
  let total = 0;
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      total += entry.isDirectory() ? folderBytes(path) : statSync(path).size;
    }
  } catch { /* gone */ }
  return total;
}

export async function startControlPlane(env: NodeJS.ProcessEnv = process.env) {
  if (env.SHOUTFETTI_MODE !== 'managed') throw new Error('The control plane runs only with SHOUTFETTI_MODE=managed.');
  const config = loadCpConfig(env);
  const keys = new NoServerKeys();
  const store = new WorkspaceStore(config.root, keys);
  const db = openCpDb(config.root, config.master);
  const meter = new UsageMeter(db, undefined, undefined, config.minMargin);
  const shared = new SharedApps({ db, meter, dir: config.sharedAppsDir, caps: config.caps });
  const pool: WorkerPool = new WorkerPool(config, {
    publicOrigin: (id) => cp.publicOriginOf(id),
    texting: (id) => cp.textingOf(id),
    sharedApps: () => shared.publicIds(),
    due: (id, dueAt) => void db.prepare('UPDATE cp_workspaces SET next_due = ? WHERE id = ?').run(dueAt, id),
  });
  const cp: ControlPlane = new ControlPlane({ db, meter, config, store, pool, shared, billing: billingFromEnv(env), licensing: licensingFromEnv(env), mailer: config.smtp ? new SmtpMailer(config.smtp) : config.mailStub ? new LogMailer(config.operators) : new NoMailer() });
  const web = createControlPlane(cp);
  pool.startTimer();

  const tick = async () => {
    // A locked workspace cannot send, so nothing is woken for scheduled work; count storage from the disk so deletions give space back.
    for (const w of db.prepare("SELECT id FROM cp_workspaces WHERE status != 'deleted'").all()) meter.measure(Number(w.id), 'storageBytes', folderBytes(store.dirOf(Number(w.id))));
  };
  const timers = [setInterval(() => void tick().catch(() => undefined), 60_000), setInterval(() => void cp.syncLicences().catch(() => undefined), 15 * 60_000)];
  const server = serve({ fetch: web.fetch, port: config.port, hostname: config.host }, () => console.log(`Shoutfetti control plane at ${config.origin} (signup ${config.signup})`));
  const stop = async () => {
    for (const t of timers) clearInterval(t);
    server.close();
    await pool.stopAll();
    db.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop());
  process.on('SIGINT', () => void stop());
  return { cp, web, stop, server };
}

if (import.meta.url === `file://${process.argv[1]}`) await startControlPlane();
