import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The web UI talks only to the studio API; provider credentials never reach the browser.
export default defineConfig({
  root: 'web',
  base: process.env.VITE_BASE_PATH || '/',
  plugins: [react()],
  build: { outDir: '../dist/web', emptyOutDir: true, sourcemap: true },
  server: {
    port: 5173,
    proxy: { '/api': { target: 'http://127.0.0.1:4680', changeOrigin: false } },
  },
});
