// Message drafts, previews and practice sends. Nothing in this file delivers a message.
import { countSegments } from '../shared/segments.ts';
import { mergeValues, type Part, render, validateParts } from '../shared/template.ts';
import type { Audience, Campaign, CampaignPreview, Contact, Recipient, SendPlan } from '../shared/types.ts';
import { cleanTags, displayName, isSuppressed, listContacts } from './contacts.ts';
import { audit, type DB, now } from './db.ts';
import { emailBlocker, emailFooterProblem } from './email/eligibility.ts';
import { getFlyer } from './flyers.ts';
import { tr } from './i18n.ts';
import { UserError } from './normalize.ts';
import { applyPlan, savePlan } from './plans.ts';
import { prepareFlyer } from './render.ts';
import { footerProblem, getSettings, languageFor } from './settings.ts';
import { textingSettings } from './texting/settings.ts';
import { msg } from '../shared/i18n/core.ts';
import { shortenText } from './links.ts';

type Row = Record<string, string | number | null>;

const fromRow = (r: Row): Campaign => ({
  id: r.id as number,
  name: r.name as string,
  parts: JSON.parse(r.parts as string),
  audience: JSON.parse(r.audience as string),
  flyerId: (r.flyer_id as number | null) ?? null,
  channel: r.channel as Campaign['channel'],
  subject: JSON.parse(r.subject as string),
  directNumber: Boolean(r.direct_number),
  shortenLinks: Boolean(r.shorten_links),
  updatedAt: r.updated_at as string,
});

export function listCampaigns(db: DB): Campaign[] {
  return db.prepare(`SELECT * FROM campaigns WHERE workspace_id = ${db.workspace} AND schedule_id IS NULL ORDER BY updated_at DESC, id DESC`).all()
    .map((r) => fromRow(r as Row));
}

export function getCampaign(db: DB, id: number): Campaign {
  const row = db.prepare(`SELECT * FROM campaigns WHERE id = ? AND workspace_id = ${db.workspace}`).get(id);
  if (!row) throw new UserError(msg('That message no longer exists.'), 404);
  return fromRow(row as Row);
}

export interface Draft {
  name: string;
  parts: Part[];
  audience: Audience;
  flyerId: number | null;
  directNumber: boolean;
  shortenLinks: boolean;
  channel: Campaign['channel'];
  subject: Part[];
}

export function cleanDraft(db: DB, input: Partial<Draft>): Draft {
  const parts = input.parts ?? [];
  const channel = input.channel === 'email' ? 'email' : 'sms';
  const subject = channel === 'email' ? (input.subject ?? []) : [];
  const { customFields } = getSettings(db);
  const problems = [...validateParts(parts, customFields), ...validateParts(subject, customFields)];
  if (problems.length) throw new UserError(problems.join(' '));
  if (JSON.stringify(parts).length > (channel === 'email' ? 30_000 : 6000)) throw new UserError(msg('The message is too long.'));
  if (JSON.stringify(subject).length > 2000) throw new UserError(msg('The subject is too long.'));
  const month = Number(input.audience?.birthdayMonth) || null;
  if (month !== null && (!Number.isInteger(month) || month < 1 || month > 12)) throw new UserError(msg('Unknown month.'));
  const flyerId = Number(input.flyerId) || null;
  if (flyerId) getFlyer(db, flyerId);
  return {
    flyerId,
    directNumber: channel === 'sms' && Boolean(input.directNumber),
    shortenLinks: channel === 'sms' && Boolean(input.shortenLinks),
    channel,
    subject,
    name: String(input.name ?? '').trim().slice(0, 120) || msg('Untitled message'),
    parts,
    audience: { tags: cleanTags(input.audience?.tags), birthdayMonth: month },
  };
}

