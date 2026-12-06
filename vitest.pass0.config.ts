import { defineConfig } from 'vitest/config';
import integrationConfig from './vitest.integration.config';

// The disposable Docker fixtures run only when this configuration is selected.
export default defineConfig({
  ...integrationConfig,
  test: {
    ...integrationConfig.test,
    include: ['tests/pass0-database.integration.ts'],
  },
});
