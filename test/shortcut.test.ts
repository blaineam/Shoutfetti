// The iPhone shortcut, run without an iPhone: a small interpreter reads the shortcut's own actions and runs them against the real
// app, the way the Shortcuts app would. This proves the shortcut asks for the right things and says the right things back. It
// cannot prove that iOS itself accepts the file, or lets "Send Message" run without a tap: that needs a real iPhone.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { shortcutWorkflow } from '../scripts/make-shortcut.ts';
import { createApp } from '../src/server/app.ts';
import { planSend, saveCampaign } from '../src/server/campaigns.ts';
import { loadConfig } from '../src/server/config.ts';
import { createContact, getContact, seedOptIn } from '../src/server/contacts.ts';
import { flyerTemplates } from '../src/server/flyer-templates.ts';
import { saveFlyer } from '../src/server/flyers.ts';
import { DEFAULT_STYLE_KIT } from '../src/shared/flyer.ts';
import { openDb } from '../src/server/db.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { saveSettings } from '../src/server/settings.ts';
import { startSend } from '../src/server/texting/campaign-send.ts';
import { receive } from '../src/server/texting/inbound.ts';
import { pairPhone } from '../src/server/texting/phone.ts';
import { Sender } from '../src/server/texting/sender.ts';
import { saveTextingSettings } from '../src/server/texting/settings.ts';
import { makeContext, setLive } from '../src/server/texting/status.ts';

const ORIGIN = 'https://shoutfetti.test';
const NOON = Date.parse('2027-03-17T17:00:00Z');

interface Ran { sent: Array<{ to: string; body: string; picture?: number }>; waits: number[]; requests: string[] }

