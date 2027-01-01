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
  sliderRight: (v, margin) => `right ${v} +-${margin}`,
  pinInside: (i, o) => `pins ${i} in ${o} out`,
  pinsDropped: (n) => `${n} pins`,
  scaleAverage: (a) => `average ${a}`,
  nps: (n) => `nps ${n.score}`,
  brainstorm: (i, g) => `${i} ideas in ${g} groups`,
  brainstormTop: (t, v) => `${t}: ${v} votes`,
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

  it('prints a scale as its mean, its net promoter score and one line per value', () => {
    const scale = {
      questions: [
        {
          index: 0,
          question: {
            kind: 'scale',
            prompt: 'Recommend?',
            points: 0,
            timeLimitSec: 20,
            min: 0,
            max: 2,
          },
          reveal: {
            index: 0,
            kind: 'scale',
            scored: false,
            correct: null,
            counts: [1, 0, 2],
            answered: 3,
            correctCount: 0,
            average: 1.3,
            nps: { promoters: 2, passives: 0, detractors: 1, score: 33 },
          },
        },
      ],
      ranking: [],
      othersCount: 0,
      hiddenPlayers: 0,
      playerCount: 3,
    } as unknown as GameResults;
    const lines = summaryLines(scale, labels).map((l) => l.text);
    expect(lines).toEqual(
      expect.arrayContaining(['average 1.3', 'nps 33', '0: 1', '1: 0', '2: 2'])
    );
  });

  it('prints an ordering as the right order, each rank with how many placed it right', () => {
    const ordering = {
      questions: [
        {
          index: 0,
          question: {
            kind: 'ordering',
            prompt: 'Oldest first',
            points: 1000,
            timeLimitSec: 20,
            items: ['C', 'A', 'B'],
          },
          reveal: {
            index: 0,
            kind: 'ordering',
            scored: true,
            correct: [1, 2, 0],
            counts: [3, 2, 1],
            answered: 4,
            correctCount: 1,
          },
        },
      ],
      ranking: [],
      othersCount: 0,
      hiddenPlayers: 0,
      playerCount: 4,
    } as unknown as GameResults;
    const lines = summaryLines(ordering, labels).map((l) => l.text);
    expect(lines).toContain('1. A: 3');
    expect(lines).toContain('2. B: 2');
    expect(lines).toContain('3. C: 1');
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

describe('summaryLines of a slider', () => {
  it('prints the right value with its margin', () => {
    const slider = {
      questions: [
        {
          index: 0,
          question: {
            kind: 'slider',
            prompt: 'How many?',
            points: 1000,
            timeLimitSec: 20,
            min: 0,
            max: 99,
          },
          reveal: {
            index: 0,
            kind: 'slider',
            scored: true,
            correct: [42],
            counts: [0, 0, 0, 0, 3, 1, 0, 0, 0, 1],
            margin: 8,
            answered: 5,
            correctCount: 4,
          },
        },
      ],
      ranking: [],
      othersCount: 0,
      hiddenPlayers: 0,
      playerCount: 5,
    } as unknown as GameResults;
    const lines = summaryLines(slider, labels).map((l) => l.text);
    expect(lines).toContain('right 42 +-8');
  });
});

describe('summaryLines of a word cloud', () => {
  it('lists each visible word with its count and the number hidden, never a hidden text', () => {
    const cloud = {
      questions: [
        {
          index: 0,
          question: { kind: 'word_cloud', prompt: 'One word?', points: 0, timeLimitSec: 20 },
          reveal: {
            index: 0,
            kind: 'word_cloud',
            scored: false,
            correct: null,
            counts: [],
            answered: 5,
            correctCount: 0,
            typed: [
              { text: 'lundi', count: 3, correct: false },
              { text: 'cafe', count: 1, correct: false },
            ],
            typedHidden: 1,
          },
        },
      ],
      ranking: [],
      othersCount: 0,
      hiddenPlayers: 0,
      playerCount: 0,
    } as unknown as GameResults;
    const text = summaryLines(cloud, labels).map((l) => l.text);
    expect(text).toContain('lundi (3)');
    expect(text).toContain('cafe (1)');
    expect(text).toContain('1 typed hidden');
    expect(text.join('\n')).not.toContain('correct');
  });
});

describe('summaryLines of the pin questions', () => {
  const pinResults = {
    questions: [
      {
        index: 0,
        question: { kind: 'pin', prompt: 'Where?', points: 1000, timeLimitSec: 20 },
        reveal: {
          index: 0,
          kind: 'pin',
          scored: true,
          correct: null,
          counts: [3, 1],
          answered: 4,
          correctCount: 3,
          pins: [],
        },
      },
      {
        index: 1,
        question: { kind: 'drop_pin', prompt: 'Where to?', points: 0, timeLimitSec: 20 },
        reveal: {
          index: 1,
          kind: 'drop_pin',
          scored: false,
          correct: null,
          counts: [],
          answered: 2,
          correctCount: 0,
          pins: [
            { x: 0.1, y: 0.2 },
            { x: 0.3, y: 0.4 },
          ],
        },
      },
    ],
    ranking: [],
    othersCount: 0,
    hiddenPlayers: 0,
    playerCount: 4,
  } as unknown as GameResults;

  it('prints the pins inside and outside the area, and how many a drop pin collected', () => {
    const text = summaryLines(pinResults, labels).map((l) => l.text);
    expect(text).toContain('pins 3 in 1 out');
    expect(text).toContain('2 pins');
  });
});

describe('summaryLines of a brainstorm', () => {
  const brainResults = {
    questions: [
      {
        index: 0,
        question: { kind: 'brainstorm', prompt: 'Ideas?', points: 0, timeLimitSec: 30 },
        reveal: {
          index: 0,
          kind: 'brainstorm',
          scored: false,
          correct: null,
          counts: [],
          answered: 3,
          correctCount: 0,
          brainstorm: {
            ideaCount: 7,
            groupCount: 4,
            top: [
              { groupId: 0, text: 'Pizza night', votes: 5, ideaCount: 3 },
              { groupId: 2, text: 'Karaoke', votes: 2, ideaCount: 1 },
            ],
          },
        },
      },
    ],
    ranking: [],
    othersCount: 0,
    hiddenPlayers: 0,
    playerCount: 3,
  } as unknown as GameResults;

  it('prints the counts and the most voted groups, and never an author', () => {
    const text = summaryLines(brainResults, labels).map((l) => l.text);
    expect(text).toContain('7 ideas in 4 groups');
    expect(text).toContain('Pizza night: 5 votes');
    expect(text).toContain('Karaoke: 2 votes');
    expect(text.join(' ')).not.toContain('playerId');
  });
});
