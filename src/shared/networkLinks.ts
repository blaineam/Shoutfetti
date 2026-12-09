// Where to get each value a direct network asks for, and what works before the network approves anything.
// One place, shared by the connection cards, the guide pages (generated from this) and the tests. Nothing here holds user data.
//
// `checked` is true only for a link that was fetched and loaded when this was written (2026-12-09). The Meta, X and TikTok hosts could
// not be reached from the build machine, so their links and the claims that cite them are marked not verified.
import { msg } from './i18n/core.ts';

export type NetworkId = 'meta' | 'instagram' | 'threads' | 'x' | 'youtube' | 'tiktok' | 'bluesky' | 'linkedin' | 'pinterest';

export interface Link { url: string; checked: boolean }
export interface Claim { text: string; docs: Link }
export interface FieldHelp { field: string; label: string; link: Link }
export interface Step { text: string; link?: Link; copyRedirect?: boolean }
export interface NetworkHelp {
  id: NetworkId;
  /** The domains every link here must be on. */
  domains: string[];
  /** A plain status line. */
  status: string;
  fields: FieldHelp[];
  steps: Step[];
  works: Claim[];
  needsApproval: Claim[];
  /** The guide page that carries the same lists. */
  guide: string;
}

const L = (url: string, checked = false): Link => ({ url, checked });

const FB_APPS = L('https://developers.facebook.com/apps/');
const FB_ROLES = L('https://developers.facebook.com/docs/development/build-and-test/app-roles/');
const FB_REVIEW = L('https://developers.facebook.com/docs/app-review/');
const FB_LIVE = L('https://developers.facebook.com/docs/development/release/');
const X_PORTAL = L('https://developer.x.com/en/portal/dashboard');
const X_PRICING = L('https://docs.x.com/x-api/getting-started/pricing');
const GC_CREDS = L('https://console.cloud.google.com/apis/credentials', true);
const GC_CONSENT = L('https://console.cloud.google.com/apis/credentials/consent', true);
const GC_YT = L('https://console.cloud.google.com/apis/library/youtube.googleapis.com', true);
const YT_AUDIT_FORM = L('https://support.google.com/youtube/contact/yt_api_form', true);
const YT_AUDITS = L('https://developers.google.com/youtube/v3/guides/quota_and_compliance_audits', true);
const TT_APPS = L('https://developers.tiktok.com/apps/');
const TT_START = L('https://developers.tiktok.com/doc/content-posting-api-get-started');
const TT_GUIDE = L('https://developers.tiktok.com/doc/content-sharing-guidelines');
const BSKY_PASSWORDS = L('https://bsky.app/settings/app-passwords', true);
const LI_APPS = L('https://www.linkedin.com/developers/apps', true);
const LI_SHARE = L('https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin', true);
const LI_COMMUNITY = L('https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview', true);
const PIN_APPS = L('https://developers.pinterest.com/apps/', true);
const PIN_ACCESS = L('https://developers.pinterest.com/docs/getting-started/connect-app/', true);
const THREADS_START = L('https://developers.facebook.com/docs/threads/get-started/');

