import { defineConfig } from 'vitest/config';

// Rules tests run against the Firestore + Storage emulators started by
// `npm run test:rules` (firebase emulators:exec). Files share one emulator, so run
// them one at a time.
export default defineConfig({
  test: {
    include: ['**/*.test.ts'],
    exclude: ['node_modules/**'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
