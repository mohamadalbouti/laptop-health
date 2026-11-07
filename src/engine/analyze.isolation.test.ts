// A section that fails must not empty the others (SPEC-WINDOWS-V1 §5.3-A).
// Every engine function already catches its own errors, so the failure is
// forced here by replacing one section with one that throws.

import { describe, expect, it, vi } from 'vitest';
import { rawFixture } from '../../tests/helpers/fixtures.ts';

vi.mock('./risk-score.ts', () => ({
  riskReport: () => {
    throw new Error('boom');
  },
}));

const { analyze } = await import('./analyze.ts');

describe('section isolation', () => {
  it('risk throws: risk is an error, every other section is complete', () => {
    const a = analyze(rawFixture('synth-miner'), { profile: 'dev', aiUsage: 'cloud' });
    expect(a.risk).toEqual({ status: 'error', section: 'risk' });
    expect(a.sectionErrors).toContain('risk');
    expect(a.age).toMatchObject({ status: 'ok' });
    expect(a.ai).toMatchObject({ status: 'ok' });
    expect(a.verdict).toMatchObject({ status: 'ok' });
    expect(a.recommendations).toMatchObject({ status: 'ok' });
    expect(a.diagnostics).toMatchObject({ status: 'ok', sectionErrors: ['risk'] });
  });
});
