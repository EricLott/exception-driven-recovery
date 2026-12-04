import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.{mjs,ts}', 'packages/**/*.test.{mjs,ts}'],
    testTimeout: 60000,
    exclude: ['**/node_modules/**', '**/.edr/**']
  }
});
