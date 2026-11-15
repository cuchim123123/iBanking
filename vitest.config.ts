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
    alias: [
      {
        find: /^@ibanking\/contracts$/,
        replacement: path.resolve(__dirname, 'packages/contracts/index.ts'),
      },
      {
        find: /^@ibanking\/contracts\/(.+)$/,
        replacement: path.resolve(__dirname, 'packages/contracts/$1.ts'),
      },
      {
        find: /^@ibanking\/runtime$/,
        replacement: path.resolve(__dirname, 'packages/runtime/index.ts'),
      },
      {
        find: /^@ibanking\/runtime\/(.+)$/,
        replacement: path.resolve(__dirname, 'packages/runtime/$1.ts'),
      },
    ],
  },
  test: {
    globals: true,
    environment: 'node',
    include: [
      'apps/*/src/**/*.spec.ts',
      'packages/*/src/**/*.spec.ts',
      'packages/**/*.spec.ts',
      'tests/**/*.spec.ts',
    ],
  },
  plugins: [
    swc.vite({
      tsconfigFile: './tsconfig.base.json',
    }),
  ],
});
