import { readFileSync } from 'node:fs';

/**
 * The owed community purges (G-E10) must run AFTER the Graine runtime is wired and BEFORE the
 * inbound gate opens, awaited: a purge that overlapped the inbound pipeline could erase a seed
 * received after a rejoin. The order is invisible to behavioural tests, so the source is pinned.
 */
describe('loginImpl settles the owed community purges before the inbound gate opens', () => {
  const source = readFileSync(new URL('./sessionAuth.ts', import.meta.url), 'utf8');

  it('calls the settle, awaited', () => {
    expect(source).toMatch(/await settleOwedCommunityForgets\(/);
  });

  it('after the runtime is wired and before markInboundReady', () => {
    const wired = source.indexOf('setGraineRuntime({');
    const settle = source.indexOf('await settleOwedCommunityForgets(');
    const gate = source.indexOf('await mlsService.markInboundReady()');
    expect(wired).toBeGreaterThan(-1);
    expect(settle).toBeGreaterThan(wired);
    expect(gate).toBeGreaterThan(settle);
  });
});
