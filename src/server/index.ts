// Entry point. A self-hosted install (the default) runs the single-owner server. `SHOUTFETTI_MODE=managed` runs the managed edition's
// control plane instead (src/server/managed/controlplane), which starts one process per customer workspace.
if (process.env.SHOUTFETTI_MODE === 'managed') {
  const { startControlPlane } = await import('./managed/controlplane/main.ts');
  await startControlPlane();
} else {
  await import('./standalone.ts');
}
