import { msg } from './i18n/core.ts';

export const PLATFORMS = {
  instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube', tiktok: 'TikTok', x: 'X', threads: 'Threads',
  linkedin: 'LinkedIn', pinterest: 'Pinterest', bluesky: 'Bluesky', google: 'Google Business', haven: 'Haven', other: 'Other',
} as const;
export type Platform = keyof typeof PLATFORMS;

/** SmartPost's spec does not list its account type values, so this reads them loosely. */
export function platformOf(accountType: string): Platform {
  const type = accountType.toLowerCase().replace(/[^a-z]/g, '');
  const found = (['instagram', 'facebook', 'youtube', 'tiktok', 'threads', 'linkedin', 'pinterest', 'bluesky', 'google'] as const)
    .find((p) => type.includes(p));
  return found ?? (type === 'x' || type.includes('twitter') ? 'x' : 'other');
}

/** Accounts connected straight to Meta have numbers at or above this, so they never clash with SmartPost's. */
export const DIRECT_BASE = 1_000_000_000_000;
export const isDirectAccount = (id: number) => id >= DIRECT_BASE;
/** A post uses one place: SmartPost, or Shoutfetti publishing itself ("direct": Meta, X). Direct accounts may share a post. */
export const placeOf = (account: { source?: string }): 'smartpost' | 'direct' => (account.source && account.source !== 'smartpost' ? 'direct' : 'smartpost');

export interface SocialAccount {
  id: number;
  /** Where the account is connected: SmartPost, or straight to Meta (Facebook and Instagram). */
  source?: 'smartpost' | 'meta' | 'x' | 'youtube' | 'tiktok' | 'haven' | 'bluesky' | 'linkedin' | 'pinterest' | 'threads';
  name: string;
  accountType: string;
  platform: Platform;
  canPublish: boolean;
  needsReactivation: boolean;
  /** YouTube, direct: a video has gone public at its time, so Google has audited the project. */
  audited?: boolean;
  /** Built from the network's documentation and a pretend server; never tried on a real account. */
  beta?: boolean;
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
  /** Make it a YouTube Short: a vertical or square video of up to 3 minutes. YouTube decides, from its shape and length. */
  youTubeShort?: boolean;
  /** YouTube's made-for-kids answer. Left out when nobody has said. */
  youTubeMadeForKids?: boolean | null;
  tikTokPrivacy?: number | null;
  /** Posting straight to TikTok: send it to the person's drafts (they tap Post in TikTok), or post it directly. */
  tikTokMode?: 'draft' | 'direct';
  /** Who can watch, as TikTok names it. Always chosen by the person; there is no default. */
  tikTokVisibility?: string;
  /** Whether people may comment, duet or stitch. All off unless ticked. */
  tikTokComments?: boolean;
  tikTokDuet?: boolean;
  tikTokStitch?: boolean;
  /** The video promotes the person's own business. */
  tikTokOwnBrand?: boolean;
  pinterestUrl?: string;
}

export interface SocialDraft {
  content: string;
  media: number[];
  destinations: Destination[];
  scheduledAt: number;
  /** The post in SmartPost that this one is a change to. */
  replaces?: number;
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
  /** Its number in SmartPost, when there is exactly one. */
  remoteId: number | null;
}

/** A post SmartPost has that Shoutfetti did not make. It is shown, never changed. */
export interface OutsidePost {
  ids: number[];
  content: string;
  scheduledAt: number;
  /** Shown through this computer; SmartPost's own file addresses stay on the server. */
  media: Array<{ kind: 'image' | 'video' | 'unknown'; path: string }>;
  state: 'scheduled' | 'published' | 'partial' | 'failed';
  destinations: Array<{ postId: number; accountId: number; name: string; platform: Platform; status: string; url: string; error: string }>;
}

export interface OutsidePosts {
  posts: OutsidePost[];
  /** When the list was last read from SmartPost. */
  checkedAt: number | null;
  /** True when SmartPost has more finished posts than were read. */
  olderLeftOut: boolean;
  problem: string;
}

/** One post being moved out of SmartPost and into Shoutfetti's own direct accounts. */
export interface MoveRow {
  /** outside:<SmartPost number> or own:<Shoutfetti post number>. */
  key: string;
  kind: 'outside' | 'own';
  scheduledAt: number;
  content: string;
  files: number;
  routes: Array<{ platform: Platform; from: string; to: string }>;
  titles: string[];
  /** The numbers to cancel in SmartPost once the copy is confirmed. */
  remoteIds: number[];
  ownId: number | null;
  draft: SocialDraft | null;
  /** ready: can be scheduled. problem: cannot. copied: scheduled here, not yet confirmed. confirmed: safe to cancel in SmartPost. done: cancelled there. */
  state: 'ready' | 'problem' | 'copied' | 'confirmed' | 'done';
  postId: number | null;
  problems: string[];
  warnings: string[];
  /** What X will bill for this post, in cents. */
  cents: number;
}

