import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
  server: {
    port: 3000,
    host: true,
    proxy: {
      '/api': 'http://127.0.0.1:3001',
      '/project-source': 'http://127.0.0.1:3001',
    },
  },
  preview: {
    allowedHosts: ['gv3j30h6gq.onrender.com'],
    proxy: {
      '/api': 'http://127.0.0.1:3001',
      '/project-source': 'http://127.0.0.1:3001',
    },
  },
});
