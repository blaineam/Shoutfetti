// Writes the "Get set up" and "What works right away" blocks of each guide page from src/shared/networkLinks.ts, so the docs cannot drift.
//   node scripts/network-docs.ts          rewrites the blocks
//   node scripts/network-docs.ts --check  fails if any guide is out of date (used by the tests)
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NETWORK_HELP, type NetworkId } from '../src/shared/networkLinks.ts';

const ROOT = join(import.meta.dirname, '..');
const TITLES: Record<NetworkId, string> = {
  meta: 'Facebook and Instagram', instagram: 'Instagram sign-in', threads: 'Threads', x: 'X', youtube: 'YouTube', tiktok: 'TikTok', bluesky: 'Bluesky', linkedin: 'LinkedIn', pinterest: 'Pinterest',
};
const mark = (id: NetworkId) => [`<!-- network-help:${id}:start -->`, `<!-- network-help:${id}:end -->`] as const;
const flag = (checked: boolean) => (checked ? '' : ' *(not verified)*');

export function block(id: NetworkId): string {
  const h = NETWORK_HELP[id];
  const lines = [`### Links and what works before approval: ${TITLES[id]}`, '', `**${h.status}**`, '', 'Where to get each value:', ''];
  for (const f of h.fields) lines.push(`- ${f.label}: <${f.link.url}>${flag(f.link.checked)}`);
  lines.push('', 'Get set up:', '');
  h.steps.forEach((s, i) => lines.push(`${i + 1}. ${s.text}${s.link ? ` <${s.link.url}>${flag(s.link.checked)}` : ''}${s.copyRedirect ? ' (the address is shown on the card, with a Copy button)' : ''}`));
  lines.push('', 'What works right away:', '');
  for (const c of h.works) lines.push(`- ${c.text} (<${c.docs.url}>${flag(c.docs.checked)})`);
  lines.push('', 'What needs approval first:', '');
  if (!h.needsApproval.length) lines.push('- Nothing.');
  for (const c of h.needsApproval) lines.push(`- ${c.text} (<${c.docs.url}>${flag(c.docs.checked)})`);
  return lines.join('\n');
}

/** The guide with its block written in (added before "See also" the first time). */
export function withBlock(text: string, id: NetworkId): string {
  const [start, end] = mark(id);
  const body = `${start}\n${block(id)}\n${end}`;
  if (text.includes(start)) return text.replace(new RegExp(`${start}[\\s\\S]*?${end}`), () => body);
  const at = text.lastIndexOf('\nSee also:');
  return at < 0 ? `${text.trimEnd()}\n\n${body}\n` : `${text.slice(0, at)}\n${body}\n${text.slice(at)}`;
}

if (import.meta.main) {
  const check = process.argv.includes('--check');
  let stale = 0;
  // Several networks can share a guide, so each block is added to its guide in turn.
  const files = new Map<string, string>();
  for (const id of Object.keys(NETWORK_HELP) as NetworkId[]) {
    const file = NETWORK_HELP[id].guide;
    files.set(file, withBlock(files.get(file) ?? readFileSync(join(ROOT, file), 'utf8'), id));
  }
  for (const [file, next] of files) {
    if (next !== readFileSync(join(ROOT, file), 'utf8')) {
      stale++;
      if (check) console.error(`${file} is out of date. Run: node scripts/network-docs.ts`);
      else writeFileSync(join(ROOT, file), next);
    }
  }
  if (check && stale) process.exit(1);
}
