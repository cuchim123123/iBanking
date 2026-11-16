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

const sharedAliases = [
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
];

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias: sharedAliases },
        test: {
          name: 'services',
          globals: true,
          environment: 'node',
          include: [
            'apps/banking/src/**/*.spec.ts',
            'apps/tuition/src/**/*.spec.ts',
            'apps/student-management/src/**/*.spec.ts',
            'packages/**/*.spec.ts',
            'tests/**/*.spec.ts',
          ],
        },
        plugins: [
          swc.vite({
            tsconfigFile: './tsconfig.base.json',
          }),
        ],
      },
      {
        resolve: { alias: sharedAliases },
        test: {
          name: 'web',
          globals: true,
          environment: 'jsdom',
          setupFiles: ['./apps/web/src/test-setup.ts'],
          include: ['apps/web/src/**/*.spec.{ts,tsx}'],
        },
      },
      {
        resolve: { alias: sharedAliases },
        test: {
          name: 'university-web',
          globals: true,
          environment: 'jsdom',
          setupFiles: ['./apps/university-web/src/test-setup.ts'],
          include: ['apps/university-web/src/**/*.spec.{ts,tsx}'],
        },
      },
    ],
  },
});
