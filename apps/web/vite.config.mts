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
  };
  if (!isPreview) return base;
  const config = z
    .object({
      BANKING_BASE_URL: z.url({ protocol: /^https?$/ }),
    })
    .parse(process.env);
  return {
    ...base,
    preview: { proxy: { '/health': config.BANKING_BASE_URL, '/api': config.BANKING_BASE_URL } },
  };
});