export function saveCampaign(db: DB, input: Partial<Draft>, actor: string, id?: number): Campaign {
  const draft = cleanDraft(db, input);
  if (id && getCampaign(db, id).channel !== draft.channel) throw new UserError(msg('A text cannot become an email, or the other way round.'));
  const values = [draft.name, JSON.stringify(draft.parts), JSON.stringify(draft.audience), draft.flyerId, draft.directNumber ? 1 : 0, now()];
  const shorten = draft.shortenLinks ? 1 : 0;
  let saved = id;
  if (saved) {
    getCampaign(db, saved);
    db.prepare(`UPDATE campaigns SET name = ?, parts = ?, audience = ?, flyer_id = ?, direct_number = ?, updated_at = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(...values, saved);
  } else {
    saved = Number(
      db.prepare(`INSERT INTO campaigns (workspace_id, name, parts, audience, flyer_id, direct_number, updated_at, created_at, channel) VALUES (${db.workspace},?,?,?,?,?,?,?,?)`)
        .run(...values, now(), draft.channel).lastInsertRowid,
    );
  }
  db.prepare(`UPDATE campaigns SET subject = ?, shorten_links = ? WHERE workspace_id = ${db.workspace} AND id = ?`).run(JSON.stringify(draft.subject), shorten, saved);
  audit(db, actor, 'campaign.save', `id ${saved}`);
  return getCampaign(db, saved);
}

export function deleteCampaign(db: DB, id: number, actor: string): void {
  getCampaign(db, id);
  if (db.prepare("SELECT 1 FROM runs WHERE campaign_id = ? AND state IN ('scheduled','sending','paused','held')").get(id)) {
    throw new UserError(msg('This message has a send that is not finished. Cancel it under History first.'), 409);
  }
  db.prepare(`DELETE FROM campaigns WHERE workspace_id = ${db.workspace} AND id = ?`).run(id);
  audit(db, actor, 'campaign.delete', `id ${id}`);
}

export function inAudience(c: Contact, audience: Audience): boolean {
  const wanted = new Set(audience.tags.map((t) => t.toLowerCase()));
  if (wanted.size && !c.tags.some((t) => wanted.has(t.toLowerCase()))) return false;
  return !audience.birthdayMonth || c.birthMonth === audience.birthdayMonth;
}

/** Why this contact must not be texted, or '' if they may be. Checked at preview and again at send. */
export function textBlocker(db: DB, c: Contact): string {
  if (!c.phone) return msg('No phone number');
  if (c.smsStatus === 'opted_out' || isSuppressed(db, 'sms', c.phone)) return msg('Opted out');
  if (c.smsStatus === 'undeliverable') return msg('Number is undeliverable');
  if (c.smsStatus !== 'opted_in') return msg('Has not opted in to texts');
  if (db.prepare(`SELECT 1 FROM contacts WHERE workspace_id = ${db.workspace} AND id = ? AND sms_hold != ''`).get(c.id)) {
    return msg('On hold: their message may be asking you to stop');
  }
  return '';
}

const detailCount = (c: Contact) => Object.values(mergeValues(c)).filter(Boolean).length;

/** A contact's details as they read in their own language. */
export const valuesOf = (db: DB, c: Contact) => mergeValues(c, languageFor(db, c.language));

/** A subject is always one line. */
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

function buildEmailPreview(db: DB, draft: Draft) {
  const footerIssue = emailFooterProblem(db);
  const flyer = draft.flyerId ? getFlyer(db, draft.flyerId) : null;
  const flyerWording: string[][] = [];
  const recipients: Recipient[] = listContacts(db).filter((c) => inAudience(c, draft.audience)).map((c) => {
    const values = valuesOf(db, c);
    const language = languageFor(db, c.language);
    const subject = render(draft.subject, values);
    const message = render(draft.parts, values);
    let flyerProblem = '';
    if (flyer) {
      const prepared = prepareFlyer(db, flyer.doc, values, language);
      flyerWording.push(prepared.wording);
      flyerProblem = prepared.problems.map((p) => p.message).join('; ');
    }
    const reason = emailBlocker(db, c) || (subject.blocked && `Subject: ${subject.blocked}`) || message.blocked ||
      (flyerProblem && `Flyer: ${flyerProblem}`) || footerIssue || '';
    return {
      contactId: c.id, name: displayName(c), subject: oneLine(subject.text), body: message.text, segments: 0, encoding: '',
      eligible: !reason, reason, detailCount: detailCount(c),
    };
  });
  const eligibleCount = recipients.filter((r) => r.eligible).length;
  const preview: CampaignPreview = {
    recipients, eligibleCount, skippedCount: recipients.length - eligibleCount,
    totalSegments: 0, pictureMessages: 0, estimatedCost: null,
  };
  return { preview, flyer, flyerWording };
}

function buildPreview(db: DB, draft: Draft) {
  if (draft.channel === 'email') return buildEmailPreview(db, draft);
  const settings = getSettings(db);
  const footerIssue = footerProblem(settings);
  const flyer = draft.flyerId ? getFlyer(db, draft.flyerId) : null;
  const direct = draft.directNumber ? textingSettings(db).directNumber : '';
  const directIssue = draft.directNumber && !direct ? msg('Add the number customers should use, under Inbox > Texting setup.') : '';
  /** The words on each person's flyer, so a plan notices if any would change. */
  const flyerWording: string[][] = [];
  const recipients: Recipient[] = listContacts(db).filter((c) => inAudience(c, draft.audience)).map((c) => {
    const values = valuesOf(db, c);
    const language = languageFor(db, c.language);
    const rendered = render(draft.parts, values);
    // Shortened here, before the length is counted, so the preview and the segments are what will really go out.
    const message = draft.shortenLinks && !rendered.blocked ? { ...rendered, text: shortenText(db, rendered.text).text } : rendered;
    const footer = [direct ? tr(language, 'Text or call me directly: {number}', { number: direct }) : '', settings.smsFooter].filter(Boolean).join('\n');
    const body = message.blocked || !footer ? message.text : `${message.text}\n${footer}`;
    const { segments, encoding } = countSegments(body);
    let flyerProblem = '';
    if (flyer) {
      const prepared = prepareFlyer(db, flyer.doc, values, language);
      flyerWording.push(prepared.wording);
      flyerProblem = prepared.problems.map((p) => p.message).join('; ');
    }
    const reason = textBlocker(db, c) || message.blocked || (flyerProblem && `Flyer: ${flyerProblem}`) || footerIssue || directIssue || '';
    return {
      contactId: c.id, name: displayName(c), body, segments: flyer ? 0 : segments, encoding,
      eligible: !reason, reason, detailCount: detailCount(c),
    };
  });
  const eligible = recipients.filter((r) => r.eligible);
  const totalSegments = eligible.reduce((sum, r) => sum + r.segments, 0);
  const pictureMessages = flyer ? eligible.length : 0;
  const price = flyer ? settings.picturePrice : settings.segmentPrice;
  const preview: CampaignPreview = {
    recipients,
    eligibleCount: eligible.length,
    skippedCount: recipients.length - eligible.length,
    totalSegments,
    pictureMessages,
    estimatedCost: price ? Math.round((flyer ? pictureMessages : totalSegments) * Number(price) * 100) / 100 : null,
  };
  return { preview, flyer, flyerWording };
}

export const previewCampaign = (db: DB, draft: Draft): CampaignPreview => buildPreview(db, draft).preview;

/** Everything a person approves when they confirm a send. */
export function outcomeOf(db: DB, campaign: Campaign) {
  const { preview, flyer, flyerWording } = buildPreview(db, campaign);
  return {
    preview,
    flyer,
    outcome: {
      parts: campaign.parts,
      subject: campaign.subject,
      audience: campaign.audience,
      flyer: flyer && { id: flyer.id, doc: flyer.doc, wording: flyerWording },
      recipients: preview.recipients.map((r) => [r.contactId, r.subject ?? '', r.body, r.reason]),
      cost: preview.estimatedCost,
    },
  };
}

export function planSend(db: DB, id: number, actor: string): SendPlan {
  const campaign = getCampaign(db, id);
  const { preview, outcome } = outcomeOf(db, campaign);
  const email = campaign.channel === 'email';
  const footerIssue = email ? emailFooterProblem(db) : footerProblem(getSettings(db));
  if (footerIssue) throw new UserError(footerIssue);
  if (!preview.eligibleCount) throw new UserError(email ? msg('Nobody in this audience can be emailed yet.') : msg('Nobody in this audience can be texted yet.'));
  return { ...preview, ...savePlan(db, `send:${id}`, { id }, outcome, actor) };
}

/** Records what would have been sent. */
export function practiceSend(db: DB, id: number, planId: string, actor: string) {
  const result = applyPlan(
    db, planId, (kind) => kind === `send:${id}`, actor,
    () => {
      const { preview, flyer, outcome } = outcomeOf(db, getCampaign(db, id));
      return { outcome, data: { preview, flyer } };
    },
    ({ preview, flyer }) => {
      const runId = Number(
        db.prepare("INSERT INTO runs (campaign_id, kind, actor, at, flyer_name) VALUES (?, 'practice', ?, ?, ?)")
          .run(id, actor, now(), flyer?.name ?? '').lastInsertRowid,
      );
      const add = db.prepare(
        'INSERT INTO messages (run_id, contact_id, body, segments, status, reason) VALUES (?, ?, ?, ?, ?, ?)',
      );
      for (const r of preview.recipients) {
        const body = r.subject === undefined ? r.body : `${r.subject}\n\n${r.body}`;
        add.run(runId, r.contactId, r.eligible ? body : '', r.eligible ? r.segments : 0,
          r.eligible ? 'simulated' : 'skipped', r.reason);
      }
      return { runId, simulated: preview.eligibleCount, skipped: preview.skippedCount };
    },
  );
  audit(db, actor, 'campaign.practice_send', `id ${id}, ${result.simulated} simulated, ${result.skipped} skipped`);
  return result;
}

export function listRuns(db: DB) {
  return db.prepare(
    `SELECT r.id, r.kind, r.at, r.actor, r.flyer_name AS flyerName, r.state, r.note, r.next_at AS nextAt, r.cloud, c.name, c.channel,
            (SELECT count(*) FROM messages WHERE run_id = r.id AND status = 'simulated') AS simulated,
            (SELECT count(*) FROM messages WHERE run_id = r.id AND status = 'skipped') +
              ((SELECT count(*) FROM outbox WHERE run_id = r.id AND status = 'skipped') +
              (SELECT count(*) FROM email_outbox WHERE run_id = r.id AND status = 'skipped')) AS skipped,
            ((SELECT count(*) FROM outbox WHERE run_id = r.id AND status IN ('sent','delivered')) +
              (SELECT count(*) FROM email_outbox WHERE run_id = r.id AND status IN ('sent','delivered'))) AS sent,
            (SELECT count(*) FROM outbox WHERE run_id = r.id AND status = 'delivered') AS delivered,
            ((SELECT count(*) FROM outbox WHERE run_id = r.id AND status IN ('queued','sending')) +
              (SELECT count(*) FROM email_outbox WHERE run_id = r.id AND status IN ('queued','sending'))) AS waiting,
            ((SELECT count(*) FROM outbox WHERE run_id = r.id AND status IN ('failed','undelivered','bounced')) +
              (SELECT count(*) FROM email_outbox WHERE run_id = r.id AND status IN ('failed','undelivered','bounced'))) AS failed,
            ((SELECT count(*) FROM outbox WHERE run_id = r.id AND status = 'unknown') +
              (SELECT count(*) FROM email_outbox WHERE run_id = r.id AND status = 'unknown')) AS unknown
       FROM runs r JOIN campaigns c ON c.id = r.campaign_id WHERE c.workspace_id = ${db.workspace} ORDER BY r.id DESC LIMIT 100`,
  ).all();
}

export function runMessages(db: DB, runId: number) {
  return db.prepare(
    `SELECT m.contact_id AS contactId, trim(coalesce(nullif(c.preferred_name,''), c.first_name) || ' ' || c.last_name) AS name,
            m.body, m.segments, m.status, m.reason
       FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE c.workspace_id = ${db.workspace} AND m.run_id = ? ORDER BY m.id`,
  ).all(runId);
}
