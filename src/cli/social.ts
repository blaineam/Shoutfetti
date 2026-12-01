// Bulk social posting: one row of a CSV file is one post.
import { openAsBlob } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { readCsv, writeCsv } from '../server/csv.ts';
import type { SocialAccount } from '../shared/social.ts';

export const SOCIAL_COLUMNS = ['when', 'accounts', 'text', 'media', 'story', 'youtube_title', 'youtube_category', 'youtube_privacy', 'youtube_made_for_kids', 'tiktok_privacy', 'pinterest_url'];

export const socialTemplate = () => writeCsv([
  SOCIAL_COLUMNS,
  ['2027-03-01T10:00:00-06:00', 'all', 'Spring is here!', 'spring.jpg', '', '', '', '', '', '', ''],
]);

export class RowError extends Error {}

/** "all", or account numbers and names separated by semicolons. A name matches every account that has it. */
export function pickAccounts(wanted: string, accounts: SocialAccount[]): number[] {
  const names = wanted.split(';').map((s) => s.trim()).filter(Boolean);
  if (!names.length) throw new RowError('names no account');
  const found = names.flatMap((name) => {
    if (name.toLowerCase() === 'all') return accounts.filter((a) => a.canPublish && !a.needsReactivation);
    const matches = accounts.filter((a) => String(a.id) === name || [a.name, a.platform].some((v) => v.toLowerCase() === name.toLowerCase()));
    if (!matches.length) throw new RowError(`has an account that is not connected: ${name}`);
    return matches;
  });
  return [...new Set(found.map((a) => a.id))];
}

export interface SocialCliApi {
  get: <T>(path: string) => Promise<T>;
  post: <T>(path: string, body: unknown) => Promise<T>;
  upload: <T>(path: string, data: Blob) => Promise<T>;
}

export async function uploadFile(api: SocialCliApi, path: string): Promise<{ id: number; name: string; kind: string }> {
  const data = await openAsBlob(path).catch(() => {
    throw new RowError(`could not read ${path}`);
  });
  return api.upload(`/api/social/media?name=${encodeURIComponent(basename(path))}`, data);
}

/** Turns a file into posts. Media files named in it are found beside it and added to the library. */
export async function readPosts(api: SocialCliApi, file: string, text: string) {
  const table = readCsv(text);
  const headers = table.headers.map((h) => h.toLowerCase().replace(/\s+/g, '_'));
  const unknown = headers.filter((h) => h && !SOCIAL_COLUMNS.includes(h));
  if (unknown.length) throw new RowError(`unknown columns: ${unknown.join(', ')}`);
  for (const needed of ['when', 'accounts']) if (!headers.includes(needed)) throw new RowError(`a "${needed}" column is required`);
  const { accounts } = await api.get<{ accounts: SocialAccount[] }>('/api/social');
  const uploaded = new Map<string, number>();
  const posts = [];
  // Every row is read before anything is planned, so a typo cannot leave half a file scheduled.
  for (const row of table.rows) {
    const cell = (name: string) => row.values[headers.indexOf(name)] ?? '';
    try {
      const when = cell('when');
      if (!Date.parse(when) || !/(Z|[+-]\d{2}:?\d{2})$/.test(when)) {
        throw new RowError('needs a date, time and time zone, like 2027-03-01T10:00:00-06:00');
      }
      const media: number[] = [];
      for (const name of cell('media').split(';').map((s) => s.trim()).filter(Boolean)) {
        const path = resolve(dirname(file), name);
        let id = uploaded.get(path);
        if (!id) {
          id = (await uploadFile(api, path)).id;
          uploaded.set(path, id);
        }
        media.push(id);
      }
      const story = ['yes', 'true', '1'].includes(cell('story').toLowerCase());
      const kids = cell('youtube_made_for_kids').toLowerCase();
      if (kids && !['yes', 'no', 'true', 'false', '1', '0'].includes(kids)) throw new RowError('needs yes, no or nothing under youtube_made_for_kids');
      posts.push({
        row: row.line, content: cell('text'), media, scheduledAt: Date.parse(when),
        destinations: pickAccounts(cell('accounts'), accounts).map((accountId) => ({
          accountId, isStory: story, youTubeTitle: cell('youtube_title'), youTubeCategory: cell('youtube_category'),
          youTubePrivacy: cell('youtube_privacy'),
          youTubeMadeForKids: kids ? ['yes', 'true', '1'].includes(kids) : null, tikTokPrivacy: cell('tiktok_privacy'), pinterestUrl: cell('pinterest_url'),
        })),
      });
    } catch (error) {
      throw new RowError(`Row ${row.line} ${(error as Error).message}`);
    }
  }
  return posts;
}
