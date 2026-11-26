import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      // The API only answers requests addressed to itself (Host and Origin
      // checks), so the dev proxy presents itself as the local server.
      '/api': {
        target: 'http://127.0.0.1:4747',
        changeOrigin: true,
        configure: (proxy) => proxy.on('proxyReq', (req) => req.removeHeader('origin')),
      },
    },
  },
  build: { outDir: 'dist' },
});
