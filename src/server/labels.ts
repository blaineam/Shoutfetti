// Themed address labels for sheets of sticky labels (Avery and the like), as a PDF at actual size.
// Nothing here is saved or sent anywhere: addresses are drawn, handed back, and forgotten.
import sharp from 'sharp';
import {
  type AddressFields, DPI, emptyAddress, type LabelJob, type LabelPreview, type LabelProblem, MESSAGES, type MessageKey,
  PAPER, type PaperName, type Sheet, SHEETS, sheetByKey,
} from '../shared/labels.ts';
import { msg } from '../shared/i18n/core.ts';
import { type Contact } from '../shared/types.ts';
import { getContact, displayName } from './contacts.ts';
import { audit, type DB } from './db.ts';
import { decorationSvg } from './decorations.ts';
import { type LabelTheme, labelThemes } from './flyer-templates.ts';
import { cjkFonts, fontChain } from './fonts.ts';
import { trUi } from './i18n.ts';
import { type Layout, layoutText } from './layout.ts';
import { UserError } from './normalize.ts';
import { Pdf, type Placement } from './pdf.ts';
import { drawLayout, NEEDS_CJK } from './render.ts';
import { getSettings, languageFor } from './settings.ts';

export const MAX_LABELS = 600;
const MAX_COPIES = 100;

const bad = (what: string) => new UserError(msg('The labels are not valid: {what}.', { what: what }));

const tidy = (value: unknown, max: number) =>
  String(value ?? '').replace(/[\u0000-\u001F\u007F\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export function cleanAddress(input: unknown): AddressFields {
  const a = (input ?? {}) as Partial<AddressFields>;
  return {
    name: tidy(a.name, 80), street: tidy(a.street, 80), street2: tidy(a.street2, 80), city: tidy(a.city, 60),
    region: tidy(a.region, 40), postalCode: tidy(a.postalCode, 20), country: tidy(a.country, 60),
  };
}

const integer = (value: unknown, min: number, max: number, what: string) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(what);
  return n;
};
const measure = (value: unknown, min: number, max: number, what: string) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw bad(what);
  return Math.round(n * 10000) / 10000;
};

/** The sheet a job prints on, checked to fit on the paper. */
export function sheetOf(job: Pick<LabelJob, 'sheet' | 'custom' | 'paper'>): Sheet {
  const listed = sheetByKey(job.sheet);
  const sheet: Sheet | undefined = listed ?? (job.sheet === 'custom' && job.custom
    ? { key: 'custom', names: '', note: '', ...job.custom }
    : undefined);
  if (!sheet) throw bad(msg('unknown label sheet'));
  const paper = PAPER[job.paper];
  const right = sheet.left + (sheet.across - 1) * sheet.hPitch + sheet.width;
  const bottom = sheet.top + (sheet.down - 1) * sheet.vPitch + sheet.height;
  if (right > paper.width + 0.005 || bottom > paper.height + 0.005) throw bad(msg('the labels do not fit on that paper'));
  if (sheet.hPitch < sheet.width - 0.005 || sheet.vPitch < sheet.height - 0.005) throw bad(msg('the labels overlap'));
  return sheet;
}

