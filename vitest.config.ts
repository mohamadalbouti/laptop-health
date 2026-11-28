import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'schema/**/*.test.ts', 'tools/**/*.test.ts', 'tests/**/*.test.ts'],
    environment: 'node',
    // A per-test time limit here exists ONLY to stop a real hang (an
    // infinite loop would otherwise freeze the pre-commit gate with no
    // message). It must never measure speed: a limit that depends on how
    // busy the machine is fails at random. Measured: the fuzz tests take
    // 1.0-1.5 s idle and crossed vitest's 5 s default in 10 of 10 gate
    // runs with 6 of 8 cores busy. 2 minutes is ~80x the slowest test.
    // Do not add tighter per-test timeouts; make a slow test cheaper.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
