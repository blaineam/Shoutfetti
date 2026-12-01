/** What the person said they want to use. The wizard only walks through these. */
export const FEATURES = ['social', 'email', 'texting'] as const;
export type Feature = (typeof FEATURES)[number];

export const WIZARD_STEPS = ['welcome', 'business', 'contacts', 'social', 'email', 'texting', 'done'] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];

export interface WizardState {
  finished: boolean;
  step: WizardStep;
  uses: Feature[];
}

export const stepsFor = (uses: Feature[]): WizardStep[] =>
  WIZARD_STEPS.filter((s) => !(FEATURES as readonly string[]).includes(s) || uses.includes(s as Feature));

export interface AddressStatus {
  origin: string;
  /** A real https address, which customers and Twilio could reach. */
  public: boolean;
  /** Whether that address answered when asked from this computer; null if it was not asked. */
  reachable: boolean | null;
}

export interface TwilioNumber {
  sid: string;
  number: string;
  name: string;
  sms: boolean;
  mms: boolean;
}

export interface WebhookState {
  /** Where Twilio sends this number's incoming texts now; empty if nowhere. */
  current: string;
  /** Where Shoutfetti needs them. */
  target: string;
  connected: boolean;
  /** Why Shoutfetti cannot set it for you, if it cannot. */
  blocked: string;
  warning: string;
}
