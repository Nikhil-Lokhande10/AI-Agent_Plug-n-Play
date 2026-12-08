import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  base: '/console/',
  server: {
    port: 5174,
    proxy: {
      '/admin': 'http://127.0.0.1:3000',
      '/runtime': 'http://127.0.0.1:3000',
      '/dev': 'http://127.0.0.1:3000',
      '/health': 'http://127.0.0.1:3000',
    },
  },
});
