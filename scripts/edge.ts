// "npm run edge": moves an existing installation onto a Cloudflare Worker.
import { createInterface } from 'node:readline/promises';
import { runMigrate, SetupStopped } from '../src/setup/wizard.ts';
import { makeSystem } from './system.ts';

const prompts = createInterface({ input: process.stdin, output: process.stdout });
try {
  await runMigrate(makeSystem(prompts));
  prompts.close();
} catch (error) {
  prompts.close();
  if (!(error instanceof SetupStopped)) throw error;
  console.error(`\n${error.message}`);
  process.exitCode = 1;
}