export interface MovePlan {
  phase: 'none' | 'reading' | 'ready' | 'moving' | 'cancelling';
  done: number;
  total: number;
  createdAt: number;
  /** What the person approved is exactly what is scheduled: a changed list has a new digest. */
  digest: string;
  problem: string;
  notes: string[];
  /** Posts in SmartPost that are left alone: already published, failed, or with a time that has passed. */
  skipped: number;
  rows: MoveRow[];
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
  /** Drafts are scheduled by themselves as room opens in SmartPost. */
  autoFill: boolean;
  /** Facebook and Instagram connected straight to Meta. */
  meta: {
    appSaved: boolean; shared?: boolean; appId: string; connected: number; redirectUri: string; problem: string;
    /** Instagram signed in to directly, with no Facebook Page. Has its own app ID and secret. */
    instagram: { appSaved: boolean; shared?: boolean; appId: string; connected: number; redirectUri: string; problem: string };
  };
  /** X (Twitter), connected straight to X. Each post costs money, billed by X. */
  x: { accounts: Array<{ id: number; name: string }>; appSaved: boolean; /** Hosted edition: the service provides the developer app, so there is nothing to enter. */ shared?: boolean; clientId: string; connected: boolean; username: string; redirectUri: string; problem: string };
  /** LinkedIn, Pinterest and Threads, connected straight to each with the owner's own developer app. Beta. */
  networks: Record<'linkedin' | 'pinterest' | 'threads', {
    appSaved: boolean; shared?: boolean; clientId: string; pages: boolean; connected: boolean; redirectUri: string; problem: string;
    accounts: Array<{ id: number; name: string; kind: string; board: string; boards: Array<{ id: string; name: string }> }>;
  }>;
  /** Bluesky, connected straight to Bluesky with an app password. */
  bluesky: { accounts: Array<{ id: number; name: string }>; connected: boolean; problem: string };
  /** Haven, through an agent running as one of the owner's own Haven devices. Each circle is an account. */
  haven: { connected: boolean; url: string; device: string; circles: number; problem: string };
  /** TikTok, connected straight to TikTok. Until TikTok audits the app, direct posts can only be private. */
  tiktok: { accounts: Array<{ id: number; name: string }>; appSaved: boolean; clientKey: string; direct: boolean; drafts: boolean; connected: boolean; name: string; redirectUri: string; problem: string; canDirect: boolean; canDraft: boolean };
  /** YouTube, connected straight to Google. Uploads stay private until Google has audited the app. */
  youtube: { accounts: Array<{ id: number; name: string }>; appSaved: boolean; shared?: boolean; clientId: string; connected: boolean; channel: string; redirectUri: string; problem: string; audited: boolean };
}

/** A direct post whose time went by without it being sent (Shoutfetti was off, or could not send in time). */
export interface MissedPost {
  id: number;
  scheduledAt: number;
  /** Why, in the words saved with it. */
  reason: string;
  accountIds: number[];
  /** The soonest open time for it now. */
  suggestedAt: number;
}

/** Where to see that a platform has a version. 'manual': only when a person or the release pipeline says so. */
export interface ReleaseGate {
  store: 'apple' | 'play' | 'microsoft' | 'github' | 'manual';
  /** The App Store number or bundle ID, Google Play package name, Microsoft Store number, or GitHub owner/name. */
  id: string;
  /** The lowest version that counts, when it is not the campaign's own. */
  minimum: string;
  /** GitHub: a release counts once it has a file whose name holds one of these. */
  files?: string[];
  /** App Store: look at the Mac app. */
  mac?: boolean;
  /** App Store: the version counts only while the app costs nothing, for a post that says it is free now. */
  free?: boolean;
}

export interface ReleasePart {
  network: Platform;
  text: string;
  media: number[];
  /** The account it goes to. 0 when none is connected, or several are and nobody has chosen. */
  accountId: number;
}

export interface ReleasePost {
  key: string;
  name: string;
  /** Platforms that must all have the version before it goes out. */
  platforms: string[];
  afterDays: number;
  youTubeTitle: string;
  /** YouTube's question. Null when the plan does not answer it. */
  madeForKids: boolean | null;
  /** Google's number for what the video is about. 28 is science and technology, 20 is gaming. */
  youTubeCategory: number;
  parts: ReleasePart[];
}

export interface ReleaseCampaign {
  id: number;
  app: string;
  version: string;
  state: 'waiting' | 'approved' | 'done' | 'cancelled';
  gates: Record<string, ReleaseGate>;
  /** The hours of the day a post may go out, in this time zone, and the least time between two campaign posts of any app. */
  hours: number[];
  timeZone: string;
  gapHours: number;
  posts: ReleasePost[];
  /** What a yes is given to: the words, files, accounts and platforms. */
  digest: string;
  /** When each platform was first seen to have the version. */
  live: Record<string, number>;
  made: Record<string, { postIds: number[]; at: number; note: string }>;
  note: string;
  /** What stops it being approved. */
  problems: string[];
  warnings: string[];
  createdAt: string;
}
