import path from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

if (typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile('.env');
  } catch {
    // Ignore if .env doesn't exist
  }
}

export default defineConfig({
  resolve: {
    alias: {
      '@ibanking/contracts': path.resolve(__dirname, 'packages/contracts/index.ts'),
      '@ibanking/runtime': path.resolve(__dirname, 'packages/runtime/index.ts'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['apps/*/src/**/*.spec.ts', 'packages/*/src/**/*.spec.ts', 'packages/**/*.spec.ts'],
  },
  plugins: [
    swc.vite({
      tsconfigFile: './tsconfig.base.json',
    }),
  ],
});
