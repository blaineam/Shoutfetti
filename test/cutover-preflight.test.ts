import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findDue } from '../scripts/cutover-preflight.ts';

const NOW = Date.UTC(2027, 0, 1, 12);
const H = 3600_000;

test('nothing due is clear, and anything due within the hour or in flight is not', () => {
  assert.deepEqual(findDue([], [], [], NOW, H), []);
  const far = findDue(
    [{ id: 1, state: 'scheduled', scheduledAt: NOW + 3 * H }, { id: 2, state: 'published', scheduledAt: NOW - H }],
    [{ id: 1, state: 'sent', nextAt: null }], [{ id: 1, name: 'x', enabled: true, nextAt: NOW + 5 * H }, { id: 2, name: 'off', enabled: false, nextAt: NOW + 1 }], NOW, H);
  assert.deepEqual(far, []);
  const soon = findDue(
    [{ id: 3, state: 'scheduled', scheduledAt: NOW + 30 * 60_000 }, { id: 4, state: 'sending', scheduledAt: NOW - H }, { id: 5, state: 'queued', scheduledAt: NOW - 1 }],
    [{ id: 6, name: 'Treat', state: 'scheduled', nextAt: NOW + 10_000 }, { id: 7, state: 'sending', nextAt: null }],
    [{ id: 8, name: 'Monthly', enabled: true, nextAt: NOW + 59 * 60_000 }], NOW, H);
  assert.equal(soon.length, 6);
});
