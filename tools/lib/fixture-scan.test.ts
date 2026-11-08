import { describe, expect, it } from 'vitest';
import { scanFixtures } from './fixture-scan.ts';

// The privacy guard inside the local gate: the gate runs only typecheck and
// tests, so the check:fixtures scan must also be a test (CLAUDE.md:
// no real user data in fixtures, guarded by a script, not by hand).
describe('committed fixtures', () => {
  it('contain no personal data and are internally consistent', () => {
    expect(scanFixtures()).toEqual([]);
  });
});
