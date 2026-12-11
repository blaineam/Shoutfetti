// Links to where each value is obtained, a "get set up" checklist, and what works before the network approves anything.
// All of it comes from src/shared/networkLinks.ts, the same data the guide pages are made from.
import { useState } from 'react';
import { NETWORK_HELP, type Link, type NetworkId } from '../../../src/shared/networkLinks.ts';
import { REDIRECT_KIND } from '../../../src/shared/desktop.ts';
import { useDesktop } from '../desktop.ts';
import { t, tm } from '../i18n.ts';

const External = ({ link, children }: { link: Link; children: React.ReactNode }) => (
  <a href={link.url} target="_blank" rel="noopener noreferrer">{children}</a>
);

/** A small link next to one field, to the page where its value is found. */
export function FieldHelp({ network, field }: { network: NetworkId; field: string }) {
  const found = NETWORK_HELP[network].fields.find((f) => f.field === field);
  return found ? <small className="field-help"><External link={found.link}>{tm(found.label)}</External></small> : null;
}

export function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="copy" onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 2000); }); }}>
      {done ? t('Copied') : t('Copy')}
    </button>
  );
}

const Unverified = ({ link }: { link: Link }) => (link.checked ? null : <span className="muted"> ({t('not verified')})</span>);

/** In the desktop app: whether this network takes this computer's address, and what to do if it does not. */
function DesktopRedirect({ network, redirectUri }: { network: NetworkId; redirectUri?: string }) {
  const desktop = useDesktop();
  const kind = REDIRECT_KIND[network];
  if (!desktop || kind === 'none' || !redirectUri) return null;
  const relay = Boolean(desktop.redirectBase);
  return (
    <p className="muted">
      {relay
        ? t('Sign-in returns go through your own https page, so register the address above exactly as shown.')
        : kind === 'loopback' ? t('This network accepts the address above, which is on this computer.')
        : kind === 'ip' ? t('This network wants 127.0.0.1 instead of localhost, so the address above uses it. Register it exactly as shown.')
        : kind === 'dev' ? t('This address works while your app is in development mode. Once it is live, the network needs an https address: set up the relay page under Settings, then register the new address.')
        : t('This network needs an https address. Set up the relay page under Settings, then register the address it shows.')}
    </p>
  );
}

export function SetupHelp({ network, redirectUri, open = false }: { network: NetworkId; redirectUri?: string; open?: boolean }) {
  const help = NETWORK_HELP[network];
  return (
    <details className="setup-help" open={open}>
      <summary>{t('Get set up')}: <strong>{tm(help.status)}</strong></summary>
      <ol>
        {help.steps.map((s) => (
          <li key={s.text}>
            {s.link ? <External link={s.link}>{tm(s.text)}</External> : tm(s.text)}{s.link && <Unverified link={s.link} />}
            {s.copyRedirect && redirectUri && <> <code className="secret">{redirectUri}</code> <CopyButton text={redirectUri} /></>}
          </li>
        ))}
      </ol>
      <DesktopRedirect network={network} redirectUri={redirectUri} />
      <details className="allowed">
      <summary>{t('What this network allows')}</summary>
      <h4>{t('What works right away')}</h4>
      <ul>{help.works.map((c) => <li key={c.text}>{tm(c.text)} <External link={c.docs}>{t('Source')}</External><Unverified link={c.docs} /></li>)}</ul>
      <h4>{t('What needs approval first')}</h4>
      {help.needsApproval.length
        ? <ul>{help.needsApproval.map((c) => <li key={c.text}>{tm(c.text)} <External link={c.docs}>{t('Source')}</External><Unverified link={c.docs} /></li>)}</ul>
        : <p className="muted">{t('Nothing.')}</p>}
      </details>
    </details>
  );
}
