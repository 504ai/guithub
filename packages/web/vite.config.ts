import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { alphaTab } from '@coderline/alphatab-vite';

export default defineConfig({
  plugins: [
    react(),
    // Playback needs the audio worklet and the soundfont; the soundfont is only
    // downloaded when someone presses Play (see PlayerBar).
    alphaTab()
  ],
  server: {
    port: 5173,
    // The API and the UI share an origin in production; in development Vite proxies
    // to the running server so the session cookie behaves identically.
    proxy: { '/api': { target: 'http://127.0.0.1:8080', changeOrigin: false } }
  },
  build: { outDir: 'dist', sourcemap: true }
});