export function cleanJob(_db: DB, input: unknown): LabelJob {
  const j = (input ?? {}) as Partial<LabelJob>;
  if (j.kind !== 'return' && j.kind !== 'shipping') throw bad(msg('unknown kind of label'));
  const paper: PaperName = j.paper && Object.hasOwn(PAPER, j.paper) ? j.paper : 'letter';
  const listed = typeof j.sheet === 'string' && sheetByKey(j.sheet);
  let custom: LabelJob['custom'];
  if (!listed) {
    if (j.sheet !== 'custom' || !j.custom) throw bad(msg('unknown label sheet'));
    const c = j.custom;
    custom = {
      across: integer(c.across, 1, 10, msg('labels across')), down: integer(c.down, 1, 30, msg('labels down')),
      width: measure(c.width, 0.5, 8, msg('label width')), height: measure(c.height, 0.3, 11, msg('label height')),
      top: measure(c.top, 0, 5, msg('top margin')), left: measure(c.left, 0, 5, msg('side margin')),
      hPitch: measure(c.hPitch, 0.5, 9, msg('space across')), vPitch: measure(c.vPitch, 0.3, 11, msg('space down')),
    };
  }
  const theme = labelThemes().find((t) => t.key === j.theme);
  if (!theme) throw bad(msg('unknown design'));
  if (j.message && !Object.hasOwn(MESSAGES, j.message)) throw bad(msg('unknown message'));
  const ids = Array.isArray(j.contactIds) ? j.contactIds : [];
  if (ids.length > MAX_LABELS || (Array.isArray(j.recipients) && j.recipients.length > MAX_LABELS)) throw bad(msg('too many people'));
  const job: LabelJob = {
    kind: j.kind, sheet: listed ? j.sheet! : 'custom', ...(custom ? { custom } : {}), paper: listed ? 'letter' : paper, theme: theme.key,
    message: (j.message ?? '') as MessageKey | '', from: cleanAddress(j.from), showFrom: j.showFrom !== false,
    contactIds: ids.map((id) => integer(id, 1, 1e12, msg('a person'))), to: cleanAddress(j.to),
    recipients: (Array.isArray(j.recipients) ? j.recipients : []).slice(0, MAX_LABELS + 1).map(cleanAddress),
    copies: integer(j.copies ?? (j.kind === 'return' ? 0 : 1), j.kind === 'return' ? 0 : 1, MAX_COPIES, msg('number of copies')),
    startAt: 1, outlines: Boolean(j.outlines),
  };
  const sheet = sheetOf(job);
  job.startAt = integer(j.startAt ?? 1, 1, sheet.across * sheet.down, msg('first label'));
  return job;
}

/** The address as it is written on an envelope in the US: name, street, then city, state and zip. */
export function addressLines(a: AddressFields, withName = true): string[] {
  const place = [a.city, a.region].filter(Boolean).join(', ');
  return [withName ? a.name : '', a.street, a.street2, [place, a.postalCode].filter(Boolean).join(' '), a.country.toLocaleUpperCase()].filter(Boolean);
}

function addressProblem(a: AddressFields): string | null {
  if (!a.name) return msg('No name.');
  if (!a.street) return msg('No street address.');
  if (!a.city && !a.postalCode) return msg('No city or postal code.');
  return null;
}

export interface Planned {
  /** What the person calls it, to say who was left out. */
  label: string;
  to: AddressFields;
  seed: number;
}

export function contactAddress(c: Contact): AddressFields {
  const name = [c.firstName, c.lastName].filter(Boolean).join(' ');
  return cleanAddress({ name: name || displayName(c).replace(/^[+\d()\-\s.@]+$/, ''), street: c.street, city: c.city, region: c.region, postalCode: c.postalCode });
}

/** Works out one label for each address, and who is left out. */
export function planLabels(db: DB, job: LabelJob): { planned: Planned[]; skipped: LabelProblem[]; notes: string[] } {
  const skipped: LabelProblem[] = [];
  const notes: string[] = [];
  const sheet = sheetOf(job);
  const room = sheet.across * sheet.down - (job.startAt - 1);
  let planned: Planned[] = [];
  if (job.kind === 'return') {
    const problem = addressProblem(job.from);
    if (problem) throw new UserError(msg('Fill in your return address first: {problem}', { problem }));
    const total = job.copies || room;
    planned = Array.from({ length: total }, () => ({ label: job.from.name, to: job.from, seed: 7 }));
  } else {
    const people = job.contactIds.length ? job.contactIds : [];
    for (const id of people) {
      let contact: Contact;
      try {
        contact = getContact(db, id);
      } catch {
        skipped.push({ label: `#${id}`, message: msg('That contact no longer exists.') });
        continue;
      }
      const to = contactAddress(contact);
      const problem = addressProblem(to);
      if (problem) skipped.push({ label: displayName(contact), message: problem });
      else for (let i = 0; i < job.copies; i++) planned.push({ label: to.name, to, seed: id * 31 + i });
    }
    job.recipients.forEach((to, i) => {
      const problem = addressProblem(to);
      if (problem) skipped.push({ label: to.name || `#${i + 1}`, message: problem });
      else for (let n = 0; n < job.copies; n++) planned.push({ label: to.name, to, seed: 101 + i * 7 + n });
    });
    if (!people.length && !job.recipients.length) {
      const problem = addressProblem(job.to);
      if (problem) throw new UserError(msg('Choose who to send to, or type an address: {problem}', { problem }));
      for (let i = 0; i < job.copies; i++) planned.push({ label: job.to.name, to: job.to, seed: 11 + i });
    }
    if (planned.length === 0) throw new UserError(msg('There are no addresses to print.'));
  }
  if (planned.length > MAX_LABELS) throw new UserError(msg('That is more than {max} labels at once. Print them in smaller groups.', { max: MAX_LABELS }));
  if (job.kind === 'return' && job.copies > room && job.copies !== 0) notes.push(msg('That is more than one sheet, so a second sheet is made.'));
  return { planned, skipped, notes };
}

