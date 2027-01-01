// The license check behind the third-party notices.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { suitable } from '../scripts/third-party-notices.ts';

test('a license expression passes when one of its choices is wholly suitable', () => {
  for (const ok of ['MIT', 'MIT OR GPL-2.0-only', '(MIT OR EUPL-1.1+)', 'MIT/Apache-2.0', 'Apache-2.0 AND LGPL-3.0-or-later AND MIT', '(MIT OR Apache-2.0) AND Unicode-3.0', 'Apache-2.0 WITH LLVM-exception']) assert.ok(suitable(ok), ok);
  for (const no of ['', 'GPL-2.0-only', 'MIT AND SSPL-1.0', 'UNLICENSED', '(MIT OR Apache-2.0) AND BUSL-1.1', 'SEE LICENSE IN file']) assert.ok(!suitable(no), no);
});
