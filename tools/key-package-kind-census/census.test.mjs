import { describe, expect, test } from 'bun:test';
import {
  CURRENT,
  CURRENT_FALLBACK,
  LEGACY,
  LEGACY_FALLBACK,
} from '../../apps/chat-delivery-service/src/testing/key-package-fixtures.ts';
import { census, classify, isZero, leafExtensionTypes } from './census.mjs';

describe('classify', () => {
  test('a current one-time package and a current fallback list the type', () => {
    expect(classify(CURRENT)).toBe('lists');
    expect(classify(CURRENT_FALLBACK)).toBe('lists');
  });

  test('a pre-phase-1 package lacks it, one-time and fallback alike', () => {
    expect(classify(LEGACY)).toBe('lacks');
    expect(classify(LEGACY_FALLBACK)).toBe('lacks');
  });

  test('the fallback lists LastResort (type 10) next to the kind type', () => {
    expect(leafExtensionTypes(Buffer.from(CURRENT_FALLBACK, 'base64'))).toContain(10);
    expect(leafExtensionTypes(Buffer.from(LEGACY_FALLBACK, 'base64'))).toContain(10);
  });

  test('garbage and truncation are unreadable, never "lists"', () => {
    expect(classify('')).toBe('unreadable');
    expect(classify('AAEA')).toBe('unreadable');
    expect(classify(CURRENT.slice(0, 120))).toBe('unreadable');
  });
});

describe('census', () => {
  const row = (kind, b64) => `${kind}\t${b64}`;
  const trailer = (kind, n) => `#count\t${kind}\t${n}`;
  // psql -q -At output: rows then the database's own trailer per kind, no BEGIN/ROLLBACK tags.
  const stream = (oneTime, fallback, counts = [oneTime.length, fallback.length]) =>
    [
      ...oneTime.map((b) => row('one_time', b)),
      trailer('one_time', counts[0]),
      ...fallback.map((b) => row('fallback', b)),
      trailer('fallback', counts[1]),
    ].join('\n');

  test('counts per kind and proves a zero only when nothing lacks or is unreadable', () => {
    const ok = census(stream([CURRENT, CURRENT], [CURRENT_FALLBACK]));
    expect(ok.one_time).toEqual({ served: 2, lists: 2, lacks: 0, unreadable: 0 });
    expect(ok.fallback.served).toBe(1);
    expect(isZero(ok)).toBe(true);
  });

  test('one legacy row, wherever it sits, breaks the zero', () => {
    expect(isZero(census(stream([CURRENT, LEGACY], [CURRENT_FALLBACK])))).toBe(false);
    expect(isZero(census(stream([CURRENT], [LEGACY_FALLBACK])))).toBe(false);
  });

  test('an unreadable or malformed line breaks the zero instead of hiding in it', () => {
    expect(isZero(census(stream([CURRENT, 'zz'], [CURRENT_FALLBACK])))).toBe(false);
    const m = census(stream([CURRENT], [CURRENT_FALLBACK]) + '\nnonsense line');
    expect(m.malformed).toBe(1);
    expect(isZero(m)).toBe(false);
  });

  test('a census of nothing proves nothing', () => {
    expect(isZero(census('\n\n'))).toBe(false);
  });

  test('psql tags in the stream (no -q) make it NOT ZERO, never silently ignored', () => {
    const tagged = 'BEGIN\n' + stream([CURRENT], [CURRENT_FALLBACK]) + '\nROLLBACK';
    expect(census(tagged).malformed).toBe(2);
    expect(isZero(census(tagged))).toBe(false);
  });

  test('a stream cut after the first kind (failed second statement) is NOT ZERO: the kind block is missing', () => {
    const cut = [row('one_time', CURRENT), trailer('one_time', 1)].join('\n');
    const c = census(cut);
    expect(c.trailerProblems).toEqual(['fallback: trailer missing']);
    expect(isZero(c)).toBe(false);
  });

  test('a row count that differs from the database trailer is NOT ZERO', () => {
    const c = census(stream([CURRENT], [CURRENT_FALLBACK], [2, 1]));
    expect(c.trailerProblems).toEqual(['one_time: database counted 2, parsed 1']);
    expect(isZero(c)).toBe(false);
  });

  test('a legitimately empty fallback kind with its trailer of 0 is complete', () => {
    expect(isZero(census(stream([CURRENT], [])))).toBe(true);
  });

  test('a duplicated or non-numeric trailer is malformed', () => {
    expect(census(stream([CURRENT], []) + '\n' + trailer('one_time', 1)).malformed).toBe(1);
    expect(census(stream([CURRENT], []) + '\n#count\tfallback\tx').malformed).toBe(1);
  });
});