interface Drawn { image: Buffer; problems: string[] }

const px = (inches: number) => Math.round(inches * DPI);
const round = (n: number) => Math.round(n * 100) / 100;

/** Draws one label. Problems (words that do not fit) are returned instead of a bad label. */
async function drawLabel(db: DB, theme: LabelTheme, job: LabelJob, sheet: Sheet, to: AddressFields, seed: number, language: string): Promise<Drawn> {
  const W = px(sheet.width);
  const H = px(sheet.height);
  const problems: string[] = [];
  const inset = px(0.14);
  const inner = { x: inset, y: inset, w: W - inset * 2, h: H - inset * 2 };
  const fontsFor = (font: string, bold: boolean, text: string) => {
    const chain = fontChain(db, font, bold) ?? fontChain(db, 'nunito', bold)!;
    return NEEDS_CJK.test(text) ? [...chain, ...cjkFonts(language, bold)] : chain;
  };
  const SMALLEST = px(0.075);
  const note = (layout: Layout) => {
    if (layout.missing.length) problems.push(msg('The font cannot draw {join}', { join: layout.missing.join(' ') }));
    else if (!layout.fits) problems.push(msg('The address does not fit on the label.'));
  };
  /** Words in a box, as large as fit, up to a limit. */
  const place = (text: string, font: string, bold: boolean, box: { x: number; y: number; w: number; h: number }, limit: number, color: string, align: 'left' | 'center') => {
    if (!text || box.h < 12 || box.w < 12) return '';
    let layout: Layout;
    for (let size = Math.max(12, limit); ; size *= 0.85) {
      layout = layoutText(fontsFor(font, bold, text), text, box, size);
      if (layout.fits && !layout.missing.length || size <= SMALLEST) break;
    }
    note(layout);
    return drawLayout(layout, box.x, box.y, box.w, align, color);
  };
  /**
   * A name above an address, as large as will fit together, kept close together and centered in
   * the space (or lined up on the left).
   */
  const group = (head: { text: string; font: string; bold: boolean; color: string }, rest: { text: string; font: string; color: string }, area: { x: number; y: number; w: number; h: number }, limit: number, align: 'left' | 'center') => {
    const measure = (text: string, font: string, bold: boolean, size: number) => layoutText(fontsFor(font, bold, text), text, { w: area.w, h: 100000 }, size);
    let size = limit;
    let a: Layout;
    let b: Layout | null;
    for (; ; size *= 0.93) {
      a = measure(head.text, head.font, head.bold, size);
      b = rest.text ? measure(rest.text, rest.font, false, size) : null;
      const height = (a.lines.length * a.size + (b ? b.lines.length * b.size : 0)) * 1.2;
      if (a.fits && (!b || b.fits) && height <= area.h || size <= SMALLEST) break;
    }
    const headH = Math.round(a.lines.length * a.size * 1.2);
    const restH = b ? Math.round(b.lines.length * b.size * 1.2) : 0;
    const top = area.y + Math.max(0, (area.h - headH - restH) / 2);
    const first = layoutText(fontsFor(head.font, head.bold, head.text), head.text, { w: area.w, h: headH }, size);
    note(first);
    let out = drawLayout(first, area.x, top, area.w, align, head.color);
    if (b) {
      const second = layoutText(fontsFor(rest.font, false, rest.text), rest.text, { w: area.w, h: restH }, size);
      note(second);
      out += drawLayout(second, area.x, top + headH, area.w, align, rest.color);
    }
    if (top + headH + restH > area.y + area.h + 1) problems.push(msg('The address does not fit on the label.'));
    return out;
  };
  const body: string[] = [];
  const cap = px(0.3);
  if (job.kind === 'return') {
    const lines = addressLines(to, false);
    const nameH = Math.round(inner.h * (lines.length >= 3 ? 0.34 : 0.42));
    body.push(place(to.name, theme.headingFont, theme.headingBold, { ...inner, h: nameH }, Math.min(px(0.42), nameH), theme.headingColor, 'center'));
    body.push(place(lines.join('\n'), theme.bodyFont, false, { ...inner, y: inner.y + nameH, h: inner.h - nameH }, Math.min(cap, (inner.h - nameH) / lines.length / 1.2), theme.bodyColor, 'center'));
  } else {
    const roomy = H >= px(1.45);
    const from = job.showFrom && roomy && job.from.street ? [job.from.name, ...addressLines(job.from, false)].filter(Boolean).join(' · ') : '';
    const message = job.message && roomy ? trUi(language as never, MESSAGES[job.message]) : '';
    const fromH = from ? Math.round(inner.h * 0.17) : 0;
    const messageH = message ? Math.round(inner.h * 0.2) : 0;
    const mainH = inner.h - fromH - messageH;
    body.push(place(from, theme.bodyFont, false, { ...inner, h: fromH }, px(0.14), theme.bodyColor, 'left'));
    const lines = addressLines(to);
    body.push(group(
      { text: lines[0]!, font: theme.bodyFont, bold: true, color: theme.bodyColor },
      { text: lines.slice(1).join('\n'), font: theme.bodyFont, color: theme.bodyColor },
      { ...inner, y: inner.y + fromH, h: mainH }, Math.min(cap, mainH / lines.length / 1.2), 'left',
    ));
    body.push(place(message, theme.headingFont, theme.headingBold, { ...inner, y: inner.y + fromH + mainH, h: messageH }, Math.min(px(0.3), messageH), theme.headingColor, 'center'));
  }
  const gradient = theme.bg[1]
    ? `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${theme.bg[0]}"/><stop offset="1" stop-color="${theme.bg[1]}"/></linearGradient></defs>`
    : '';
  const fill = theme.bg[1] ? 'url(#g)' : theme.bg[0];
  const pad = px(0.06);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${gradient}`
    + `<rect width="${W}" height="${H}" fill="${fill}"/>`
    + decorationSvg(theme.art, [...theme.artColors], seed, { width: W, height: H }, 3)
    // A soft panel keeps the words easy to read over the art.
    + `<rect x="${pad}" y="${pad}" width="${W - pad * 2}" height="${H - pad * 2}" rx="${px(0.08)}" fill="${theme.bg[0]}" opacity="0.84"/>`
    + `<rect x="${round(pad + 4)}" y="${round(pad + 4)}" width="${W - pad * 2 - 8}" height="${H - pad * 2 - 8}" rx="${px(0.07)}" fill="none" stroke="${theme.ring}" stroke-width="3" opacity="0.7"/>`
    + body.join('') + '</svg>';
  const image = await sharp(Buffer.from(svg)).flatten({ background: '#ffffff' }).jpeg({ quality: 92 }).toBuffer();
  return { image, problems };
}

export interface Built {
  pdf: Buffer;
  preview: LabelPreview;
}

/** Draws every label and lays them on sheets. Labels that cannot be drawn well are left out and listed. */
export async function buildLabels(db: DB, input: unknown, options: { pdf: boolean }): Promise<Built | { preview: LabelPreview }> {
  const job = cleanJob(db, input);
  const sheet = sheetOf(job);
  const theme = labelThemes().find((t) => t.key === job.theme)!;
  const language = languageFor(db);
  const { planned, skipped, notes } = planLabels(db, job);
  if (job.kind === 'shipping' && job.showFrom && !job.from.street) notes.push(msg('Add your return address to print it on each label.'));
  if (job.kind === 'shipping' && sheet.height * DPI < px(1.45) && (job.message || (job.showFrom && job.from.street))) {
    notes.push(msg('These labels are too short for a message or a return address, so only the address is printed.'));
  }

  // Identical labels (a whole sheet of return addresses) are drawn once.
  const drawn = new Map<string, Drawn>();
  const labels: Array<{ key: string; image: Buffer }> = [];
  for (const item of planned) {
    const key = job.kind === 'return' ? 'return' : `${item.seed}|${JSON.stringify(item.to)}`;
    let result = drawn.get(key);
    if (!result) {
      result = await drawLabel(db, theme, job, sheet, item.to, item.seed, language);
      drawn.set(key, result);
    }
    if (result.problems.length) {
      if (job.kind === 'return') throw new UserError(result.problems[0]!);
      if (!skipped.some((s) => s.label === item.label && s.message === result!.problems[0])) skipped.push({ label: item.label, message: result.problems[0]! });
      continue;
    }
    labels.push({ key, image: result.image });
  }
  if (labels.length === 0) throw new UserError(msg('There are no labels that can be printed. {problem}', { problem: skipped[0] ? `${skipped[0].label}: ${skipped[0].message}` : '' }));

  const perSheet = sheet.across * sheet.down;
  const paper = PAPER[job.paper];
  const slots = labels.map((label, i) => ({ ...label, slot: (i + job.startAt - 1) }));
  const sheetCount = Math.ceil((labels.length + job.startAt - 1) / perSheet);
  const W = px(sheet.width);
  const H = px(sheet.height);

  const geometry = (slot: number) => {
    const at = slot % perSheet;
    return { x: sheet.left + (at % sheet.across) * sheet.hPitch, y: sheet.top + Math.floor(at / sheet.across) * sheet.vPitch };
  };

  // Pictures of the sheets, small.
  const previews: string[] = [];
  const PREVIEW_DPI = 90;
  for (let s = 0; s < Math.min(sheetCount, 8); s++) {
    const onSheet = slots.filter((l) => Math.floor(l.slot / perSheet) === s);
    const cells = Array.from({ length: perSheet }, (_, i) => geometry(i));
    const outline = cells.map((c) => `<rect x="${round(c.x * PREVIEW_DPI)}" y="${round(c.y * PREVIEW_DPI)}" width="${round(sheet.width * PREVIEW_DPI)}" height="${round(sheet.height * PREVIEW_DPI)}" rx="6" fill="none" stroke="#b8b8c0" stroke-width="1" stroke-dasharray="4 3"/>`).join('');
    const pageW = Math.round(paper.width * PREVIEW_DPI);
    const pageH = Math.round(paper.height * PREVIEW_DPI);
    const small = new Map<string, Buffer>();
    for (const l of onSheet) if (!small.has(l.key)) small.set(l.key, await sharp(l.image).resize(Math.round(sheet.width * PREVIEW_DPI), Math.round(sheet.height * PREVIEW_DPI)).jpeg({ quality: 75 }).toBuffer());
    const page = await sharp({ create: { width: pageW, height: pageH, channels: 3, background: '#ffffff' } })
      .composite([
        { input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${pageW}" height="${pageH}">${outline}</svg>`), left: 0, top: 0 },
        ...onSheet.map((l) => {
          const g = geometry(l.slot);
          return { input: small.get(l.key)!, left: Math.round(g.x * PREVIEW_DPI), top: Math.round(g.y * PREVIEW_DPI) };
        }),
      ]).jpeg({ quality: 70 }).toBuffer();
    previews.push(`data:image/jpeg;base64,${page.toString('base64')}`);
  }
  const preview: LabelPreview = { sheets: previews, labels: labels.length, sheetCount, skipped, notes };
  if (!options.pdf) return { preview };

  const pdf = new Pdf();
  const names = new Map<string, string>();
  for (let s = 0; s < sheetCount; s++) {
    const places: Placement[] = [];
    for (const l of slots.filter((x) => Math.floor(x.slot / perSheet) === s)) {
      let name = names.get(l.key);
      if (!name) {
        name = pdf.addPicture(l.image, W, H);
        names.set(l.key, name);
      }
      const g = geometry(l.slot);
      places.push({ picture: name, x: g.x * 72, y: g.y * 72, width: sheet.width * 72, height: sheet.height * 72 });
    }
    const outlines = job.outlines
      ? Array.from({ length: perSheet }, (_, i) => ({ x: geometry(i).x * 72, y: geometry(i).y * 72, width: sheet.width * 72, height: sheet.height * 72 }))
      : [];
    pdf.addPage(paper.width * 72, paper.height * 72, places, outlines);
  }
  return { pdf: pdf.build(job.kind === 'return' ? 'Return address labels' : 'Shipping labels'), preview };
}

