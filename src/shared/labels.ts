// Address labels on sheets of sticky labels, printed from a PDF at actual size.
import { msg } from './i18n/core.ts';

/** Measurements are in inches, from the edge of the paper. */
export interface Sheet {
  key: string;
  /** The names printed on the box, which all share this layout. */
  names: string;
  note: string;
  across: number;
  down: number;
  width: number;
  height: number;
  top: number;
  left: number;
  /** Left edge of one label to the left edge of the next in the row. */
  hPitch: number;
  /** Top edge of one label to the top edge of the next one down. */
  vPitch: number;
}

export const PAPER = {
  letter: { width: 8.5, height: 11, label: msg('US Letter (8.5 × 11 in)') },
  a4: { width: 8.268, height: 11.693, label: msg('A4 (210 × 297 mm)') },
} as const;
export type PaperName = keyof typeof PAPER;

const NOTES = {
  small: msg('Many small labels: return addresses and envelopes.'),
  medium: msg('Medium labels: envelopes and packages.'),
  large: msg('Large labels: boxes and bigger packages.'),
};

/**
 * Common Avery Letter sheets. Margins are centered on the paper, which matches how these sheets
 * are cut, and the spacing comes from Avery's published template measurements.
 */
export const SHEETS: Sheet[] = [
  { key: '5160', names: '5160, 5260, 5960, 8160', note: NOTES.small, across: 3, down: 10, width: 2.625, height: 1, top: 0.5, left: 0.1875, hPitch: 2.75, vPitch: 1 },
  { key: '5161', names: '5161, 5261, 8161', note: NOTES.small, across: 2, down: 10, width: 4, height: 1, top: 0.5, left: 0.15625, hPitch: 4.1875, vPitch: 1 },
  { key: '5162', names: '5162, 5262, 8162', note: NOTES.medium, across: 2, down: 7, width: 4, height: 1.3333, top: 0.8333, left: 0.15625, hPitch: 4.1875, vPitch: 1.3333 },
  { key: '5163', names: '5163, 5263, 5963, 8163', note: NOTES.medium, across: 2, down: 5, width: 4, height: 2, top: 0.5, left: 0.15625, hPitch: 4.1875, vPitch: 2 },
  { key: '5164', names: '5164, 5264, 8164', note: NOTES.large, across: 2, down: 3, width: 4, height: 3.3333, top: 0.5, left: 0.15625, hPitch: 4.1875, vPitch: 3.3333 },
];

export const sheetByKey = (key: string): Sheet | undefined => SHEETS.find((s) => s.key === key);

/** A label's picture is drawn at this many dots per inch. */
export const DPI = 300;

export const MESSAGES = {
  special: msg('Special delivery!'),
  smile: msg('Open with a smile'),
  care: msg('Handle with love'),
  thanks: msg('Thank you!'),
  birthday: msg('Happy birthday!'),
  hello: msg('Hello from me to you'),
} as const;
export type MessageKey = keyof typeof MESSAGES;

export interface AddressFields {
  name: string;
  street: string;
  street2: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
}

export const emptyAddress = (): AddressFields => ({ name: '', street: '', street2: '', city: '', region: '', postalCode: '', country: '' });

/** The shape of a sheet of labels the person describes themselves, for boxes not listed. */
export interface CustomSheet {
  across: number;
  down: number;
  width: number;
  height: number;
  top: number;
  left: number;
  hPitch: number;
  vPitch: number;
}

export interface LabelJob {
  kind: 'return' | 'shipping';
  /** A listed sheet's key, or 'custom'. */
  sheet: string;
  custom?: CustomSheet;
  paper: PaperName;
  theme: string;
  message: MessageKey | '';
  from: AddressFields;
  /** Shipping: print the return address small on each label, when there is room. */
  showFrom: boolean;
  /** Shipping: who to address. */
  contactIds: number[];
  /** Shipping: one address typed in by hand, used when no contacts or list are given. */
  to: AddressFields;
  /** Shipping: a list of addresses, from a CSV file on the command line. */
  recipients: AddressFields[];
  /** How many of each (return address labels: how many in all, 0 for the whole sheet). */
  copies: number;
  /** On a sheet already partly used: the first free label, counting from 1 across and then down. */
  startAt: number;
  /** Outline every label, for a test print on plain paper. */
  outlines: boolean;
}

export const defaultJob = (): LabelJob => ({
  kind: 'return', sheet: '5160', paper: 'letter', theme: 'spring-bloom', message: '', from: emptyAddress(), showFrom: true,
  contactIds: [], to: emptyAddress(), recipients: [], copies: 0, startAt: 1, outlines: false,
});

export interface LabelProblem { label: string; message: string }

export interface LabelPreview {
  /** One picture of each sheet, small. */
  sheets: string[];
  labels: number;
  sheetCount: number;
  /** Anyone left out, and why. */
  skipped: LabelProblem[];
  notes: string[];
}
