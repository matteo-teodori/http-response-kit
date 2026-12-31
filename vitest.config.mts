import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        include: ['tests/**/*.test.ts'],
        globals: false,
        testTimeout: 30_000, // it is there for what hangs: a runner that is slow is not a failure
        coverage: {
            provider: 'v8',
            include: ['src/**/*.ts'],
            reporter: ['text', 'lcov'],
            // Blocking thresholds: a coverage drop fails CI.
            thresholds: {
                lines: 97,
                functions: 97,
                statements: 97,
                branches: 95,
            },
        },
    },
});
