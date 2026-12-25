import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      // Keep changeOrigin false: the server refuses an Origin that differs from Host.
      '/ws': { target: 'ws://localhost:8080', ws: true, changeOrigin: false },
    },
  },
});
