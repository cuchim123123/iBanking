import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ isPreview }) => {
  const base = {
    resolve: {
      alias: {
        '@ibanking/contracts': path.resolve(__dirname, '../../packages/contracts'),
      },
    },
    build: {
      rollupOptions: {
        input: {
          main: path.resolve(__dirname, 'index.html'),
          admin: path.resolve(__dirname, 'admin.html'),
        },
      },
    },
  };
  if (!isPreview) return base;
  const config = z
    .object({
      BANKING_BASE_URL: z.url({ protocol: /^https?$/ }),
      TUITION_BASE_URL: z.url({ protocol: /^https?$/ }).optional(),
      STUDENT_BASE_URL: z.url({ protocol: /^https?$/ }).optional(),
    })
    .parse(process.env);
  return {
    ...base,
    preview: {
      proxy: {
        '/health': config.BANKING_BASE_URL,
        '/api/v1/events/stream': {
          target: config.BANKING_BASE_URL,
          timeout: 0,
          proxyTimeout: 0,
        },
        '/api': config.BANKING_BASE_URL,
        ...(config.TUITION_BASE_URL
          ? {
              '/tuition-admin': {
                target: config.TUITION_BASE_URL,
                rewrite: (routePath: string) => routePath.replace(/^\/tuition-admin/, '/v1/admin'),
              },
            }
          : {}),
        ...(config.STUDENT_BASE_URL
          ? {
              '/student-admin': {
                target: config.STUDENT_BASE_URL,
                rewrite: (routePath: string) => routePath.replace(/^\/student-admin/, '/v1/admin'),
              },
            }
          : {}),
      },
    },
  };
});
