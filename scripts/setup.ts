// The real computer behind "npm run setup". The conversation is in src/setup/wizard.ts.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { finishSetup, runSetup, SetupStopped } from '../src/setup/wizard.ts';
import { isInUse } from '../src/server/lock.ts';
import { dataDir, makeSystem, root } from './system.ts';

const prompts = createInterface({ input: process.stdin, output: process.stdout });
const system = makeSystem(prompts);
try {
  const outcome = await runSetup(system);
  prompts.close();
  if (outcome.background) {
    await finishSetup(system, outcome);
  } else if (isInUse(dataDir)) {
    console.log('\nShoutfetti is already running. Stop it and start it again to use these settings.');
  } else {
    console.log('\nStarting Shoutfetti in this window. Keep it open; press Control-C to stop.');
    const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server/index.ts'], {
      // The server's own first-time code is hidden: setup shows one that matches the browser.
      // Guided setup on your own computer starts unprotected, so it can show its sign-in code; Settings > Security protects it afterwards.
      cwd: root, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, SHOUTFETTI_ENCRYPTION: process.env.SHOUTFETTI_ENCRYPTION ?? 'off' },
    });
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => server.kill(signal));
    server.on('exit', (code) => process.exit(code ?? 0));
    await finishSetup(system, outcome);
    console.log('\nShoutfetti is running. Press Control-C to stop it.');
  }
} catch (error) {
  prompts.close();
  if (!(error instanceof SetupStopped)) throw error;
  console.error(`\n${error.message}`);
  process.exitCode = 1;
}

