// Builds the Shoutfetti shortcut for an iPhone and signs it with Apple's own tool (macOS only).
//   node scripts/make-shortcut.ts            writes assets/Shoutfetti.shortcut
//
// The shortcut holds no address or key of its own. On import it asks for the setup code that Shoutfetti
// shows once ("https://address|key"), so one signed file serves every installation.
//
// It does three things: when run by hand it asks Shoutfetti for texts and sends them; when run by the
// Messages automation it first passes the incoming message on; and after each text it reports how it went.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Value = string | number | boolean | Value[] | { [key: string]: Value };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function plist(v: Value, pad = ''): string {
  if (typeof v === 'string') return `${pad}<string>${esc(v)}</string>\n`;
  if (typeof v === 'boolean') return `${pad}<${v}/>\n`;
  if (typeof v === 'number') return Number.isInteger(v) ? `${pad}<integer>${v}</integer>\n` : `${pad}<real>${v}</real>\n`;
  if (Array.isArray(v)) return `${pad}<array>\n${v.map((x) => plist(x, `${pad}  `)).join('')}${pad}</array>\n`;
  return `${pad}<dict>\n${Object.entries(v).map(([k, x]) => `${pad}  <key>${esc(k)}</key>\n${plist(x, `${pad}  `)}`).join('')}${pad}</dict>\n`;
}

// ---- Building blocks ---------------------------------------------------------------------------------
type Ref = { uuid: string; name: string } | { variable: string; property?: string };
const out = (uuid: string, name: string): Ref => ({ uuid, name });
const loopItem: Ref = { variable: 'Repeat Item' };
const inputVar: Ref = { variable: 'ExtensionInput' };

const attachment = (r: Ref): Value => {
  if ('uuid' in r) return { Type: 'ActionOutput', OutputUUID: r.uuid, OutputName: r.name };
  const base: Record<string, Value> = r.variable === 'ExtensionInput' ? { Type: 'ExtensionInput' } : { Type: 'Variable', VariableName: r.variable };
  return r.property ? { ...base, Aggrandizements: [{ Type: 'WFPropertyVariableAggrandizement', PropertyName: r.property }] } : base;
};
/** A value that is one variable, as a parameter such as "the input". */
const token = (r: Ref): Value => ({ Value: attachment(r), WFSerializationType: 'WFTextTokenAttachment' });
/** Text mixing words and variables: "￼" marks where each variable goes. */
function textOf(...parts: Array<string | Ref>): Value {
  let string = '';
  const attachments: Record<string, Value> = {};
  for (const part of parts) {
    if (typeof part === 'string') string += part;
    else { attachments[`{${string.length}, 1}`] = attachment(part); string += '￼'; }
  }
  return { Value: { string, attachmentsByRange: attachments }, WFSerializationType: 'WFTextTokenString' };
}
const field = (key: string, value: Value, type = 0): Value => ({ WFItemType: type, WFKey: textOf(key), WFValue: value });
const dictionary = (...items: Value[]): Value => ({ Value: { WFDictionaryFieldValueItems: items }, WFSerializationType: 'WFDictionaryFieldValue' });

const action = (id: string, parameters: Record<string, Value>): Value => ({ WFWorkflowActionIdentifier: `is.workflow.actions.${id}`, WFWorkflowActionParameters: parameters });

const actions: Value[] = [];
const questions: Value[] = [];
const add = (id: string, parameters: Record<string, Value>, uuid?: string): string => {
  const made = uuid ?? randomUUID().toUpperCase();
  actions.push(action(id, { UUID: made, ...parameters }));
  return made;
};

// ---- The shortcut ------------------------------------------------------------------------------------
// 1. Read the setup code: "address|key".
const code = add('gettext', { WFTextActionText: '' });
questions.push({ ParameterKey: 'WFTextActionText', Category: 'Parameter', ActionIndex: 0, Text: 'Paste the setup code Shoutfetti showed you.', DefaultValue: '' });
const parts = add('text.split', { WFTextSeparator: 'Custom', WFTextCustomSeparator: '|', text: token(out(code, 'Text')) });
const address = add('getitemfromlist', { WFItemSpecifier: 'First Item', WFInput: token(out(parts, 'Split Text')) });
const key = add('getitemfromlist', { WFItemSpecifier: 'Last Item', WFInput: token(out(parts, 'Split Text')) });
const A = out(address, 'Item from List');
const K = out(key, 'Item from List');
const headers = dictionary(field('Authorization', textOf('Bearer ', K)), field('Content-Type', textOf('application/json')));
const post = (path: string, body: Value, uuid?: string) => add('downloadurl', {
  WFURL: textOf(A, path), WFHTTPMethod: 'POST', WFHTTPBodyType: 'JSON', ShowHeaders: true, WFHTTPHeaders: headers, WFJSONValues: body,
}, uuid);