/** Runs the shortcut's actions in order, the way the Shortcuts app does. `input` is what an automation hands it. */
async function runShortcut(request: (url: string, init: RequestInit) => Response | Promise<Response>, setup: string, input: { Sender: string; Content: string } | null): Promise<Ran> {
  const ran: Ran = { sent: [], waits: [], requests: [] };
  const outputs = new Map<string, unknown>();
  const loop: unknown[] = [];
  const resolve = (token: any): unknown => {
    const a = token?.Value ?? token;
    if (!a || typeof a !== 'object') return a;
    let value: unknown;
    if (a.Type === 'ActionOutput') {
      assert.ok(outputs.has(a.OutputUUID), `an action uses a result (${a.OutputName}) that nothing has made yet`);
      value = outputs.get(a.OutputUUID);
    } else if (a.Type === 'ExtensionInput') value = input;
    else if (a.Type === 'Variable' && a.VariableName === 'Repeat Item') value = loop.at(-1);
    else if (a.Type === 'Variable') value = outputs.get(a.VariableName);
    for (const g of a.Aggrandizements ?? []) value = (value as Record<string, unknown> | null)?.[g.PropertyName];
    return value;
  };
  let attached = 0;
  const text = (token: any): string => {
    if (typeof token === 'string') return token;
    const v = token.Value;
    let out = '';
    let index = 0;
    for (const char of v.string as string) {
      if (char === '￼') {
        const value = resolve(v.attachmentsByRange[`{${index}, 1}`]);
        // A picture in a message is sent with it, not written into it.
        if (value && typeof value === 'object' && 'file' in value) attached = (value as { file: Uint8Array }).file.length;
        else out += String(value);
      }
      else out += char;
      index += char.length;
    }
    return out;
  };
  const dictionary = (field: any): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const item of field.Value.WFDictionaryFieldValueItems) {
      const value = text(item.WFValue?.Value?.string === undefined && typeof item.WFValue?.Value === 'boolean' ? String(item.WFValue.Value) : item.WFValue);
      out[text(item.WFKey)] = item.WFItemType === 3 ? Number(value) : item.WFItemType === 4 ? value === 'true' : value;
    }
    return out;
  };
  const actions = shortcutWorkflow.WFWorkflowActions;
  // The question asked on import fills in the first action's text.
  const question = shortcutWorkflow.WFWorkflowImportQuestions[0]!;
  const filled = actions.map((a, i) => (i === question.ActionIndex ? { ...a, WFWorkflowActionParameters: { ...a.WFWorkflowActionParameters, [question.ParameterKey]: setup } } : a));

  /** Index of the matching end, and (for an if) the otherwise, of a block that starts at `start`. */
  const blockEnd = (start: number) => {
    const group = filled[start]!.WFWorkflowActionParameters.GroupingIdentifier;
    return filled.findIndex((a, i) => i > start && a.WFWorkflowActionParameters.GroupingIdentifier === group && a.WFWorkflowActionParameters.WFControlFlowMode === 2);
  };
  let stopped = false;
  const run = async (from: number, to: number): Promise<void> => {
    for (let i = from; i < to && !stopped; i++) {
      const action = filled[i]!;
      const id = action.WFWorkflowActionIdentifier.replace('is.workflow.actions.', '');
      const p = action.WFWorkflowActionParameters;
      const give = (value: unknown) => p.UUID && outputs.set(p.UUID, value);
      if (id === 'gettext') give(text(p.WFTextActionText));
      else if (id === 'text.split') give(text(resolve(p.text)).split(p.WFTextCustomSeparator));
      else if (id === 'getitemfromlist') {
        const list = resolve(p.WFInput) as unknown[];
        give(p.WFItemSpecifier === 'First Item' ? list[0] : list.at(-1));
      } else if (id === 'downloadurl') {
        const headers = Object.fromEntries(Object.entries(dictionary(p.WFHTTPHeaders)).map(([k, v]) => [k, String(v)]));
        const url = text(p.WFURL);
        ran.requests.push(url);
        if (p.WFHTTPMethod === 'GET') {
          const response = await request(url, { method: 'GET', headers });
          assert.equal(response.status, 200, `the picture could not be fetched: ${url}`);
          give({ file: new Uint8Array(await response.arrayBuffer()) });
        } else {
          const response = await request(url, { method: p.WFHTTPMethod, headers, body: JSON.stringify(dictionary(p.WFJSONValues)) });
          give(await response.json().catch(() => ({})));
        }
      } else if (id === 'getvalueforkey') give((resolve(p.WFInput) as Record<string, unknown>)?.[p.WFDictionaryKey]);
      else if (id === 'sendmessage') {
        attached = 0;
        const body = text(p.WFSendMessageContent);
        ran.sent.push({ to: String(resolve(p.WFSendMessageActionRecipients)), body: attached ? body.replace(/\n$/, '') : body, ...(attached ? { picture: attached } : {}) });
      } else if (id === 'delay') ran.waits.push(Number(resolve(p.WFDelayTime)));
      else if (id === 'count') give(((resolve(p.Input) as unknown[] | undefined) ?? []).length);
      else if (id === 'exit') stopped = true;
      else if (id === 'conditional') {
        const end = blockEnd(i);
        const value = resolve(p.WFInput?.Variable ?? p.WFInput);
        const pass = p.WFCondition === 'Has Any Value' ? value !== undefined && value !== null && value !== '' : p.WFCondition === 'Equals' ? String(value) === String(p.WFNumberValue) : false;
        if (pass) await run(i + 1, end);
        i = end;
      } else if (id === 'repeat.count') {
        const end = blockEnd(i);
        for (let n = 0; n < Number(p.WFRepeatCount) && !stopped; n++) await run(i + 1, end);
        i = end;
      } else if (id === 'repeat.each') {
        const end = blockEnd(i);
        for (const item of (resolve(p.WFInput) as unknown[]) ?? []) {
          if (stopped) break;
          loop.push(item);
          await run(i + 1, end);
          loop.pop();
        }
        i = end;
      } else assert.fail(`the shortcut uses an action the test does not know: ${id}`);
    }
  };
  await run(0, filled.length);
  return ran;
}

