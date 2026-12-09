// The setup links and the "works now / needs approval" lists every direct network shows on its card and in its guide.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { withBlock } from '../scripts/network-docs.ts';
import { NETWORK_HELP, type NetworkId } from '../src/shared/networkLinks.ts';

const ROOT = join(import.meta.dirname, '..');
const IDS = Object.keys(NETWORK_HELP) as NetworkId[];
/** The fields each connection card asks for. */
const FIELDS: Record<NetworkId, string[]> = {
  meta: ['appId', 'appSecret'], instagram: ['appId', 'appSecret'], threads: ['clientId', 'clientSecret'], x: ['clientId', 'clientSecret'],
  youtube: ['clientId', 'clientSecret'], tiktok: ['clientKey', 'clientSecret'], bluesky: ['appPassword'], linkedin: ['clientId', 'clientSecret'], pinterest: ['clientId', 'clientSecret'],
};

const allLinks = (id: NetworkId) => {
  const h = NETWORK_HELP[id];
  return [...h.fields.map((f) => f.link), ...h.steps.flatMap((s) => (s.link ? [s.link] : [])), ...h.works.map((c) => c.docs), ...h.needsApproval.map((c) => c.docs)];
};

test('every direct network has a link for each field it asks for', () => {
  assert.deepEqual(IDS.sort(), Object.keys(FIELDS).sort());
  for (const id of IDS) assert.deepEqual(NETWORK_HELP[id].fields.map((f) => f.field), FIELDS[id], id);
});

test('every link is https, on the network’s own domain, and carries no query or user data', () => {
  for (const id of IDS) {
    for (const link of allLinks(id)) {
      const url = new URL(link.url);
      assert.equal(url.protocol, 'https:', link.url);
      assert.ok(NETWORK_HELP[id].domains.includes(url.hostname), `${id}: ${link.url} is not on ${NETWORK_HELP[id].domains.join(', ')}`);
      assert.equal(url.search + url.hash, '', `${link.url} has a query or fragment`);
      assert.ok(!/[@]/.test(link.url), link.url);
    }
  }
});

test('every direct network has a status, a checklist that shows the redirect address, and both lists', () => {
  for (const id of IDS) {
    const h = NETWORK_HELP[id];
    assert.ok(h.status.length > 10, id);
    assert.ok(h.steps.length >= 1, id);
    assert.ok(h.works.length >= 1, `${id} works`);
    // Bluesky is the one that needs nothing, and says so in its status.
    if (id === 'bluesky') assert.deepEqual(h.needsApproval, []);
    else assert.ok(h.needsApproval.length >= 1, `${id} needsApproval`);
    // Networks with a redirect address say where to paste it, with a copy button on the card.
    if (id !== 'bluesky') assert.ok(h.steps.some((s) => s.copyRedirect), `${id} redirect step`);
  }
});

test('the guide pages carry the same links and lists, so they cannot drift', () => {
  const files = new Map<string, string>();
  for (const id of IDS) {
    const file = NETWORK_HELP[id].guide;
    files.set(file, withBlock(files.get(file) ?? readFileSync(join(ROOT, file), 'utf8'), id));
  }
  for (const [file, expected] of files) assert.equal(readFileSync(join(ROOT, file), 'utf8'), expected, `${file} is out of date: run node scripts/network-docs.ts`);
});

test('what was not fetched is marked, so a claim is never presented as checked when it was not', () => {
  for (const id of IDS) for (const link of allLinks(id)) {
    if (/developers\.facebook\.com|x\.com|tiktok\.com/.test(link.url)) assert.equal(link.checked, false, link.url);
  }
});
