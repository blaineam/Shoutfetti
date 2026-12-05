// Shoutfetti QA: typecheck, unit tests, the production build, the docs build, and the end-to-end run
// (headless Chrome with a virtual passkey against fake Twilio / SMTP / social services).
export default {
  name: 'Shoutfetti',
  suites: {
    typecheck: { type: 'cmd', cmd: 'npm', args: ['run', 'typecheck'], description: 'tsc --noEmit', tags: ['regression'] },
    unit: { type: 'cmd', cmd: 'npm', args: ['test'], description: 'node --test over test/*.test.ts', tags: ['regression'] },
    build: { type: 'cmd', cmd: 'npm', args: ['run', 'build'], description: 'vite build', tags: ['regression'] },
    docs: { type: 'cmd', cmd: 'npm', args: ['run', 'docs'], description: 'docs build', tags: ['regression'] },
    e2e: { type: 'cmd', cmd: 'npm', args: ['run', 'e2e'], lease: 'web', description: 'built app in headless Chrome plus the CLI, setup flow included', tags: ['regression'] },
  },
  release: { requireGreen: ['typecheck', 'unit', 'build', 'e2e'] },
};
