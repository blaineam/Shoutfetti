// What each network accepts. Most of this comes from SmartPost's API documentation, including
// the length and shape rules that its API says it does NOT check itself.
import { msg } from '../../shared/i18n/core.ts';
import { type Destination, type Platform, PLATFORMS, placeOf, type PostCheck, type SocialAccount, type SocialDraft, type SocialMedia } from '../../shared/social.ts';
import { hasFfmpeg } from './convert.ts';
import { findLeftover } from '../../shared/template.ts';

interface Rule {
  images: number;
  gif: boolean;
  video: boolean;
  /** Whether words alone are allowed. */
  textOnly: boolean;
}

const RULES: Record<Exclude<Platform, 'other'>, Rule> = {
  facebook: { images: 10, gif: true, video: true, textOnly: true },
  linkedin: { images: 10, gif: false, video: true, textOnly: true },
  instagram: { images: 10, gif: true, video: true, textOnly: false },
  pinterest: { images: 1, gif: true, video: false, textOnly: false },
  tiktok: { images: 10, gif: false, video: true, textOnly: false },
  threads: { images: 10, gif: false, video: true, textOnly: true },
  youtube: { images: 0, gif: false, video: true, textOnly: false },
  bluesky: { images: 4, gif: true, video: true, textOnly: true },
  x: { images: 4, gif: true, video: true, textOnly: true },
  google: { images: 1, gif: false, video: false, textOnly: true },
  // One picture or one video, and a post with either can go to only one circle.
  haven: { images: 1, gif: false, video: true, textOnly: true },
};

const DIRECT_RULES: Partial<Record<Platform, Rule>> = {
  linkedin: { images: 20, gif: false, video: true, textOnly: true },
  pinterest: { images: 5, gif: false, video: true, textOnly: false },
  threads: { images: 20, gif: false, video: true, textOnly: true },
};

export const SOONEST_MS = 5 * 60 * 1000;
const MAX_VIDEO_SECONDS = 300;

