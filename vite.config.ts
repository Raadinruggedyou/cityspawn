import { defineConfig } from 'vite';
export default defineConfig({
  base: process.env.BASE_PATH ?? '/',
  server: { port: 5173, proxy: { '/api': 'http://localhost:8787' } },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
} as any);
