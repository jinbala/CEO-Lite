import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'json', 'json-summary'],
      reportsDirectory: 'coverage',
      include: ['compute/src/**/*.ts', 'bridge/src/**/*.ts'],
      exclude: [
        '**/*.d.ts',
        'compute/src/server/main.ts',
        'bridge/src/main.ts',
        'compute/src/server/routes.ts',
      ],
      thresholds: {
        lines: 70,
        functions: 70,
        branches: 65,
        statements: 70,
      },
    },
  },
});
