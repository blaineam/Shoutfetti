// The parts of connecting Twilio that Shoutfetti can do for you: finding your numbers and
// telling Twilio where to deliver incoming texts.
import { msg } from '../../shared/i18n/core.ts';
import type { TwilioNumber, WebhookState } from '../../shared/wizard.ts';
import { audit } from '../db.ts';
import { UserError } from '../normalize.ts';
import { twilioClient as client, type TextingContext } from './sender.ts';
import { savedCredentials } from './settings.ts';
import { type OwnedNumber, Twilio } from './twilio.ts';

const asUserError = async <T>(work: Promise<T>): Promise<T> => {
  try {
    return await work;
  } catch (error) {
    throw new UserError((error as Error).message, 409);
  }
};

/** Lists the numbers for details that have been typed in but not saved yet. */
export async function findNumbers(ctx: TextingContext, input: { accountSid?: string; authToken?: string }): Promise<TwilioNumber[]> {
  const accountSid = String(input.accountSid ?? '').trim();
  let authToken = String(input.authToken ?? '').trim();
  if (!/^AC[0-9a-fA-F]{32}$/.test(accountSid)) throw new UserError(msg('The Account SID starts with AC and has 34 characters.'));
  if (!authToken) {
    // The saved token is only ever used with the account it was saved for.
    const saved = savedCredentials(ctx.db);
    if (saved?.accountSid === accountSid) authToken = ctx.box.open(saved.sealedToken);
  }
  if (!authToken) throw new UserError(msg('Enter the Auth Token.'));
  const found = await asUserError(new Twilio({ accountSid, authToken, sender: '', number: '' }, ctx.config.twilioApi).numbers());
  return found.map(({ sid, number, name, sms, mms }) => ({ sid, number, name, sms, mms }));
}

async function ownNumber(ctx: TextingContext): Promise<{ twilio: Twilio; owned: OwnedNumber }> {
  const twilio = client(ctx);
  if (!twilio) throw new UserError(msg('Enter your Twilio account details first.'), 409);
  const owned = (await asUserError(twilio.numbers())).find((n) => n.number === twilio.credentials.number);
  if (!owned) throw new UserError(msg('That number is not on this Twilio account.'), 409);
  return { twilio, owned };
}

function describe(ctx: TextingContext, owned: OwnedNumber, usesService: boolean): WebhookState {
  const target = `${ctx.config.publicOrigin}/hooks/twilio/inbound`;
  let blocked = '';
  if (!ctx.config.simulated && !ctx.config.publicOrigin.startsWith('https://')) {
    blocked = msg('Twilio can only reach a public https address. Run "npm run setup" on the computer to add one.');
  } else if (owned.smsApplicationSid) {
    blocked = msg('This number is controlled by a Twilio application, which overrides this setting. Remove it from the number in Twilio first.');
  }
  return {
    current: owned.smsUrl, target, blocked,
    connected: !owned.smsApplicationSid && owned.smsUrl === target && owned.smsMethod.toUpperCase() === 'POST',
    warning: usesService ? msg('You send through a Messaging Service. Its own incoming-message settings in Twilio can override this one. Check them there.') : '',
  };
}

const usesService = (ctx: TextingContext) => Boolean(savedCredentials(ctx.db)?.sender.startsWith('MG'));

export async function webhookState(ctx: TextingContext): Promise<WebhookState> {
  return describe(ctx, (await ownNumber(ctx)).owned, usesService(ctx));
}

/**
 * Points the number at Shoutfetti. `replacing` must be what the person was shown as the current
 * address, so another app's connection is never replaced without their knowing.
 */
export async function connectWebhook(ctx: TextingContext, replacing: unknown, actor: string): Promise<WebhookState> {
  const { twilio, owned } = await ownNumber(ctx);
  const state = describe(ctx, owned, usesService(ctx));
  if (state.blocked) throw new UserError(state.blocked, 409);
  if (state.connected) return state;
  if (replacing !== owned.smsUrl) {
    throw new UserError(msg('This number’s settings in Twilio changed. Look at them again before connecting.'), 409);
  }
  await asUserError(twilio.setSmsWebhook(owned.sid, state.target));
  audit(ctx.db, actor, 'texting.webhook', `replaced ${owned.smsUrl ? 'another address' : 'nothing'}`);
  return webhookState(ctx);
}
