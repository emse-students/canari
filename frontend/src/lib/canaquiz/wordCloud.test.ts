import { describe, expect, it } from 'vitest';
import {
  CLOUD_FLOOR_SIZE,
  CLOUD_HEIGHT_BUDGET,
  CLOUD_MAX_SIZE,
  cloudHeight,
  cloudWords,
} from './wordCloud';

describe('cloudWords', () => {
  it('draws the most frequent word largest and a word given least smallest', () => {
    const [a, b, c] = cloudWords([
      { text: 'lundi', count: 9 },
      { text: 'cafe', count: 4 },
      { text: 'sieste', count: 1 },
    ]);
    expect(a.size).toBe(CLOUD_MAX_SIZE);
    expect(c.size).toBeGreaterThanOrEqual(CLOUD_FLOOR_SIZE);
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
    expect(sizes[0]).toBeGreaterThan(CLOUD_FLOOR_SIZE);
    expect(sizes[0]).toBeLessThan(CLOUD_MAX_SIZE);
  });

  it('is empty for no word', () => {
    expect(cloudWords([])).toEqual([]);
  });

  it('never draws outside its bounds', () => {
    for (const w of cloudWords(
      Array.from({ length: 40 }, (_, i) => ({ text: `w${i}`, count: i + 1 }))
    )) {
      expect(w.size).toBeGreaterThanOrEqual(CLOUD_FLOOR_SIZE);
      expect(w.size).toBeLessThanOrEqual(CLOUD_MAX_SIZE);
    }
  });
});

describe('a full cloud fits the stage', () => {
  const long = (i: number) => `${String(i).padStart(2, '0')}${'x'.repeat(18)}`;

  it('shrinks 40 distinct twenty-character words until they fit the height budget', () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ text: long(i), count: 40 - i }));
    const words = cloudWords(rows);
    expect(words).toHaveLength(40);
    expect(cloudHeight(words)).toBeLessThanOrEqual(CLOUD_HEIGHT_BUDGET);
    expect(Math.max(...words.map((w) => w.size))).toBeLessThan(CLOUD_MAX_SIZE);
    expect(Math.min(...words.map((w) => w.size))).toBeGreaterThanOrEqual(CLOUD_FLOOR_SIZE);
  });

  it('fits when every one of the 40 came as often too', () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ text: long(i), count: 2 }));
    expect(cloudHeight(cloudWords(rows))).toBeLessThanOrEqual(CLOUD_HEIGHT_BUDGET);
  });

  it('does not shrink a small cloud: a few short words keep the largest size', () => {
    const words = cloudWords([
      { text: 'lundi', count: 5 },
      { text: 'cafe', count: 1 },
    ]);
    expect(words[0].size).toBe(CLOUD_MAX_SIZE);
  });

  it('the estimate grows with the words, so the budget is a real limit', () => {
    const one = [{ text: 'x'.repeat(20), size: CLOUD_MAX_SIZE }];
    const many = Array.from({ length: 40 }, () => one[0]);
    expect(cloudHeight(many)).toBeGreaterThan(CLOUD_HEIGHT_BUDGET);
  });
});
