import { defineConfig } from 'vite';
import { z } from 'zod';

export default defineConfig(({ isPreview }) => {
  if (!isPreview) return {};
  const config = z.object({
    BANKING_BASE_URL: z.url({ protocol: /^https?$/ }),
  }).parse(process.env);
  return { preview: { proxy: { '/health': config.BANKING_BASE_URL, '/api': config.BANKING_BASE_URL } } };
});