export function checkPost(draft: SocialDraft, accounts: SocialAccount[], media: SocialMedia[], at: number): PostCheck {
  const problems: PostCheck['problems'] = [];
  const warnings: PostCheck['warnings'] = [];
  const stop = (message: string, accountId: number | null = null) => problems.push({ accountId, message });
  const warn = (message: string, accountId: number | null = null) => warnings.push({ accountId, message });

  if (draft.scheduledAt < at + SOONEST_MS) stop(msg('Choose a time at least 5 minutes from now.'));
  if (draft.scheduledAt > at + 366 * 24 * 3600 * 1000) stop(msg('Choose a time within a year.'));
  if (!draft.destinations.length) stop(msg('Choose at least one account.'));
  if (!draft.content.trim() && !media.length) stop(msg('Add some words, a picture or a video.'));
  if (media.length !== draft.media.length) stop(msg('A picture or video in this post is missing.'));
  const videos = media.filter((m) => m.kind === 'video');
  const gifs = media.filter((m) => m.kind === 'gif');
  // Instagram's carousels may mix pictures, videos and GIFs when posted directly. Everywhere else a video or GIF stands alone.
  const onlyInstagram = draft.destinations.length > 0 && draft.destinations.every((d) => {
    const a = accounts.find((x) => x.id === d.accountId);
    return a?.platform === 'instagram' && placeOf(a) === 'direct' && !d.isStory;
  });
  if ((videos.length || gifs.length) && media.length > 1 && !onlyInstagram) stop(msg('A video or GIF must be the only attachment.'));
  for (const video of videos) {
    if (!video.duration) stop(msg('The length of this video could not be read.'));
    else if (video.duration > MAX_VIDEO_SECONDS) stop(msg('Videos can be 5 minutes at most.'));
  }

  // SmartPost holds and publishes a post, or Shoutfetti does it through Meta. A post cannot be both.
  const places = new Set(draft.destinations.map((d) => placeOf(accounts.find((a) => a.id === d.accountId) ?? {})));
  if (places.size > 1) stop(msg('Choose accounts from one place: either the ones connected through SmartPost, or Facebook and Instagram connected directly. Make a second post for the other.'));

  for (const destination of draft.destinations) {
    const account = accounts.find((a) => a.id === destination.accountId);
    if (!account) {
      stop(msg('An account in this post is no longer connected.'), destination.accountId);
      continue;
    }
    const where = PLATFORMS[account.platform] === 'Other' ? account.name : `${PLATFORMS[account.platform]} (${account.name})`;
    const bad = (message: string) => stop(message, account.id);
    const direct = placeOf(account) === 'direct';
    if (account.needsReactivation) bad(direct ? msg('{account} needs to be connected again under Social.', { account: where }) : msg('{account} needs to be reconnected in SmartPost.', { account: where }));
    else if (!account.canPublish) bad(msg('SmartPost cannot publish to {account} on your plan or right now.', { account: where }));
    if (direct) {
      // What the direct route does not do yet, so a post is never accepted and then dropped.
      if (destination.isStory) warn(msg('A Story shows no words. Only the picture or video is posted.'), account.id);
      if (account.platform === 'instagram') {
        if (gifs.length && !hasFfmpeg()) bad(msg('Instagram does not take GIFs, and this computer cannot turn one into a video.'));
        if (media.some((m) => m.kind === 'image' && m.mime !== 'image/jpeg')) bad(msg('Instagram needs JPEG pictures when posting directly.'));
      }
    }
    const words = destination.caption?.trim() ? destination.caption : draft.content;
    for (const text of [words, destination.youTubeTitle ?? '']) {
      const leftover = findLeftover(text);
      if (leftover) bad(msg('The words for {account} look like they contain a placeholder.', { account: where }));
    }
    const takesWords = account.platform === 'other' || RULES[account.platform].textOnly;
    if (takesWords && !words.trim() && !media.length) bad(msg('{account} needs words, a picture or a video.', { account: where }));
    if (destination.isStory) {
      if (account.platform !== 'instagram' && account.platform !== 'facebook') bad(msg('Stories work only on Facebook Pages and Instagram.'));
      if (media.length !== 1) bad(msg('A Story needs exactly one picture or video.'));
      for (const video of videos) {
        if (video.duration && (video.duration < 3 || video.duration > 60)) bad(msg('A Story video must be 3 to 60 seconds long.'));
      }
    }
    if (account.platform === 'other') {
      warn(msg('Shoutfetti does not know the rules for {account}. SmartPost may refuse the post.', { account: where }), account.id);
      continue;
    }
    // Posting straight to these networks takes more than SmartPost does.
    const rule = direct && account.platform in DIRECT_RULES ? DIRECT_RULES[account.platform]! : RULES[account.platform];
    // YouTube says below that it needs a video.
    if (!media.length && !rule.textOnly && account.platform !== 'youtube') bad(msg('{account} needs a picture or a video.', { account: where }));
    if (videos.length && !rule.video) bad(msg('{account} does not take videos.', { account: where }));
    if (gifs.length && !rule.gif) bad(msg('{account} does not take GIFs.', { account: where }));
    const stills = media.filter((m) => m.kind === 'image').length;
    if (stills > rule.images) {
      if (rule.images === 0) bad(msg('{account} takes a video only.', { account: where }));
      else if (rule.images === 1) bad(msg('{account} takes only one picture.', { account: where }));
      else bad(msg('{account} takes at most {count} pictures.', { account: where, count: rule.images }));
    }
    if (account.platform === 'haven') {
      // Haven seals a picture or video to one circle's key, so a post with either cannot go to several circles.
      const circles = draft.destinations.filter((d) => accounts.find((a) => a.id === d.accountId)?.platform === 'haven').length;
      if (media.length && circles > 1) bad(msg('A post with a picture or video can go to only one Haven circle. Words alone can go to several.'));
      warn(msg('A Haven post is sent by your Haven agent at its time, so the agent must be running then.'), account.id);
    }
    if (account.platform === 'youtube') {
      if (videos.length !== 1) bad(msg('YouTube needs one video.'));
      if (!destination.youTubeTitle?.trim()) bad(msg('YouTube needs a title.'));
      if (direct) {
        // The category has a sensible default when posting directly; YouTube itself insists on the made-for-kids answer.
        if (typeof destination.youTubeMadeForKids !== 'boolean') bad(msg('Say whether this video is made for kids.'));
        // Said until a video has been seen to go public at its time, which is how an audited project shows itself.
        if (!account.audited) warn(msg('YouTube keeps videos from a Google project that has not been audited private, whatever the time says. See the YouTube guide.'), account.id);
        const clip = videos[0];
        if (clip) {
          const tall = clip.width <= clip.height;
          const short = tall && Boolean(clip.duration) && clip.duration! <= 180;
          if (destination.youTubeShort && !tall) bad(msg('A YouTube Short must be square or tall, not wide.'));
          if (destination.youTubeShort && clip.duration && clip.duration > 180) bad(msg('A YouTube Short can be 3 minutes at most.'));
          if (!destination.youTubeShort && short) warn(msg('YouTube will treat this tall, short video as a Short. Tick Make this a Short to say so.'), account.id);
        }
      } else {
        if (destination.youTubeCategory === undefined || destination.youTubeCategory === null) bad(msg('YouTube needs a category number.'));
        if (destination.youTubePrivacy === undefined || destination.youTubePrivacy === null) {
          warn(msg('No YouTube privacy number is set, so SmartPost decides who can see the video. Check the first one.'), account.id);
        }
      }
    }
    if (account.platform === 'tiktok' && direct) {
      const mode = destination.tikTokMode === 'direct' ? 'direct' : 'draft';
      if (videos.length !== 1 || media.length !== 1) bad(msg('TikTok takes one video when posting directly.'));
      if (mode === 'direct') {
        if (!destination.tikTokVisibility) bad(msg('Choose who can watch this video.'));
        warn(msg('Until TikTok audits your app, a post made directly can only be private, from a private TikTok account. See the TikTok guide.'), account.id);
      } else {
        warn(msg('This goes to your TikTok drafts at its time. Open TikTok and tap the notification to post it.'), account.id);
      }
      if ([...words].length > 2200) bad(msg('A TikTok caption can be 2,200 characters at most.'));
    } else if (account.platform === 'tiktok' && (destination.tikTokPrivacy === undefined || destination.tikTokPrivacy === null)) {
      bad(msg('TikTok needs a privacy number.'));
    }
    for (const video of videos) {
      if (account.platform === 'bluesky' && video.duration && video.duration > 60) bad(msg('Bluesky videos can be 60 seconds at most.'));
      if (account.platform === 'instagram' && video.duration && video.duration < 3) bad(msg('Instagram videos must be at least 3 seconds long.'));
    }
    if (account.platform === 'instagram') {
      for (const item of media) {
        const ratio = item.width / item.height;
        if (ratio >= 0.8 && ratio <= 1.91) continue;
        if (item.kind === 'gif') bad(msg('An Instagram GIF must be between 4:5 and 1.91:1 in shape.'));
        if (item.kind === 'image' && !destination.isStory) warn(msg('Instagram will crop a picture of this shape.'), account.id);
      }
    }
    if (direct && account.platform === 'linkedin') {
      if ([...words].length > 3000) bad(msg('A LinkedIn post can be 3,000 characters at most.'));
      if (media.length && (videos.length ? media.length > 1 : gifs.length > 0 || media.length > 20)) bad(msg('LinkedIn takes one video, or up to 20 pictures.'));
      for (const item of media) if (item.kind === 'image' && item.size > 36_152_320) bad(msg('LinkedIn pictures can be 36 MB at most.'));
    }
    if (direct && account.platform === 'pinterest') {
      if (!media.length) bad(msg('A Pinterest pin needs a picture or a video.'));
      if (gifs.length) bad(msg('Pinterest does not take GIFs when posting directly.'));
      if (videos.length ? media.length > 1 : media.length > 5) bad(msg('Pinterest takes one video, or 2 to 5 pictures in one pin.'));
      if ([...words].length > 800) bad(msg('A Pinterest description can be 800 characters at most.'));
    }
    if (direct && account.platform === 'threads') {
      if ([...words].length > 500) bad(msg('A Threads post can be 500 characters at most.'));
      if (gifs.length) bad(msg('Threads does not take GIFs when posting directly.'));
      if (media.length > 20) bad(msg('A Threads post can have 20 pictures or videos at most.'));
      for (const item of media) if (item.size > 100 * 1024 * 1024) bad(msg('Threads pictures and videos can be 100 MB at most here.'));
    }
    if (direct && ['linkedin', 'pinterest', 'threads'].includes(account.platform)) {
      warn(msg('{network} is in beta: it has not been tried on a real account yet.', { network: PLATFORMS[account.platform] }), account.id);
    }
    if (direct && account.platform === 'bluesky') {
      if (videos.length || gifs.length) bad(msg('Bluesky takes pictures only when posting directly.'));
      if ([...new Intl.Segmenter().segment(words)].length > 300) bad(msg('A Bluesky post can be 300 characters at most.'));
    }
    if (direct && account.platform === 'instagram' && [...words].length > 2200) bad(msg('An Instagram caption can be 2,200 characters at most.'));
    if (direct && account.platform === 'x') {
      warn(msg('X bills each post to your X developer account: about 1.5 cents, or 20 cents if the post has a link.'), account.id);
      for (const item of media) {
        if (item.kind === 'image' && item.size > 5 * 1024 * 1024) bad(msg('X pictures can be 5 MB at most.'));
        if (item.kind === 'gif' && item.size > 15 * 1024 * 1024) bad(msg('X GIFs can be 15 MB at most.'));
        if (item.kind === 'video' && item.size > 512 * 1024 * 1024) bad(msg('X videos can be 512 MB at most.'));
        if (item.kind === 'video' && item.duration && item.duration > 140) warn(msg('X may refuse a video longer than 2 minutes 20 seconds unless your X account allows longer ones.'), account.id);
      }
      if ([...words].length > 280) warn(msg('This is longer than 280 characters. X may refuse it unless your X account allows longer posts.'), account.id);
    } else if (account.platform === 'x') {
      if ([...words].length > 280) warn(msg('This is longer than 280 characters. X may refuse it unless your X account allows longer posts.'), account.id);
      warn(msg('Scheduling to X needs a SmartPost Premium or Pro plan.'), account.id);
    }
  }
  return { problems, warnings };
}

/** The choices to pass on to SmartPost for one account. */
export function toRemoteDestination(d: Destination): Record<string, unknown> {
  const out: Record<string, unknown> = { userAccountId: d.accountId };
  if (d.caption?.trim()) out.messageOverride = d.caption;
  if (d.isStory) out.isStory = true;
  if (d.youTubeTitle?.trim()) out.youTubeTitle = d.youTubeTitle;
  if (typeof d.youTubeMadeForKids === 'boolean') out.youTubeMadeForKids = d.youTubeMadeForKids;
  for (const key of ['youTubeCategory', 'youTubePrivacy', 'tikTokPrivacy'] as const) {
    if (d[key] !== undefined && d[key] !== null) out[key] = d[key];
  }
  if (d.pinterestUrl?.trim()) out.pinterestUrl = d.pinterestUrl;
  return out;
}