async function world(t: TestContext) {
  try { t.mock.timers.enable({ apis: ['Date'], now: NOON }); } catch { t.mock.timers.setTime(NOON); }
  const folder = mkdtempSync(join(tmpdir(), 'shortcut-'));
  const db = openDb(':memory:');
  const config = loadConfig({ SHOUTFETTI_DATA: folder, SHOUTFETTI_ORIGIN: ORIGIN });
  const box = new SecretBox(randomBytes(32));
  const ctx = makeContext(db, config, box, receive, () => Date.now());
  saveSettings(db, { businessName: 'Test Co', smsFooter: 'Test Co. Reply STOP to unsubscribe.' }, 't');
  saveTextingSettings(db, { contactEmail: 'owner@example.com', timeZones: ['America/Chicago'], sendVia: 'phone', secondsBetween: 1, dailyCap: 500 }, 't');
  const sender = new Sender(ctx);
  void sender;
  const app = createApp(db, config, box, ctx);
  t.after(() => { db.close(); rmSync(folder, { recursive: true, force: true }); });
  const key = pairPhone(db, 't');
  const request = (url: string, init: RequestInit) => app.request(url, { ...init, headers: { host: 'shoutfetti.test', ...(init.headers as Record<string, string>) } });
  const setup = `${ORIGIN}|${key}`;
  await request(`${ORIGIN}/hooks/phone/next`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: '{}' });
  await request(`${ORIGIN}/hooks/phone/incoming`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ from: '+12025550999', body: 'hello' }) });
  setLive(db, config, true, true, 't');
  const person = (name: string, phone: string) => {
    const c = createContact(db, { firstName: name, phone }, 't');
    seedOptIn(db, c.id, 'sms');
    return c;
  };
  const send = (text = 'Big news!', flyerId?: number) => {
    const c = saveCampaign(db, { name: 'News', parts: [{ type: 'text', text }], flyerId }, 't');
    return startSend(db, c.id, planSend(db, c.id, 't').planId, {}, 't', Date.now());
  };
  const rows = () => db.prepare("SELECT to_phone, status FROM outbox WHERE kind = 'campaign' ORDER BY id").all();
  const flyer = () => saveFlyer(db, { name: 'Sale', doc: flyerTemplates(DEFAULT_STYLE_KIT)[0]!.doc }, 't');
  return { db, request, setup, person, send, rows, flyer };
}

