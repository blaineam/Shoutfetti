import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  // The second page is the passkey page the desktop app opens in the person's browser.
  build: { outDir: 'dist', emptyOutDir: true, rollupOptions: { input: { index: 'web/index.html', handoff: 'web/handoff.html' } } },
});
