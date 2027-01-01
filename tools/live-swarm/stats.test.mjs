import { describe, expect, it } from 'bun:test';
import {
  devOnlyOrigin,
  parseTokens,
  percentile,
  summarize,
  summarizeRun,
  tokenFor,
} from './stats.mjs';

describe('percentile and summarize', () => {
  it('uses the nearest rank and is null on nothing', () => {
    expect(percentile([], 95)).toBeNull();
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
  });

  it('summarizes n, p50, p95, p99 and max', () => {
    expect(summarize([10, 20, 30, 40])).toEqual({ n: 4, p50: 20, p95: 40, p99: 40, max: 40 });
    expect(summarize([])).toEqual({ n: 0, p50: null, p95: null, p99: null, max: null });
  });
});

describe('the dev-only guard', () => {
  it('lets a dev host and a local one through, as origins', () => {
    expect(devOnlyOrigin('https://dev.example.org/some/path')).toBe('https://dev.example.org');
    expect(devOnlyOrigin('http://localhost:3000')).toBe('http://localhost:3000');
    expect(devOnlyOrigin('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
  });

  it('refuses everything else, production above all, before a request exists', () => {
    expect(() => devOnlyOrigin('https://example.org')).toThrow('only runs against a dev or local');
    expect(() => devOnlyOrigin('https://app.example.org')).toThrow();
    // A host that merely CONTAINS dev is not dev.
    expect(() => devOnlyOrigin('https://prod-dev.example.org')).toThrow();
    expect(() => devOnlyOrigin('https://example.org/dev.example.org')).toThrow();
    expect(() => devOnlyOrigin('not a url')).toThrow('not a URL');
  });

  it('refuses plain http for a remote dev', () => {
    expect(() => devOnlyOrigin('http://dev.example.org')).toThrow('over https');
  });
});

describe('tokens', () => {
  it('reads one per line, ignoring blanks and comments, and refuses none', () => {
    expect(parseTokens('# a\n\nt1\r\n  t2  \n')).toEqual(['t1', 't2']);
    expect(() => parseTokens('\n# nothing\n')).toThrow('no token');
  });

  it('shares accounts round robin when there are more viewers than tokens', () => {
    expect([0, 1, 2, 3, 4].map((i) => tokenFor(['a', 'b'], i))).toEqual(['a', 'b', 'a', 'b', 'a']);
  });
});

describe('the run summary', () => {
  const base = {
    samples: [
      { status: 200, ms: 20 },
      { status: 200, ms: 40 },
      { status: 503, ms: 5 },
    ],
    told: [1000, 1000, 2000],
    viewersSeen: 3,
    seconds: 3,
    viewers: 3,
    accounts: 3,
    keyReads: 3,
  };

  it('counts polls, rate, statuses and the told intervals, latency over the answered ones only', () => {
    expect(summarizeRun(base)).toEqual({
      viewers: 3,
      accounts: 3,
      seconds: 3,
      keyReads: 3,
      polls: 3,
      pollsPerSecond: 1,
      okLatencyMs: { n: 2, p50: 20, p95: 40, p99: 40, max: 40 },
      statuses: { 200: 2, 503: 1 },
      pollAfterMsTold: [1000, 2000],
      maxViewersSeen: 3,
      notes: [],
    });
  });

  it('says so when accounts are shared, instead of letting the viewer count flatter the cap', () => {
    const run = summarizeRun({ ...base, viewers: 10, accounts: 2 });
    expect(run.notes).toHaveLength(1);
    expect(run.notes[0]).toContain('10 viewers share 2 account(s)');
  });
});
