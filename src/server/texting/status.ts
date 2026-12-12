// What stands between this installation and real texting, and the on/off switch.
import type { TextingStatus } from '../../shared/texting.ts';
import type { Config } from '../config.ts';
import { audit, type DB, transaction } from '../db.ts';
import { UserError } from '../normalize.ts';
import type { SecretBox } from '../secrets.ts';
import { footerProblem, getSettings } from '../settings.ts';
import { EDGE_LINKS, EDGE_TELNYX } from '../../shared/edge-version.ts';
import { phoneBlockers, phoneStatus } from './phone.ts';
import { businessNumber, read, savedCredentials, savedTelnyx, textingSettings, write } from './settings.ts';
import { isLive, type TextingContext, client } from './sender.ts';
import { msg } from '../../shared/i18n/core.ts';

export function blockers(db: DB, config: Config): string[] {
  const settings = textingSettings(db);
  const out: string[] = [];
  if (!db.policy.texting) out.push(msg('Texting was switched off for this workspace by the service operator. Contact them to ask why.'));
  const footer = footerProblem(getSettings(db));
  if (footer) out.push(footer);
  if (!settings.contactEmail) out.push(msg('Add a contact email for your terms and privacy pages.'));
  if (settings.sendVia === 'phone') {
    // The owner's own phone is the number: there is no separate cell to forward replies to.
    out.push(...phoneBlockers(db, config.publicOrigin));
    return out;
  }
  if (!settings.forwardTo) out.push(msg('Add your own cell number, for forwarded replies and tests.'));
  if (settings.sendVia === 'telnyx') {
    if (!savedTelnyx(db)) out.push(msg('Enter your Telnyx account details.'));
    else if (!read(db, 'verified', false)) out.push(msg('Test the Telnyx connection.'));
  } else if (!savedCredentials(db)) out.push(msg('Enter your Twilio account details.'));
  else if (!read(db, 'verified', false)) out.push(msg('Test the Twilio connection.'));
  if (!config.simulated && !config.publicOrigin.startsWith('https://')) {
    out.push(msg('Set up the public https address (your tunnel) so your texting service and customers can reach Shoutfetti.'));
  }
  return out;
}

