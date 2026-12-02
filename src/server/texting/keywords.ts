export type Keyword = 'stop' | 'help' | 'join' | 'start' | 'yes';

// The opt-out words in Twilio's Messaging Policy and Advanced Opt-Out guide, plus spaced forms.
const WORDS: Record<string, Keyword> = {
  STOP: 'stop', STOPALL: 'stop', 'STOP ALL': 'stop', UNSUBSCRIBE: 'stop', CANCEL: 'stop', END: 'stop',
  QUIT: 'stop', REVOKE: 'stop', OPTOUT: 'stop', 'OPT OUT': 'stop', 'OPT-OUT': 'stop',
  HELP: 'help', INFO: 'help', JOIN: 'join', START: 'start', UNSTOP: 'start', YES: 'yes', Y: 'yes',
  // The same intentions in the other supported languages.
  PARAR: 'stop', ALTO: 'stop', BAJA: 'stop', ARRÊT: 'stop', ARRET: 'stop', STOPP: 'stop', ABMELDEN: 'stop', ANNULLA: 'stop',
  SAIR: 'stop', 停止: 'stop', 退订: 'stop', 配信停止: 'stop', 수신거부: 'stop', 그만: 'stop',
  JA: 'yes', SÍ: 'yes', SI: 'yes', SÌ: 'yes', OUI: 'yes', SIM: 'yes', はい: 'yes', 네: 'yes', 예: 'yes', 是: 'yes',
};

const normalized = (body: string) => body.normalize('NFKC').toUpperCase().replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '').replace(/\s+/g, ' ');

export function keywordOf(body: string): Keyword | null {
  const text = normalized(body);
  if (Object.hasOwn(WORDS, text)) return WORDS[text]!;
  // "Stop please" and "STOP. Thanks" are meant as STOP. Err toward opting out.
  return /^STOP\b/.test(text) && /^STOP[^A-Z]+(PLEASE|PLS|PLZ|THANKS|THANK YOU|NOW|IT)$/.test(text) ? 'stop' : null;
}

const ASKS_TO_STOP = [
  /\b(stop|quit)\s+(texting|messaging|sending|contacting|bothering|these|the)\b/i,
  /\b(do\s*n[o’']?t|do not|never)\s+(text|message|contact|send)\b/i,
  /\b(unsubscribe|remove me|take me off|opt me out|opt out)\b/i,
  /\bno more (texts?|messages?)\b/i,
  /\bleave me alone\b/i,
  /^\W*stop\b/i,
  /\bplease stop\b/i,
  // Other languages: any of these puts the person on hold for the owner to read.
  /(no|dejen? de) (me )?(envíen|manden|escriban|enviar|mandar)/i, /(darme|dame|darse) de baja/i,
  /(arrêtez|arrête|ne m['’]envoyez plus|désabonn|désinscri)/i,
  /(keine (nachrichten|sms|e-?mails) mehr|abbestellen|nicht mehr (schreiben|senden))/i,
  /(non (mi )?(inviate|mandate|scrivete)|cancellami|disiscrivi)/i,
  /(não (me )?(envie|mande)|descadastr|parem? de (me )?(enviar|mandar))/i,
  /(配信停止|送らないで|やめてください|解除して)/, /(보내지\s*마|수신\s*거부|그만\s*보내)/, /(别再发|不要再发|取消订阅|退订|停止发送)/,
];

/** Not a keyword, but it sounds like someone who wants this to end. A person should look. */
export const soundsLikeStop = (body: string) => ASKS_TO_STOP.some((pattern) => pattern.test(body));
