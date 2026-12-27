import { describe, expect, it } from 'vitest';
import { CLOUD_MAX_SIZE, CLOUD_MIN_SIZE, cloudWords } from './wordCloud';

describe('cloudWords', () => {
  it('draws the most frequent word largest and a word given least smallest', () => {
    const [a, b, c] = cloudWords([
      { text: 'lundi', count: 9 },
      { text: 'cafe', count: 4 },
      { text: 'sieste', count: 1 },
    ]);
    expect(a.size).toBe(CLOUD_MAX_SIZE);
    expect(c.size).toBe(CLOUD_MIN_SIZE);
    expect(b.size).toBeGreaterThan(c.size);
    expect(b.size).toBeLessThan(a.size);
  });

  it('keeps the text and the count of every word, in the order it was given', () => {
    const out = cloudWords([
      { text: 'a', count: 2 },
      { text: 'b', count: 1 },
    ]);
    expect(out.map((w) => [w.text, w.count])).toEqual([
      ['a', 2],
      ['b', 1],
    ]);
  });

  it('gives one middle size to words that all came as often (no most frequent one)', () => {
    const sizes = cloudWords([
      { text: 'a', count: 3 },
      { text: 'b', count: 3 },
    ]).map((w) => w.size);
    expect(new Set(sizes).size).toBe(1);
    expect(sizes[0]).toBeGreaterThan(CLOUD_MIN_SIZE);
    expect(sizes[0]).toBeLessThan(CLOUD_MAX_SIZE);
  });

  it('is empty for no word', () => {
    expect(cloudWords([])).toEqual([]);
  });

  it('never draws outside its bounds', () => {
    for (const w of cloudWords(
      Array.from({ length: 40 }, (_, i) => ({ text: `w${i}`, count: i + 1 }))
    )) {
      expect(w.size).toBeGreaterThanOrEqual(CLOUD_MIN_SIZE);
      expect(w.size).toBeLessThanOrEqual(CLOUD_MAX_SIZE);
    }
  });
});
