// The page's streaming SHA-256 agrees with the platform's, for every length around the block edges and for odd piece sizes.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { Sha256 } from '../web/src/sha256.ts';

test('streaming SHA-256 matches the platform for many lengths and piece sizes', () => {
  for (const n of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000, 70_000]) {
    const data = randomBytes(n);
    const expected = createHash('sha256').update(data).digest('hex');
    assert.equal(new Sha256().update(data).hex(), expected, `whole ${n}`);
    const piecewise = new Sha256();
    for (let i = 0; i < n; i += 37) piecewise.update(data.subarray(i, i + 37));
    assert.equal(piecewise.hex(), expected, `pieces ${n}`);
  }
});