export const NETWORK_HELP: Record<NetworkId, NetworkHelp> = {
  meta: {
    id: 'meta', domains: ['developers.facebook.com'], guide: 'docs/guide/20-facebook-instagram.md',
    status: msg('Works now for your own Page and Instagram account.'),
    fields: [
      { field: 'appId', label: msg('Where to find the Meta app ID'), link: FB_APPS },
      { field: 'appSecret', label: msg('Where to find the Meta app secret'), link: FB_APPS },
    ],
    steps: [
      { text: msg('Create a Meta app (type Business) and add Facebook Login.'), link: FB_APPS },
      { text: msg('Add the redirect address below as a Valid OAuth Redirect URI.'), copyRedirect: true },
      { text: msg('Add yourself and anyone else who posts under Roles.'), link: FB_ROLES },
      { text: msg('Only if others must see the posts: make the app live, and apply for the permissions it needs.'), link: FB_REVIEW },
    ],
    works: [
      { text: msg('Connecting your own Pages and Instagram business accounts, and posting to them, while the app is in development mode.'), docs: FB_ROLES },
      { text: msg('People you give a role on the app can connect and post the same way.'), docs: FB_ROLES },
    ],
    needsApproval: [
      { text: msg('Posts that anyone else can see: Meta wants the app live, with a privacy policy address and an icon.'), docs: FB_LIVE },
      { text: msg('Using other people’s accounts: some permissions need App Review.'), docs: FB_REVIEW },
    ],
  },
  instagram: {
    id: 'instagram', domains: ['developers.facebook.com'], guide: 'docs/guide/20-facebook-instagram.md',
    status: msg('Works now for your own Instagram account.'),
    fields: [
      { field: 'appId', label: msg('Where to find the Instagram app ID'), link: FB_APPS },
      { field: 'appSecret', label: msg('Where to find the Instagram app secret'), link: FB_APPS },
    ],
    steps: [
      { text: msg('In your Meta app, open Instagram and set up API with Instagram login.'), link: L('https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/') },
      { text: msg('Add the redirect address below to the Instagram business login settings.'), copyRedirect: true },
      { text: msg('Add your Instagram account as an Instagram tester under Roles, and accept it in Instagram.'), link: FB_ROLES },
    ],
    works: [{ text: msg('Signing in as your own Instagram professional account, or as a tester you added, while the app is in development mode.'), docs: FB_ROLES }],
    needsApproval: [{ text: msg('Posting as accounts that are not on the app: Meta requires App Review and a live app.'), docs: FB_REVIEW }],
  },
  threads: {
    id: 'threads', domains: ['developers.facebook.com'], guide: 'docs/guide/31-threads.md',
    status: msg('Works now for your own Threads account (beta).'),
    fields: [
      { field: 'clientId', label: msg('Where to find the Threads app ID'), link: THREADS_START },
      { field: 'clientSecret', label: msg('Where to find the Threads app secret'), link: THREADS_START },
    ],
    steps: [
      { text: msg('Create a Meta app and add the Threads API use case.'), link: THREADS_START },
      { text: msg('Add the redirect address below as a redirect callback URL.'), copyRedirect: true },
      { text: msg('Add your Threads account as a Threads tester under Roles, and accept it in Threads.'), link: FB_ROLES },
    ],
    works: [{ text: msg('Your own account, and testers you add, while the app is in development mode.'), docs: THREADS_START }],
    needsApproval: [{ text: msg('Posting as other people’s accounts: the app must be live and pass Meta’s app review.'), docs: FB_REVIEW }],
  },
  x: {
    id: 'x', domains: ['developer.x.com', 'docs.x.com'], guide: 'docs/guide/21-x.md',
    status: msg('Works now for your own account, if the developer account has credit.'),
    fields: [
      { field: 'clientId', label: msg('Where to find the X client ID'), link: X_PORTAL },
      { field: 'clientSecret', label: msg('Where to find the X client secret'), link: X_PORTAL },
    ],
    steps: [
      { text: msg('Create a project and an app in the X developer portal.'), link: X_PORTAL },
      { text: msg('Turn on user authentication (OAuth 2.0, type Web App) and add the redirect address below as the callback URI.'), copyRedirect: true },
      { text: msg('Add credit, because X bills each post.'), link: X_PRICING },
    ],
    works: [{ text: msg('Posting to your own account straight away. X bills each post to the developer account, from credit you add first.'), docs: X_PRICING }],
    needsApproval: [{ text: msg('Nothing needs approval for your own posts. Longer posts or other limits depend on your X account and plan.'), docs: X_PRICING }],
  },
  youtube: {
    id: 'youtube', domains: ['console.cloud.google.com', 'support.google.com', 'developers.google.com'], guide: 'docs/guide/22-youtube.md',
    status: msg('Works now for your own channel. An audit is needed only for more than the default quota.'),
    fields: [
      { field: 'clientId', label: msg('Where to create the Google client ID'), link: GC_CREDS },
      { field: 'clientSecret', label: msg('Where to find the Google client secret'), link: GC_CREDS },
    ],
    steps: [
      { text: msg('Enable the YouTube Data API v3 in a Google Cloud project.'), link: GC_YT },
      { text: msg('Set up the OAuth consent screen, add the YouTube scopes, and publish the app.'), link: GC_CONSENT },
      { text: msg('Create an OAuth client ID (Web application) and add the redirect address below.'), link: GC_CREDS, copyRedirect: true },
      { text: msg('Only if you need more quota: ask Google for an audit.'), link: YT_AUDIT_FORM },
    ],
    works: [
      { text: msg('Connecting your channel and uploading videos. Google says videos from unverified projects are not forced private.'), docs: YT_AUDITS },
      { text: msg('If the app is left in Testing, the sign-in ends after 7 days, so publish it.'), docs: GC_CONSENT },
    ],
    needsApproval: [{ text: msg('More than the default daily quota needs Google’s audit and quota extension. Some older projects were limited to private videos.'), docs: YT_AUDITS }],
  },
  tiktok: {
    id: 'tiktok', domains: ['developers.tiktok.com'], guide: 'docs/guide/23-tiktok.md',
    status: msg('Drafts work now. Public posting needs TikTok’s audit.'),
    fields: [
      { field: 'clientKey', label: msg('Where to find the TikTok client key'), link: TT_APPS },
      { field: 'clientSecret', label: msg('Where to find the TikTok client secret'), link: TT_APPS },
    ],
    steps: [
      { text: msg('Create an app in the TikTok developer portal and add Login Kit and Content Posting API.'), link: TT_APPS },
      { text: msg('Add the redirect address below as a Redirect URI under Login Kit.'), copyRedirect: true },
      { text: msg('To post directly rather than to drafts: have the app audited.'), link: TT_GUIDE },
    ],
    works: [
      { text: msg('Sending videos to your TikTok drafts, where you tap Post yourself.'), docs: TT_START },
      { text: msg('Direct posts from an unaudited app, but only as private videos.'), docs: TT_GUIDE },
    ],
    needsApproval: [{ text: msg('Public direct posts: TikTok must audit the app first.'), docs: TT_GUIDE }],
  },
  bluesky: {
    id: 'bluesky', domains: ['bsky.app'], guide: 'docs/guide/08-social-and-calendar.md',
    status: msg('Works now. Nothing needs approval.'),
    fields: [{ field: 'appPassword', label: msg('Where to make an app password'), link: BSKY_PASSWORDS }],
    steps: [{ text: msg('Make an app password for Shoutfetti in Bluesky’s settings, and paste it here with your handle.'), link: BSKY_PASSWORDS }],
    works: [{ text: msg('Posting words and pictures to your own account with an app password. No developer account or approval.'), docs: BSKY_PASSWORDS }],
    needsApproval: [],
  },
  linkedin: {
    id: 'linkedin', domains: ['www.linkedin.com', 'learn.microsoft.com'], guide: 'docs/guide/29-linkedin.md',
    status: msg('Works now for your own profile (beta). Company pages need approval.'),
    fields: [
      { field: 'clientId', label: msg('Where to find the LinkedIn client ID'), link: LI_APPS },
      { field: 'clientSecret', label: msg('Where to find the LinkedIn client secret'), link: LI_APPS },
    ],
    steps: [
      { text: msg('Create a LinkedIn app (it needs a LinkedIn Page to belong to).'), link: LI_APPS },
      { text: msg('Under Products, request Share on LinkedIn.'), link: LI_SHARE },
      { text: msg('Under Auth, add the redirect address below.'), copyRedirect: true },
      { text: msg('Only for company pages: apply for the Community Management API.'), link: LI_COMMUNITY },
    ],
    works: [{ text: msg('Posting as your own profile with the Share on LinkedIn product, which LinkedIn describes as self-serve.'), docs: LI_SHARE }],
    needsApproval: [{ text: msg('Posting as a company page: LinkedIn reviews applications for the Community Management API.'), docs: LI_COMMUNITY }],
  },
  pinterest: {
    id: 'pinterest', domains: ['developers.pinterest.com'], guide: 'docs/guide/30-pinterest.md',
    status: msg('Trial access first. Standard access needs Pinterest’s approval (beta).'),
    fields: [
      { field: 'clientId', label: msg('Where to find the Pinterest app ID'), link: PIN_APPS },
      { field: 'clientSecret', label: msg('Where to find the Pinterest app secret'), link: PIN_APPS },
    ],
    steps: [
      { text: msg('Connect an app, and request trial access.'), link: PIN_ACCESS },
      { text: msg('Add the redirect address below as a redirect URI.'), copyRedirect: true },
      { text: msg('Request standard access when you are ready for real use.'), link: PIN_ACCESS },
    ],
    works: [{ text: msg('After Pinterest approves trial access: signing in and testing with your own account. Pinterest reviews every request.'), docs: PIN_ACCESS }],
    needsApproval: [{ text: msg('Normal use: trial access has limits, and standard access is reviewed by Pinterest.'), docs: PIN_ACCESS }],
  },
};