export async function labelsPdf(db: DB, input: unknown, actor: string): Promise<Built> {
  const built = (await buildLabels(db, input, { pdf: true })) as Built;
  // Only the number of labels is noted, never who they were for.
  audit(db, actor, 'labels.pdf', `${built.preview.labels} labels`);
  return built;
}

/** What the person last used, so a second batch takes seconds. */
export interface LabelDefaults {
  sheet: string;
  paper: PaperName;
  theme: string;
  message: MessageKey | '';
  showFrom: boolean;
  from: AddressFields;
  custom?: LabelJob['custom'];
}

export function getLabelDefaults(db: DB): LabelDefaults {
  const row = db.prepare(`SELECT value FROM settings WHERE workspace_id = ${db.workspace} AND key = 'labels'`).get();
  const saved = row ? (JSON.parse(row.value as string) as Partial<LabelDefaults>) : {};
  const from = { ...emptyAddress(), ...saved.from };
  if (!from.name) from.name = getSettings(db).businessName;
  return {
    sheet: saved.sheet ?? SHEETS[0]!.key, paper: saved.paper ?? 'letter', theme: saved.theme ?? 'spring-bloom', message: saved.message ?? '',
    showFrom: saved.showFrom ?? true, from, ...(saved.custom ? { custom: saved.custom } : {}),
  };
}

