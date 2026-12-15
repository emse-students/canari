import { buildResults } from './canaquiz-results';
import { rankPlayers } from './canaquiz-ranking';
import type { GameQuestion } from './entities/quiz-game.entity';

const typedQ = {
  kind: 'typed_answer',
  prompt: 'Capital of France?',
  points: 1000,
  timeLimitSec: 20,
  config: { accepted: ['Paris'] },
} as unknown as GameQuestion;

const at = (n: number) => new Date(2026, 0, 1, 0, 0, n);
const p = (id: string, name: string, points: number, hidden = false) => ({
  id,
  name,
  points,
  streak: 0,
  joinedAt: at(Number(id.slice(1))),
  nameHidden: hidden,
});
const ans = (playerId: string, text: string, textHidden = false) => ({
  playerId,
  answer: { text },
  correct: text === 'Paris',
  points: 0,
  textHidden,
});

describe('the results of a finished game', () => {
  const ranked = rankPlayers([
    p('p1', 'Ana', 900),
    p('p2', 'Secret', 700, true),
    p('p3', 'Bo', 500),
    p('p4', 'Cy', 500),
  ]);
  const results = buildResults(
    [typedQ],
    [[ans('p1', 'Paris'), ans('p2', 'Berlin'), ans('p3', 'Rude words', true), ans('p4', 'Paris')]],
    ranked
  );

  it('NEVER carries a hidden pseudonym or a hidden typed text, anywhere in the body', () => {
    const body = JSON.stringify(results);
    expect(body).not.toContain('Secret');
    expect(body).not.toContain('Rude words');
    expect(results.hiddenPlayers).toBe(1);
    expect(results.questions[0].reveal.typedHidden).toBe(1);
    expect(results.questions[0].reveal.answered).toBe(4);
  });

  it('keeps the hidden player in the ranking by place, with no name', () => {
    expect(results.ranking.map((r) => [r.rank, r.name])).toEqual([
      [1, 'Ana'],
      [2, ''],
    ]);
  });

  it('never lists the lowest-scoring group with a rank or points: they are only counted, never named', () => {
    expect(results.ranking.map((r) => r.points)).not.toContain(500);
    expect(results.othersCount).toBe(2);
    expect(JSON.stringify(results)).not.toMatch(/"Bo"|"Cy"/);
  });

  it('lists everyone when the whole field is level', () => {
    const level = buildResults([], [], rankPlayers([p('p1', 'Ana', 100), p('p2', 'Bo', 100)]));
    expect(level.ranking).toHaveLength(2);
    expect(level.othersCount).toBe(0);
  });
});
