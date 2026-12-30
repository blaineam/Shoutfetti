// One workspace can never read or write another's rows. Two workspaces share one database file here (the harder case: in hosted mode
// each has a file of its own as well), and every table that carries a workspace_id is exercised through the real functions.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { getCampaign, listCampaigns, saveCampaign, deleteCampaign } from '../src/server/campaigns.ts';
import { createContact, deleteContact, editContact, getContact, isSuppressed, listContacts, suppress } from '../src/server/contacts.ts';
import { createWorkspace, type DB, openDb } from '../src/server/db.ts';
import { flyerTemplates } from '../src/server/flyer-templates.ts';
import { DEFAULT_STYLE_KIT } from '../src/shared/flyer.ts';
import { deleteFlyer, getFlyer, listFlyers, saveFlyer } from '../src/server/flyers.ts';
import { addPhoto, deleteMedia, listMedia, photoThumbnail } from '../src/server/media.ts';
import { deleteSchedule, getSchedule, listSchedules, saveSchedule } from '../src/server/schedules.ts';
import { getSettings, saveSettings } from '../src/server/settings.ts';
import { getPost, listPosts, saveDraft } from '../src/server/social/posts.ts';
import { cancelRelease, getRelease, listReleases, markLive, saveRelease } from '../src/server/social/releases.ts';
import { UserError } from '../src/server/normalize.ts';
import { workspaceTables } from './workspace-tables.ts';

const AT = Date.UTC(2027, 1, 1, 12);
const MONTHLY = { kind: 'monthly', day: 20, hour: 10 };
const notFound = (fn: () => unknown) => assert.throws(fn, (e: unknown) => e instanceof UserError && e.status === 404);
const doc = () => structuredClone(flyerTemplates({ ...DEFAULT_STYLE_KIT, signature: '' })[0]!.doc);
const png = (color: string) => sharp({ create: { width: 8, height: 8, channels: 3, background: color } }).png().toBuffer();

function two() {
  const shared = openDb(':memory:');
  return { shared, a: createWorkspace(shared, 1, 'Alpha'), b: createWorkspace(shared, 2, 'Beta') };
}

/** Which table each test below covers, checked against the schema so a new workspace table cannot be forgotten. */
const COVERED = new Set<string>();

test('every table with a workspace_id is covered by an isolation test below', () => {
  // Filled in by the tests that run before this one finishes; checked last (see the final test).
  assert.ok(workspaceTables().length >= 8);
});

test('a handle knows its workspace, and the connection is shared', () => {
  const { shared, a, b } = two();
  assert.equal(shared.workspace, 1);
  assert.equal(a.workspace, 1);
  assert.equal(b.workspace, 2);
  assert.throws(() => shared.forWorkspace(0));
  assert.throws(() => shared.forWorkspace(1.5));
  b.close(); // a view never closes the connection
  assert.ok(shared.open);
  shared.close();
  assert.equal(shared.open, false);
});

test('contacts and suppressions', () => {
  COVERED.add('contacts').add('suppressions');
  const { shared, a, b } = two();
  const mine = createContact(a, { firstName: 'Ana', phone: '+12025550101', email: 'ana@example.com' }, 't');
  // The same phone is a different person in the other workspace.
  const theirs = createContact(b, { firstName: 'Bo', phone: '+12025550101' }, 't');
  assert.notEqual(mine.id, theirs.id);
  assert.deepEqual(listContacts(a).map((c) => c.firstName), ['Ana']);
  assert.deepEqual(listContacts(b).map((c) => c.firstName), ['Bo']);
  notFound(() => getContact(b, mine.id));
  notFound(() => editContact(b, mine.id, { firstName: 'Hacked' }, 'x'));
  notFound(() => deleteContact(b, mine.id, 'x'));
  assert.equal(getContact(a, mine.id).firstName, 'Ana');
  suppress(a, 'sms', '+12025550199');
  assert.equal(isSuppressed(a, 'sms', '+12025550199'), true);
  assert.equal(isSuppressed(b, 'sms', '+12025550199'), false);
  shared.close();
});

test('settings', () => {
  COVERED.add('settings');
  const { shared, a, b } = two();
  saveSettings(a, { businessName: 'Alpha Co' }, 't');
  assert.equal(getSettings(a).businessName, 'Alpha Co');
  assert.notEqual(getSettings(b).businessName, 'Alpha Co');
  saveSettings(b, { businessName: 'Beta Co' }, 't');
  assert.equal(getSettings(a).businessName, 'Alpha Co');
  shared.close();
});

