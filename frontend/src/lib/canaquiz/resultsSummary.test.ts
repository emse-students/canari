import { describe, expect, it } from 'vitest';
import { summaryLines, type SummaryLabels } from './resultsSummary';
import type { GameResults } from './gameTypes';

const labels: SummaryLabels = {
  title: 'Results',
  ranking: 'Ranking',
  others: (count: number) => `${count} other participants`,
  hiddenPlayers: (n) => `${n} hidden`,
  question: (n) => `Q${n}`,
  answered: (n) => `${n} answered`,
  correct: (n) => `${n} correct`,
  typedHidden: (n) => `${n} typed hidden`,
  points: (n) => `${n} pts`,
  hiddenName: 'Hidden name',
};

const results = {
  questions: [
    {
      index: 0,
      question: { kind: 'typed_answer', prompt: 'Capital?', points: 1000, timeLimitSec: 20 },
      reveal: {
        index: 0,
        kind: 'typed_answer',
        scored: true,
        correct: ['Paris'],
        counts: null,
        answered: 3,
        correctCount: 1,
        typed: [{ text: 'Paris', count: 1, correct: true }],
        typedHidden: 2,
      },
    },
  ],
  ranking: [
    { playerId: 'a', name: 'Ana', points: 900, rank: 1, streak: 0 },
    { playerId: 'b', name: '', points: 700, rank: 2, streak: 0 },
  ],
  othersCount: 2,
  hiddenPlayers: 1,
  playerCount: 4,
} as unknown as GameResults;

describe('summaryLines', () => {
  const text = summaryLines(results, labels).map((l) => l.text);

  it('prints each question with its spellings and counts the hidden ones without naming them', () => {
    expect(text).toContain('Q1 - Capital?');
    expect(text).toContain('Paris (1)');
    expect(text).toContain('2 typed hidden');
  });

  it('prints the ranking by rank, a hidden pseudonym under the neutral label', () => {
    expect(text).toContain('1. Ana - 900 pts');
    expect(text).toContain('2. Hidden name - 700 pts');
  });

  it('counts the players left out of the ranking, never naming them', () => {
    expect(text).toContain('2 other participants');
    expect(text.join('\n')).not.toMatch(/Bo|Cy/);
  });
});
