import type { StyleKit } from './flyer.ts';
import type { Part } from './template.ts';

export type Channel = 'sms' | 'email';
export type ConsentStatus = 'unknown' | 'pending' | 'opted_in' | 'opted_out' | 'undeliverable';

export interface ContactFields {
  firstName: string;
  lastName: string;
  preferredName: string;
  phone: string;
  email: string;
  /** Free-form on the way in; "1980-03-14" or "--03-14" on the way out. */
  birthday: string;
  street: string;
  city: string;
  region: string;
  postalCode: string;
  skinType: string;
  shade: string;
  favoriteProducts: string;
  lastOrder: string;
  reorderDate: string;
  notes: string;
  tags: string[];
  custom: Record<string, string>;
  /** The language of automatic messages and dates; empty for the business default. */
  language: string;
}

export interface Contact extends ContactFields {
  id: number;
  birthMonth: number | null;
  birthDay: number | null;
  smsStatus: ConsentStatus;
  emailStatus: ConsentStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ConsentEvent {
  channel: Channel;
  status: ConsentStatus;
  address: string | null;
  source: string;
  wording: string;
  evidence: string;
  actor: string;
  at: string;
}

export interface RowResult {
  row: number;
  /** create, update, tag, delete, opt_out, skip, review or fail */
  action: string;
  label: string;
  reason: string;
}

export interface BulkPreview {
  planId: string;
  kind: string;
  rows: RowResult[];
  counts: Record<string, number>;
  expiresAt: string;
  ignoredColumns: string[];
}

export interface Audience {
  /** Empty means everyone. Otherwise a contact needs at least one of these tags. */
  tags: string[];
  birthdayMonth: number | null;
}

export interface Campaign {
  id: number;
  channel: Channel;
  /** Email only. */
  subject: Part[];
  name: string;
  parts: Part[];
  audience: Audience;
  flyerId: number | null;
  /** Adds the owner's direct number above the footer. */
  directNumber: boolean;
  /** Texts only: web addresses in the words are made short as the message is made, so the preview is exactly what is sent. */
  shortenLinks: boolean;
  updatedAt: string;
}

export interface Recipient {
  contactId: number;
  name: string;
  body: string;
  segments: number;
  encoding: string;
  eligible: boolean;
  reason: string;
  /** Email only. */
  subject?: string;
  /** How many contact details this person has filled in. */
  detailCount: number;
}

export interface CampaignPreview {
  recipients: Recipient[];
  eligibleCount: number;
  skippedCount: number;
  totalSegments: number;
  /** With a flyer, each recipient gets one picture message instead of text segments. */
  pictureMessages: number;
  /** Null until the matching price is entered in Settings. */
  estimatedCost: number | null;
}

export interface SendPlan extends CampaignPreview {
  planId: string;
  expiresAt: string;
}

export interface Settings {
  /** For automatic messages, dates in messages and new flyer designs. */
  customerLanguage: string;
  /** The usual footer, in that language. */
  suggestedFooter: string;
  businessName: string;
  smsFooter: string;
  segmentPrice: string;
  picturePrice: string;
  styleKit: StyleKit;
  customFields: string[];
}