export function textingStatus(db: DB, config: Config): TextingStatus {
  const saved = savedCredentials(db);
  const settings = textingSettings(db);
  const warnings: string[] = [];
  if (read(db, 'ownerStopped', false)) {
    warnings.push(msg('Your own cell texted STOP to the business number, so replies cannot be forwarded. Text JOIN from it.'));
  }
  if (settings.autoReply && !settings.directNumber) warnings.push(msg('The automatic reply is off until you add the number customers should use.'));
  const worker = read<number | null>(db, 'workerVersion', null);
  if (settings.sendVia === 'telnyx' && config.edge && worker !== null && worker < EDGE_TELNYX) {
    warnings.push(msg('Your Cloudflare Worker is too old to pass on Telnyx messages. Run npm run setup to update it.'));
  }
  if (config.edge && worker !== null && worker < EDGE_LINKS && Number(db.prepare('SELECT count(*) AS n FROM short_links').get()!.n) > 0) {
    warnings.push(msg('Your Cloudflare Worker is too old to serve short links while this computer is off. Run npm run setup to update it.'));
  }
  const unknown = Number(db.prepare("SELECT count(*) AS n FROM outbox WHERE status = 'unknown'").get()!.n);
  if (unknown) warnings.push(msg('{unknown} message(s) may or may not have been sent. Check them under History.', { unknown: unknown }));
  const failedForwards = Number(
    db.prepare("SELECT count(*) AS n FROM outbox WHERE kind = 'forward' AND status IN ('failed','undelivered') AND queued_at > ?")
      .get(Date.now() - 7 * 24 * 3600 * 1000)!.n,
  );
  if (failedForwards) warnings.push(msg('{failedForwards} forwarded reply(s) failed this week. Check the inbox below.', { failedForwards: failedForwards }));
  const cloudRuns = Number(db.prepare("SELECT count(*) AS n FROM runs WHERE cloud = 'active' AND state IN ('scheduled','sending','paused','held')").get()!.n);
  return {
    settings,
    phone: phoneStatus(db, config.publicOrigin),
    telnyx: { hasKey: Boolean(savedTelnyx(db)), number: savedTelnyx(db)?.number ?? '', publicKey: Boolean(savedTelnyx(db)?.publicKey), webhookUrl: `${config.publicOrigin}/hooks/telnyx` },
    cloud: { available: read(db, 'cloudAvailable', false), ready: read(db, 'cloudReady', false), problem: read(db, 'cloudProblem', ''), runs: cloudRuns },
    accountSid: saved?.accountSid ?? '', number: saved?.number ?? '', businessNumber: businessNumber(db), sender: saved && saved.sender !== saved.number ? saved.sender : '',
    hasToken: Boolean(saved), live: isLive(db), simulated: config.simulated, blockers: blockers(db, config), warnings,
    lastChecked: read<number | null>(db, 'checkedThrough', null), problem: read(db, 'problem', ''),
    webhookUrl: `${config.publicOrigin}/hooks/twilio/inbound`, statusUrl: `${config.publicOrigin}/hooks/twilio/status`,
    joinUrl: `${config.publicOrigin}/join`,
    waitingForYes: db.prepare('SELECT phone, source, at FROM signups ORDER BY at DESC LIMIT 50').all() as TextingStatus['waitingForYes'],
    unread: Number(db.prepare('SELECT count(*) AS n FROM inbox WHERE read = 0').get()!.n),
  };
}

export async function testConnection(ctx: TextingContext, actor: string): Promise<void> {
  const twilio = client(ctx);
  if (!twilio) throw new UserError(textingSettings(ctx.db).sendVia === 'telnyx' ? msg('Enter your Telnyx account details first.') : msg('Enter your Twilio account details first.'));
  try {
    await twilio.check();
    // Reading messages is what protects missed opt-outs, so it must work too (where the carrier allows it).
    if (twilio.history) await twilio.list({ To: twilio.number }, ctx.clock());
  } catch (error) {
    write(ctx.db, 'verified', false);
    throw new UserError((error as Error).message, 409);
  }
  write(ctx.db, 'verified', true);
  audit(ctx.db, actor, 'texting.verified');
}

/** Stops everything that is waiting, so nothing stale goes out when texting is switched on again. */
export function switchOff(db: DB, reason: string): void {
  write(db, 'live', false);
  db.exec("UPDATE runs SET state = 'paused', note = 'Real texting was switched off.' WHERE kind = 'live' AND state IN ('scheduled','sending','held')");
  db.prepare("UPDATE outbox SET status = 'cancelled', reason = ? WHERE kind != 'campaign' AND status = 'queued'").run(reason);
}

export function setLive(db: DB, config: Config, on: boolean, carrierApproved: boolean, actor: string): void {
  transaction(db, () => {
    if (!on) {
      switchOff(db, msg('Texting was switched off'));
      return;
    }
    if (!db.policy.texting) throw new UserError(msg('Texting was switched off for this workspace by the service operator. Contact them to ask why.'), 403);
    const waiting = blockers(db, config);
    if (waiting.length) throw new UserError(waiting.join(' '), 409);
    if (!carrierApproved) throw new UserError(msg('Confirm that your texting campaign has been approved.'), 409);
    write(db, 'live', true);
    write(db, 'heartbeat', Date.now());
  });
  audit(db, actor, on ? 'texting.live.on' : 'texting.live.off');
}

export const makeContext = (
  db: DB, config: Config, box: SecretBox, receive: TextingContext['receive'], clock: () => number = Date.now,
): TextingContext => ({ db, config, box, receive, clock });