test('the shortcut is well formed: every result it uses is made before it is used, and every block closes', () => {
  const made = new Set<string>();
  const open = new Map<string, number>();
  for (const [i, action] of shortcutWorkflow.WFWorkflowActions.entries()) {
    const p = action.WFWorkflowActionParameters;
    const refs = JSON.stringify(p).match(/"OutputUUID":"([0-9A-F-]+)"/g) ?? [];
    for (const ref of refs) assert.ok(made.has(ref.slice(14, -1)), `action ${i} (${action.WFWorkflowActionIdentifier}) uses a result before it exists`);
    if (p.UUID) made.add(p.UUID);
    if (p.GroupingIdentifier) {
      const mode = p.WFControlFlowMode;
      open.set(p.GroupingIdentifier, (open.get(p.GroupingIdentifier) ?? 0) + (mode === 0 ? 1 : mode === 2 ? -1 : 0));
    }
  }
  assert.ok([...open.values()].every((n) => n === 0), 'every if and repeat has its end');
  // Loops one after the other and none inside another: the more it nests, the more a phone can misread.
  let depth = 0;
  let deepest = 0;
  for (const action of shortcutWorkflow.WFWorkflowActions) {
    const p = action.WFWorkflowActionParameters;
    if (!p.GroupingIdentifier) continue;
    depth += p.WFControlFlowMode === 0 ? 1 : p.WFControlFlowMode === 2 ? -1 : 0;
    deepest = Math.max(deepest, depth);
  }
  assert.equal(deepest, 1, 'loops one after the other, none nested in another');
  const loopStarts = shortcutWorkflow.WFWorkflowActions.filter((a) => a.WFWorkflowActionIdentifier.endsWith('repeat.each') && a.WFWorkflowActionParameters.WFControlFlowMode === 0);
  assert.equal(loopStarts.length, 2, 'one loop for words, one for words with a picture');
  assert.ok(loopStarts.every((l) => l.WFWorkflowActionParameters.UUID === undefined), 'the start of a loop has no UUID of its own, as Apple writes it');
  const inside = JSON.stringify(shortcutWorkflow.WFWorkflowActions.filter((a) => /"Repeat Item"/.test(JSON.stringify(a))).length);
  assert.equal(inside, '7', 'the steps that read each text refer to the loop item');
  const question = shortcutWorkflow.WFWorkflowImportQuestions[0]!;
  assert.equal(shortcutWorkflow.WFWorkflowActions[question.ActionIndex]!.WFWorkflowActionIdentifier, 'is.workflow.actions.gettext', 'the setup code goes where it is read');
  const text = JSON.stringify(shortcutWorkflow);
  assert.ok(!/sfp_|shoutfetti\.test|https?:\/\//.test(text.replace(/"WFURL"/g, '')), 'no address or key is built in');
});

test('run by hand, the shortcut sends everything it is given, reports each, waits between, and has nothing more the next time', async (t) => {
  const w = await world(t);
  for (let i = 0; i < 12; i++) w.person(`P${i}`, `+1202555${2000 + i}`);
  w.send('Big news!');
  const ran = await runShortcut(w.request, w.setup, null);
  assert.equal(ran.sent.length, 12, 'twelve texts, in one go');
  assert.ok(ran.sent.every((s) => s.body.startsWith('Big news!')));
  assert.deepEqual(new Set(ran.sent.map((s) => s.to)).size, 12);
  assert.ok(ran.waits.length === 12 && ran.waits.every((n) => n >= 5), 'it waits at least five seconds between texts');
  assert.deepEqual(w.rows().map((r) => r.status), Array(12).fill('sent'), 'each one was reported as sent');
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM inbox').get()!.n, 0, 'run by hand it passes on nothing, and the stranger\'s setup message was not kept');
  const again = await runShortcut(w.request, w.setup, null);
  assert.equal(again.sent.length, 0, 'nothing more to send');
  assert.equal(again.requests.filter((u) => u.endsWith('/hooks/phone/next')).length, 1, 'it asked once and heard nothing');
});

test('run by a message arriving, it passes the reply on first: a STOP ends texts to that person and is answered', async (t) => {
  const w = await world(t);
  const ana = w.person('Ana', '+12025550101');
  w.person('Bo', '+12025550102');
  w.send('Big news!');
  const ran = await runShortcut(w.request, w.setup, { Sender: '+12025550101', Content: 'STOP' });
  assert.equal(ran.requests[0]!.endsWith('/hooks/phone/incoming'), true, 'the message is passed on before anything else');
  assert.equal(getContact(w.db, ana.id).smsStatus, 'opted_out');
  const toAna = ran.sent.filter((s) => s.to === '+12025550101');
  assert.equal(toAna.length, 1);
  assert.match(toAna[0]!.body, /unsubscribed/i, 'the only thing Ana is sent is the confirmation');
  assert.deepEqual(ran.sent.filter((s) => s.body.startsWith('Big news')).map((s) => s.to), ['+12025550102']);
});

test('a reply that is not a STOP is passed on and is not answered with a campaign', async (t) => {
  const w = await world(t);
  w.person('Ana', '+12025550101');
  const ran = await runShortcut(w.request, w.setup, { Sender: '+12025550101', Content: 'Thanks, see you Friday' });
  assert.equal(ran.sent.length, 0);
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM inbox WHERE from_phone = ?').get('+12025550101')!.n, 1);
});

test('more than thirty waiting: one run sends thirty, and running it again sends the rest', async (t) => {
  const w = await world(t);
  for (let i = 0; i < 35; i++) w.person(`P${i}`, `+1202555${3000 + i}`);
  w.send('Big news!');
  assert.equal((await runShortcut(w.request, w.setup, null)).sent.length, 30);
  assert.equal((await runShortcut(w.request, w.setup, null)).sent.length, 5);
  assert.deepEqual(new Set(w.rows().map((r) => r.status)), new Set(['sent']));
});

