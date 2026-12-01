// Made-up social posts for screenshots, connected to the pretend SmartPost.
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { loadConfig } from '../src/server/config.ts';
import type { DB } from '../src/server/db.ts';
import { flyerImage, listFlyers } from '../src/server/flyers.ts';
import { SecretBox } from '../src/server/secrets.ts';
import { addSocialMedia } from '../src/server/social/media.ts';
import { applyPosts, cleanDraft, planPosts, saveDraft } from '../src/server/social/posts.ts';
import { connect, setSocialLive } from '../src/server/social/settings.ts';
import { FAKE_SMARTPOST_TOKEN } from './fake-smartpost.ts';

export async function seedSocial(db: DB, dataDir: string, smartpostUrl: string): Promise<void> {
  const config = loadConfig({ SHOUTFETTI_DATA: dataDir, SHOUTFETTI_SMARTPOST_API: smartpostUrl });
  const box = SecretBox.fromDataDir(dataDir);
  const at = Date.now();
  await connect(db, box, config, FAKE_SMARTPOST_TOKEN, 'demo', at);
  setSocialLive(db, true, 'demo');
  const flyer = await flyerImage(db, listFlyers(db)[0]!.doc, null, 'share');
  const poster = await addSocialMedia(db, dataDir, 'pamper-party.jpg', Readable.from([flyer]), 'demo');
  const square = await sharp({ create: { width: 1080, height: 1080, channels: 3, background: '#0f766e' } }).jpeg().toBuffer();
  const teal = await addSocialMedia(db, dataDir, 'new-arrivals.jpg', Readable.from([square]), 'demo');
  const day = (offset: number, hour: number) => {
    const d = new Date(at);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset, hour).getTime();
  };
  const post = (content: string, accounts: number[], media: number[], offset: number, hour: number) =>
    cleanDraft({ content, media, destinations: accounts.map((accountId) => ({ accountId })), scheduledAt: day(offset, hour) });
  const upcoming = [
    post('Pamper party this weekend! Come try the new spring colors.', [11, 12], [poster.id], 1, 10),
    post('Three tips for soft skin in cold weather.', [12, 15], [], 2, 12),
    post('New arrivals are here.', [11], [teal.id], 4, 9),
  ];
  const plan = planPosts(db, upcoming.map((draft, i) => ({ row: i + 1, draft })), 'demo', at);
  applyPosts(db, plan.planId, 'demo', at);
  saveDraft(db, post('Idea: customer spotlight', [11], [], 6, 17), 'demo');
  const past: Array<[string, string, number]> = [['Thank you for a lovely month!', 'published', -2], ['Behind the scenes while packing orders', 'published', -6], ['Gift sets are back', 'failed', -1]];
  for (const [content, state, offset] of past) {
    const saved = saveDraft(db, post(content, [12], [poster.id], offset, 11), 'demo');
    db.prepare('UPDATE social_posts SET state = ?, note = ? WHERE id = ?')
      .run(state, state === 'failed' ? 'Check the accounts that failed, and their connection in SmartPost.' : '', saved.id);
  }
}
