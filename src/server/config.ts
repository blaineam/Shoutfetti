import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export interface Config {
  /** The exact address people type, e.g. https://desk.example.com. Passkeys are tied to it. */
  origin: string;
  rpID: string;
  port: number;
  host: string;
  dataDir: string;
  backupDir: string;
  webDir: string;
  /** Where Twilio's API is. Only ever changed to a pretend one on this computer, for testing. */
  twilioApi: string;
  simulated: boolean;
  /** Where SmartPost's API is. Only ever changed to a pretend one on this computer. */
  smartpostApi: string;
  socialSimulated: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.SHOUTFETTI_PORT || 8787);
  const url = new URL(env.SHOUTFETTI_ORIGIN || `http://localhost:${port}`);
  const local = url.hostname === 'localhost' || url.hostname.endsWith('.localhost');
  if (url.protocol !== 'https:' && !local) {
    throw new Error('SHOUTFETTI_ORIGIN must use https:// unless it is localhost.');
  }
  if (/^[\d.]+$|^\[/.test(url.hostname)) {
    throw new Error('Passkeys need a name, not an IP address. Use http://localhost or your domain.');
  }
  const twilioApi = new URL(env.SHOUTFETTI_TWILIO_API || 'https://api.twilio.com');
  const simulated = twilioApi.origin !== 'https://api.twilio.com';
  // The Twilio sign-in is sent to this address, so it may only be the real one or this computer.
  if (simulated && !['127.0.0.1', 'localhost'].includes(twilioApi.hostname)) {
    throw new Error('SHOUTFETTI_TWILIO_API can only point to a simulator on this computer.');
  }
  const smartpostApi = new URL(env.SHOUTFETTI_SMARTPOST_API || 'https://api.smartpostapp.com');
  const socialSimulated = smartpostApi.origin !== 'https://api.smartpostapp.com';
  // The SmartPost token is sent to this address, so it may only be the real one or this computer.
  if (socialSimulated && !['127.0.0.1', 'localhost'].includes(smartpostApi.hostname)) {
    throw new Error('SHOUTFETTI_SMARTPOST_API can only point to a simulator on this computer.');
  }
  const dataDir = resolve(env.SHOUTFETTI_DATA || join(homedir(), '.shoutfetti'));
  return {
    origin: url.origin,
    rpID: url.hostname,
    port,
    host: env.SHOUTFETTI_HOST || '127.0.0.1',
    dataDir,
    backupDir: resolve(env.SHOUTFETTI_BACKUPS || join(dataDir, 'backups')),
    webDir: resolve(import.meta.dirname, '../../web/dist'),
    twilioApi: twilioApi.origin,
    simulated,
    smartpostApi: smartpostApi.origin,
    socialSimulated,
  };
}