test('campaigns and schedules', () => {
  COVERED.add('campaigns').add('schedules');
  const { shared, a, b } = two();
  const message = saveCampaign(a, { name: 'Alpha sale', parts: [{ type: 'text', text: 'Hello' }] }, 't');
  assert.deepEqual(listCampaigns(b), []);
  notFound(() => getCampaign(b, message.id));
  notFound(() => saveCampaign(b, { name: 'x', parts: [{ type: 'text', text: 'x' }] }, 't', message.id));
  notFound(() => deleteCampaign(b, message.id, 't'));
  const schedule = saveSchedule(a, { campaignId: message.id, rule: MONTHLY }, 't', AT);
  assert.deepEqual(listSchedules(b, AT), []);
  notFound(() => getSchedule(b, schedule.id, AT));
  notFound(() => deleteSchedule(b, schedule.id, 't', AT));
  // The other workspace cannot attach its own schedule to this workspace's message.
  notFound(() => saveSchedule(b, { campaignId: message.id, rule: MONTHLY }, 't', AT));
  assert.equal(getSchedule(a, schedule.id, AT).id, schedule.id);
  assert.equal(getCampaign(a, message.id).name, 'Alpha sale');
  shared.close();
});

test('flyers', () => {
  COVERED.add('flyers');
  const { shared, a, b } = two();
  const flyer = saveFlyer(a, { name: 'Alpha flyer', doc: doc() }, 't');
  assert.deepEqual(listFlyers(b), []);
  notFound(() => getFlyer(b, flyer.id));
  notFound(() => saveFlyer(b, { name: 'x', doc: doc() }, 't', flyer.id));
  notFound(() => deleteFlyer(b, flyer.id, 't'));
  assert.equal(getFlyer(a, flyer.id).name, 'Alpha flyer');
  shared.close();
});

test('media', async () => {
  COVERED.add('media');
  const { shared, a, b } = two();
  const photo = await addPhoto(a, 'red.png', await png('#ff0000'), 't');
  assert.deepEqual(listMedia(b), []);
  await assert.rejects(photoThumbnail(b, photo.id), (e: unknown) => e instanceof UserError && e.status === 404);
  notFound(() => deleteMedia(b, photo.id, 't'));
  // The same picture in the other workspace is its own copy, not a shared one.
  const copy = await addPhoto(b, 'red.png', await png('#ff0000'), 't');
  assert.notEqual(copy.id, photo.id);
  assert.equal(listMedia(a).length, 1);
  shared.close();
});

test('social posts', () => {
  COVERED.add('social_posts');
  const { shared, a, b } = two();
  const draft = (text: string) => ({ content: text, destinations: [{ accountId: 1 }], scheduledAt: AT + 86_400_000 });
  const post = saveDraft(a, draft('Alpha post'), 't');
  assert.deepEqual(listPosts(b), []);
  notFound(() => getPost(b, post.id));
  notFound(() => saveDraft(b, draft('Hijack'), 't', post.id));
  assert.equal(getPost(a, post.id).content, 'Alpha post');
  assert.equal(listPosts(a).length, 1);
  shared.close();
});

test('release campaigns', () => {
  COVERED.add('social_releases');
  const { shared, a, b } = two();
  const release = saveRelease(a, { app: 'Demo', version: '1.0.0', gates: { web: { store: 'manual' } }, posts: [{ key: 'one', platforms: ['web'], parts: [{ network: 'x', text: 'Hi' }] }] }, 't', AT);
  assert.deepEqual(listReleases(b, AT), []);
  notFound(() => getRelease(b, release.id, AT));
  notFound(() => cancelRelease(b, release.id, 't', AT));
  notFound(() => markLive(b, release.id, 'web', 't', AT));
  assert.equal(getRelease(a, release.id, AT).state, 'waiting');
  shared.close();
});

test('the tables covered above are exactly the tables that carry a workspace_id', () => {
  assert.deepEqual([...COVERED].sort(), workspaceTables());
});

test('separate database files: nothing is shared at all', () => {
  const x: DB = openDb(':memory:');
  const y: DB = openDb(':memory:');
  createContact(x, { firstName: 'Only in x' }, 't');
  assert.deepEqual(listContacts(y), []);
  x.close();
  y.close();
});