test('a wrong setup code reaches nothing and sends nothing', async (t) => {
  const w = await world(t);
  w.person('Ana', '+12025550101');
  w.send();
  const ran = await runShortcut(w.request, `${ORIGIN}|sfp_${'x'.repeat(32)}`, null);
  assert.equal(ran.sent.length, 0);
  assert.deepEqual(w.rows().map((r) => r.status), ['queued']);
});

test('the Mac runner is a plain timed run of one shortcut, never faster than the floor, and refuses a blank name', async () => {
  const { runnerAgent, RUNNER_MIN_SECONDS } = await import('../src/setup/service.ts');
  const plist = runnerAgent('Shoutfetti & Co', 5, '/tmp/x.log');
  assert.match(plist, new RegExp(`<key>StartInterval</key><integer>${RUNNER_MIN_SECONDS}</integer>`));
  assert.match(plist, /<string>\/usr\/bin\/shortcuts<\/string><string>run<\/string><string>Shoutfetti &amp; Co<\/string>/);
  assert.ok(!plist.includes('KeepAlive'));
  assert.throws(() => runnerAgent('  ', 60, '/tmp/x.log'));
});

test('a flyer goes as a picture attached to the message, fetched with the key, and not as a link', async (t) => {
  const w = await world(t);
  w.person('Ana', '+12025550101');
  w.person('Bo', '+12025550102');
  w.send('Look at this!', w.flyer().id);
  const ran = await runShortcut(w.request, w.setup, null);
  assert.equal(ran.sent.length, 2);
  for (const sent of ran.sent) {
    assert.ok(sent.picture && sent.picture > 5000, 'a real picture is attached');
    assert.ok(!/https?:\/\//.test(sent.body), 'there is no link in the words');
    assert.ok(sent.body.startsWith('Look at this!'));
  }
  assert.equal(ran.requests.filter((u) => u.includes('/hooks/phone/picture/')).length, 2, 'the phone fetched each picture from Shoutfetti');
  assert.deepEqual(new Set(w.rows().map((r) => r.status)), new Set(['sent']), 'and each was reported as sent');
});

test('the picture is only given to the phone with its key, and a name that is not one is not found', async (t) => {
  const w = await world(t);
  w.person('Ana', '+12025550101');
  w.send('Look at this!', w.flyer().id);
  const ran = await runShortcut(w.request, w.setup, null);
  assert.equal(ran.sent.length, 1);
  const url = ran.requests.find((u) => u.includes('/hooks/phone/picture/'))!;
  const key = w.setup.split('|')[1]!;
  assert.equal((await w.request(url, { method: 'GET', headers: {} })).status, 401, 'without the key');
  assert.equal((await w.request(url, { method: 'GET', headers: { authorization: `Bearer sfp_${'x'.repeat(32)}` } })).status, 401, 'with a wrong key');
  assert.equal((await w.request(url, { method: 'GET', headers: { authorization: `Bearer ${key}` } })).status, 200, 'with the key');
  const none = `${ORIGIN}/hooks/phone/picture/${'a'.repeat(16)}.jpg`;
  assert.equal((await w.request(none, { method: 'GET', headers: { authorization: `Bearer ${key}` } })).status, 404);
  assert.equal((await w.request(`${ORIGIN}/hooks/phone/picture/..%2F..%2Fsecret`, { method: 'GET', headers: { authorization: `Bearer ${key}` } })).status, 404);
});

test('an older shortcut, which does not say it can attach a picture, is given the picture as a link and nothing it cannot send', async (t) => {
  const w = await world(t);
  w.person('Ana', '+12025550101');
  w.send('Look at this!', w.flyer().id);
  const key = w.setup.split('|')[1]!;
  const response = await w.request(`${ORIGIN}/hooks/phone/next`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ max: 30 }) });
  const given = await response.json() as { texts: Array<{ body: string; picture?: string }>; pictures: unknown[] };
  assert.equal(given.pictures.length, 0, 'nothing it would ignore and leave stuck');
  assert.equal(given.texts.length, 1);
  assert.match(given.texts[0]!.body, /^Look at this!\n[\s\S]*\nhttps:\/\/shoutfetti\.test\/m\/[\w-]+\.jpg$/);
});
