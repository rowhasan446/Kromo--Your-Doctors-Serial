import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['test/**/*.test.ts'], setupFiles: ['test/setup.ts'], pool: 'forks', maxWorkers: 4, testTimeout: 20_000, hookTimeout: 60_000 },
});
