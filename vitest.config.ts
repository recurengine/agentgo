import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    maxWorkers: 2,
    projects: [
      {
        test: {
          name: 'unit-node',
          environment: 'node',
          include: [
            'packages/*/src/**/*.test.ts',
            'apps/daemon/src/**/*.test.ts',
            'apps/cli/src/**/*.test.ts',
            'apps/desktop/src/**/*.test.ts',
            'scripts/**/*.test.mjs',
            'tests/harness/**/*.test.ts',
          ],
          exclude: ['**/*.integration.test.ts'],
          testTimeout: 20_000,
        },
      },
      {
        test: {
          name: 'desktop-ui',
          environment: 'jsdom',
          include: ['apps/desktop/src/renderer/**/*.test.tsx'],
          setupFiles: ['apps/desktop/src/renderer/test-setup.ts'],
          testTimeout: 10_000,
        },
      },
      {
        test: {
          name: 'integration',
          environment: 'node',
          include: [
            'packages/*/src/**/*.integration.test.ts',
            'apps/daemon/src/**/*.integration.test.ts',
            'apps/cli/src/**/*.integration.test.ts',
          ],
          testTimeout: 10_000,
        },
      },
      {
        test: {
          name: 'conformance',
          environment: 'node',
          include: ['packages/*/conformance/**/*.test.ts'],
          testTimeout: 20_000,
        },
      },
      {
        test: {
          name: 'e2e',
          environment: 'node',
          include: ['tests/cases/**/*.e2e.ts'],
          exclude: [
            '**/*.slow.e2e.ts',
            'tests/cases/desktop-daemon/**',
            'tests/cases/mobile-daemon/**',
          ],
          testTimeout: 120_000,
          hookTimeout: 240_000,
        },
      },
      {
        test: {
          name: 'e2e-slow',
          environment: 'node',
          include: [
            'tests/cases/**/*.slow.e2e.ts',
            'tests/cases/desktop-daemon/**/*.e2e.ts',
          ],
          testTimeout: 300_000,
          hookTimeout: 300_000,
        },
      },
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: [
        'packages/core/src/**/*.ts',
        'packages/llm/src/**/*.ts',
        'packages/provider-claude/src/**/*.ts',
        'packages/provider-codex/src/**/*.ts',
        'apps/daemon/src/sessions/**/*.ts',
        'apps/daemon/src/rpc/**/*.ts',
        'apps/daemon/src/store/**/*.ts',
        'apps/daemon/src/providers/**/*.ts',
        'apps/daemon/src/credentials/**/*.ts',
        'apps/daemon/src/projects/**/*.ts',
        'apps/daemon/src/agents/**/*.ts',
        'apps/daemon/src/mobile/**/*.ts',
      ],
      exclude: [
        '**/*.test.ts',
        '**/*.integration.test.ts',
        '**/testing/**',
        '**/types.ts',
        '**/index.ts',
      ],
      thresholds: {
        lines: 80,
        branches: 75,
      },
    },
  },
});