export function saveLabelDefaults(db: DB, input: unknown, actor: string): LabelDefaults {
  const i = (input ?? {}) as Partial<LabelDefaults>;
  // Checked the same way as a real job, so a bad sheet or design is never kept.
  const job = cleanJob(db, { kind: 'return', copies: 1, ...getLabelDefaults(db), ...i });
  const value: LabelDefaults = { sheet: job.sheet, paper: job.paper, theme: job.theme, message: job.message, showFrom: job.showFrom, from: job.from, ...(job.custom ? { custom: job.custom } : {}) };
  db.prepare(`INSERT INTO settings (workspace_id, key, value) VALUES (${db.workspace}, 'labels', ?) ON CONFLICT DO UPDATE SET value = excluded.value`).run(JSON.stringify(value));
  audit(db, actor, 'labels.settings');
  return getLabelDefaults(db);
}

/** A made-up label, to browse designs by. */
export async function sampleLabel(db: DB, themeKey: string, sheetKey: string): Promise<Buffer> {
  const theme = labelThemes().find((t) => t.key === themeKey);
  const sheet = sheetByKey(sheetKey) ?? SHEETS[0]!;
  if (!theme) throw new UserError(msg('Unknown design.'), 404);
  const to = { ...emptyAddress(), name: 'Sam Rivera', street: '123 Maple Street', city: 'Springfield', region: 'IL', postalCode: '62704' };
  const job: LabelJob = { kind: 'return', sheet: sheet.key, paper: 'letter', theme: theme.key, message: '', from: to, showFrom: false, contactIds: [], to, recipients: [], copies: 1, startAt: 1, outlines: false };
  return (await drawLabel(db, theme, job, sheet, to, 7, languageFor(db))).image;
}
