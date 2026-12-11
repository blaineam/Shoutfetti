// Bundled for Node by test/ui-structure.test.ts so the real screens can be drawn to static HTML without a browser.
import { renderToStaticMarkup } from 'react-dom/server';
import type { SocialStatus } from '../src/shared/social.ts';
import { setHosted } from '../web/src/edition.ts';
import { ConnectShell } from '../web/src/pages/ConnectShell.tsx';
import { XConnect } from '../web/src/pages/XConnect.tsx';
import { PlanPanel } from '../web/src/pages/PlanPanel.tsx';
import { PLAN_FIXTURES, PLAN_OPEN_FIXTURE } from '../web/src/plan.ts';
import { Settings } from '../web/src/pages/Settings.tsx';
import { SocialAccounts } from '../web/src/pages/SocialAccounts.tsx';
import { EmptyState, SaveBar, Section, Steps } from '../web/src/ui.tsx';
import { Plug } from 'lucide-react';

export function settings(action: string, hosted: boolean): string {
  setHosted(hosted);
  return renderToStaticMarkup(<Settings action={action} />);
}

export function accounts(status: SocialStatus, hosted = false): string {
  setHosted(hosted);
  return renderToStaticMarkup(<SocialAccounts status={status} reload={() => undefined} />);
}

export function pieces(): Record<string, string> {
  return {
    empty: renderToStaticMarkup(<EmptyState icon={Plug} title="Nothing here">Do this</EmptyState>),
    section: renderToStaticMarkup(<Section title="A" hint="B" danger id="x">body</Section>),
    steps: renderToStaticMarkup(<Steps steps={[['One', true], ['Two', false], ['Three', false]]} />),
    saveClean: renderToStaticMarkup(<SaveBar dirty={false} busy={false} saved={false} onDiscard={() => undefined} />),
    saveDirty: renderToStaticMarkup(<SaveBar dirty busy={false} saved={false} onDiscard={() => undefined} />),
    shell: renderToStaticMarkup(<ConnectShell title="T" blurb="B" problem="Nope" steps={[['A', false]]}>x</ConnectShell>),
  };
}

export function xScreen(status: SocialStatus, hosted = false): string {
  setHosted(hosted);
  return renderToStaticMarkup(<XConnect status={status} reload={() => undefined} />);
}

export function planScreens(): Record<string, string> {
  return Object.fromEntries(Object.entries(PLAN_FIXTURES).map(([state, plan]) => [state, renderToStaticMarkup(<PlanPanel plan={plan} />)]));
}

export const planOpen = (): string => renderToStaticMarkup(<PlanPanel plan={PLAN_OPEN_FIXTURE} />);
export const planStore = (): string => renderToStaticMarkup(<PlanPanel plan={{ ...PLAN_FIXTURES.store, manageUrl: 'https://apps.apple.com/account/subscriptions', billingOpen: true, can: { checkout: false, portal: false } }} />);
export const planComp = (): string => renderToStaticMarkup(<PlanPanel plan={{ ...PLAN_OPEN_FIXTURE, complimentary: true }} />);
export const planOver = (): string => renderToStaticMarkup(<PlanPanel plan={{ ...PLAN_OPEN_FIXTURE, overQuota: true }} />);
export const planFirst = (): string => renderToStaticMarkup(<PlanPanel plan={{ ...PLAN_OPEN_FIXTURE, key: 'trial', state: 'trial', can: { checkout: true, portal: false } }} />);
