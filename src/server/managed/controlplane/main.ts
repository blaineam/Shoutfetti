// The control plane's entry point. Started only when SHOUTFETTI_MODE=managed. It owns the master key; workspace processes never get it.
import { serve } from '@hono/node-server';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { LocalKeyService } from '../keys.ts';
import { WorkspaceStore } from '../store.ts';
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
  const keys = new LocalKeyService(config.master);
  const store = new WorkspaceStore(config.root, keys);
  const db = openCpDb(config.root, config.master);
  const meter = new UsageMeter(db);
  const pool: WorkerPool = new WorkerPool(config, keys, {
    publicOrigin: (id) => cp.publicOriginOf(id),
    texting: (id) => cp.textingOf(id),
    due: (id, dueAt) => void db.prepare('UPDATE cp_workspaces SET next_due = ? WHERE id = ?').run(dueAt, id),
  });
  const cp: ControlPlane = new ControlPlane({ db, meter, config, store, pool, mailer: config.smtp ? new SmtpMailer(config.smtp) : config.mailStub ? new LogMailer(config.operators) : new NoMailer() });
  const web = createControlPlane(cp);
  pool.startTimer();

  const tick = async () => {
    // Wake a stopped workspace whose scheduled work has come due; and count storage from the disk so deletions give space back.
    const due = db.prepare("SELECT id, name FROM cp_workspaces WHERE status = 'active' AND next_due IS NOT NULL AND next_due <= ?").all(Date.now());
    for (const w of due) if (!pool.isRunning(Number(w.id)) && meter.planOf(Number(w.id))) await pool.ensure(Number(w.id), String(w.name)).catch(() => undefined);
    for (const w of db.prepare("SELECT id FROM cp_workspaces WHERE status != 'deleted'").all()) meter.measure(Number(w.id), 'storageBytes', folderBytes(store.dirOf(Number(w.id))));
  };
  const timers = [setInterval(() => void tick().catch(() => undefined), 60_000)];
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