// 2. When a message started this, pass it on first. (By hand there is no input, and this is skipped.)
const ifGroup = randomUUID().toUpperCase();
actions.push(action('conditional', { GroupingIdentifier: ifGroup, WFControlFlowMode: 0, WFCondition: 'Has Any Value', WFInput: { Type: 'Variable', Variable: token(inputVar) } }));
post('/hooks/phone/incoming', dictionary(
  field('from', textOf({ variable: 'ExtensionInput', property: 'Sender' })),
  field('body', textOf({ variable: 'ExtensionInput', property: 'Content' })),
));
actions.push(action('conditional', { GroupingIdentifier: ifGroup, WFControlFlowMode: 2, UUID: randomUUID().toUpperCase() }));

// 3. Ask for texts, up to five rounds of ten, sending each and saying how it went.
const rounds = randomUUID().toUpperCase();
add('repeat.count', { GroupingIdentifier: rounds, WFControlFlowMode: 0, WFRepeatCount: 5 });
const next = post('/hooks/phone/next', dictionary(field('max', textOf('10'), 3)));
const texts = add('getvalueforkey', { WFDictionaryKey: 'texts', WFInput: token(out(next, 'Contents of URL')) });
const wait = add('getvalueforkey', { WFDictionaryKey: 'waitSeconds', WFInput: token(out(next, 'Contents of URL')) });
const each = randomUUID().toUpperCase();
add('repeat.each', { GroupingIdentifier: each, WFControlFlowMode: 0, WFInput: token(out(texts, 'Dictionary Value')) });
const to = add('getvalueforkey', { WFDictionaryKey: 'to', WFInput: token(loopItem) });
const body = add('getvalueforkey', { WFDictionaryKey: 'body', WFInput: token(loopItem) });
const id = add('getvalueforkey', { WFDictionaryKey: 'id', WFInput: token(loopItem) });
add('sendmessage', {
  WFSendMessageContent: textOf(out(body, 'Dictionary Value')),
  WFSendMessageActionRecipients: { Value: { Type: 'ActionOutput', OutputUUID: to, OutputName: 'Dictionary Value' }, WFSerializationType: 'WFTextTokenAttachment' },
  ShowWhenRun: false,
});
post('/hooks/phone/done', dictionary(field('id', textOf(out(id, 'Dictionary Value')), 3), field('ok', { Value: true, WFSerializationType: 'WFNumberSubstitutableState' }, 4)));
add('delay', { WFDelayTime: token(out(wait, 'Dictionary Value')) });
actions.push(action('repeat.each', { GroupingIdentifier: each, WFControlFlowMode: 2, UUID: randomUUID().toUpperCase() }));
// Nothing more to send: stop asking.
const countUuid = add('count', { Input: token(out(texts, 'Dictionary Value')) });
const none = randomUUID().toUpperCase();
actions.push(action('conditional', { GroupingIdentifier: none, WFControlFlowMode: 0, WFCondition: 'Equals', WFNumberValue: '0', WFInput: { Type: 'Variable', Variable: token(out(countUuid, 'Count')) } }));
add('exit', {});
actions.push(action('conditional', { GroupingIdentifier: none, WFControlFlowMode: 2, UUID: randomUUID().toUpperCase() }));
actions.push(action('repeat.count', { GroupingIdentifier: rounds, WFControlFlowMode: 2, UUID: randomUUID().toUpperCase() }));

const workflow: Value = {
  WFWorkflowActions: actions,
  WFWorkflowClientRelease: '2.0',
  WFWorkflowClientVersion: '900',
  WFWorkflowMinimumClientVersion: 900,
  WFWorkflowMinimumClientVersionString: '900',
  WFWorkflowIcon: { WFWorkflowIconStartColor: 4282601983, WFWorkflowIconGlyphNumber: 59511 },
  WFWorkflowImportQuestions: questions,
  WFWorkflowInputContentItemClasses: ['WFStringContentItem', 'WFMessageContentItem'],
  WFWorkflowTypes: [],
  WFWorkflowHasShortcutInputVariables: true,
};

/** The shortcut as data, before it is written out, so a test can read it. */
export const shortcutWorkflow = workflow as { WFWorkflowActions: Array<{ WFWorkflowActionIdentifier: string; WFWorkflowActionParameters: Record<string, any> }>; WFWorkflowImportQuestions: Array<Record<string, any>> };

export const shortcutPlist = (): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${plist(workflow)}</plist>\n`;

if (import.meta.url === `file://${process.argv[1]}`) {
  const folder = mkdtempSync(join(tmpdir(), 'shortcut-'));
  try {
    const source = join(folder, 'Shoutfetti.shortcut');
    writeFileSync(source, shortcutPlist());
    execFileSync('plutil', ['-lint', source], { stdio: 'inherit' });
    const result = process.argv[2] ?? 'assets/Shoutfetti.shortcut';
    // "anyone" lets people who are not signed in as the author import it.
    execFileSync('shortcuts', ['sign', '--mode', 'anyone', '--input', source, '--output', result], { stdio: 'inherit' });
    console.log(`Wrote ${result}`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
