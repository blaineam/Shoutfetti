import { msg } from './i18n/core.ts';

export const PLATFORMS = {
  instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube', tiktok: 'TikTok', x: 'X', threads: 'Threads',
  linkedin: 'LinkedIn', pinterest: 'Pinterest', bluesky: 'Bluesky', google: 'Google Business', other: 'Other',
} as const;
export type Platform = keyof typeof PLATFORMS;

/** SmartPost's spec does not list its account type values, so this reads them loosely. */
export function platformOf(accountType: string): Platform {
  const type = accountType.toLowerCase().replace(/[^a-z]/g, '');
  const found = (['instagram', 'facebook', 'youtube', 'tiktok', 'threads', 'linkedin', 'pinterest', 'bluesky', 'google'] as const)
    .find((p) => type.includes(p));
  return found ?? (type === 'x' || type.includes('twitter') ? 'x' : 'other');
}

export interface SocialAccount {
  id: number;
  name: string;
  accountType: string;
  platform: Platform;
  canPublish: boolean;
  needsReactivation: boolean;
}

export interface SocialMedia {
  id: number;
  name: string;
  mime: string;
  kind: 'image' | 'gif' | 'video';
  size: number;
  width: number;
  height: number;
  duration: number | null;
}

/** Per-account choices. Names follow SmartPost's API. */
export interface Destination {
  accountId: number;
  caption?: string;
  isStory?: boolean;
  youTubeTitle?: string;
  /** SmartPost does not document what these numbers mean. */
  youTubeCategory?: number | null;
  youTubePrivacy?: number | null;
  /** YouTube's made-for-kids answer. Left out when nobody has said. */
  youTubeMadeForKids?: boolean | null;
  tikTokPrivacy?: number | null;
  pinterestUrl?: string;
}

export interface SocialDraft {
  content: string;
  media: number[];
  destinations: Destination[];
  scheduledAt: number;
}

export type PostState =
  | 'draft' | 'queued' | 'uploading' | 'sending' | 'scheduled' | 'published' | 'partial' | 'failed' | 'cancelled' | 'unknown' | 'held';

export const POST_STATES: Record<PostState, string> = {
  draft: msg('Draft'), queued: msg('Waiting to send'), uploading: msg('Uploading'), sending: msg('Sending'),
  scheduled: msg('Scheduled'), published: msg('Published'), partial: msg('Partly published'), failed: msg('Failed'),
  cancelled: msg('Cancelled'), unknown: msg('Unclear'), held: msg('Needs your OK'),
};

export interface DestinationResult {
  accountId: number;
  status: string;
  url: string;
  error: string;
}

export interface SocialPost extends SocialDraft {
  id: number;
  state: PostState;
  note: string;
  results: DestinationResult[];
  processing: string[];
}

export interface PostCheck {
  /** These stop the post being scheduled. */
  problems: Array<{ accountId: number | null; message: string }>;
  warnings: Array<{ accountId: number | null; message: string }>;
}

export interface SocialStatus {
  connected: boolean;
  live: boolean;
  simulated: boolean;
  accounts: SocialAccount[];
  usage: { plan: string; used: number; limit: number; resetsAt: string } | null;
  problem: string;
  accountsAt: number | null;
  storageBytes: number;
  /** How many posts SmartPost can hold at once; 0 means not set. */
  slotLimit: number;
}
