import { rankPlayers, standingOf, topOf, type RankablePlayer } from './canaquiz-ranking';

const at = (n: number) => new Date(2026, 0, 1, 0, 0, n);
const player = (id: string, points: number, joined = 0, streak = 0): RankablePlayer => ({
  id,
  name: id.toUpperCase(),
  points,
  streak,
  joinedAt: at(joined),
});

describe('rankPlayers', () => {
  it('orders by points, shares the rank on a tie and keeps the joining order inside it', () => {
    const ranked = rankPlayers([player('c', 100, 3), player('a', 300, 1), player('b', 300, 2)]);
    expect(ranked.map((p) => [p.playerId, p.rank])).toEqual([
      ['a', 1],
      ['b', 1],
      ['c', 3],
    ]);
  });

  it('shows the head only', () => {
    const ranked = rankPlayers(
      Array.from({ length: 9 }, (_, i) => player(`p${i}`, 900 - i * 10, i))
    );
    expect(topOf(ranked)).toHaveLength(5);
  });
});

describe('standingOf: the gap is always toward the player ahead', () => {
  const ranked = rankPlayers([
    player('clara', 1000, 1),
    player('tom', 700, 2, 2),
    player('hugo', 580, 3),
    player('zoe', 100, 4, 5),
  ]);

  it('gives a follower the points to the player just above, never below', () => {
    const s = standingOf(ranked, 'hugo');
    expect(s?.rank).toBe(3);
    expect(s?.gapUp).toEqual({ playerId: 'tom', name: 'TOM', points: 120 });
    expect(s?.leadOver).toBeNull();
  });

  it('gives the leader the lead over the second', () => {
    const s = standingOf(ranked, 'clara');
    expect(s?.rank).toBe(1);
    expect(s?.gapUp).toBeNull();
    expect(s?.leadOver).toEqual({ playerId: 'tom', name: 'TOM', points: 300 });
  });

  it('treats the last player like any other: a gap up, no lead, no total, no "last"', () => {
    const s = standingOf(ranked, 'zoe');
    expect(s).toEqual({
      rank: 4,
      points: 100,
      streak: 5,
      gapUp: { playerId: 'hugo', name: 'HUGO', points: 480 },
      leadOver: null,
      of: null,
      onPodium: false,
    });
    expect(Object.keys(s ?? {})).not.toContain('last');
  });

  it('measures a tied follower to the nearest player strictly ahead', () => {
    const tied = rankPlayers([player('a', 500, 1), player('b', 300, 2), player('c', 300, 3)]);
    expect(standingOf(tied, 'c')?.gapUp).toEqual({ playerId: 'a', name: 'A', points: 200 });
  });

  it('gives a tied leader a lead of zero, and a lone leader no lead at all', () => {
    const tie = rankPlayers([player('a', 500, 1), player('b', 500, 2)]);
    expect(standingOf(tie, 'a')?.leadOver).toEqual({ playerId: 'b', name: 'B', points: 0 });
    expect(standingOf(rankPlayers([player('a', 5)]), 'a')?.leadOver).toBeNull();
  });

  it('tells a player how many are playing, except the one who holds the lowest points', () => {
    const r = rankPlayers([player('a', 500, 1), player('b', 300, 2), player('c', 100, 3)]);
    expect(standingOf(r, 'a')?.of).toBe(3);
    expect(standingOf(r, 'b')?.of).toBe(3);
    expect(standingOf(r, 'c')?.of).toBeNull();
    // Alone, or all level: nobody is last, so everybody may be told.
    expect(standingOf(rankPlayers([player('a', 5)]), 'a')?.of).toBe(1);
    const level = rankPlayers([player('a', 0, 1), player('b', 0, 2)]);
    expect(standingOf(level, 'b')?.of).toBe(2);
  });

  it('says onPodium by the rule that draws the podium: the lowest score is never on it', () => {
    // 3 players [1915, 934, 0]: the podium shows two, so the 0-point player is NOT on it.
    const three = rankPlayers([player('a', 1915, 1), player('b', 934, 2), player('c', 0, 3)]);
    expect(topOf(three, 3).map((p) => p.playerId)).toEqual(['a', 'b']);
    expect(['a', 'b', 'c'].map((id) => standingOf(three, id)?.onPodium)).toEqual([
      true,
      true,
      false,
    ]);
    // Everyone level: no last, everyone stands on the podium (up to three places).
    const level = rankPlayers([player('a', 5, 1), player('b', 5, 2)]);
    expect(standingOf(level, 'b')?.onPodium).toBe(true);
    // Fourth of five is off the three places even though not last.
    const five = rankPlayers([100, 90, 80, 70, 10].map((pts, i) => player(`p${i}`, pts, i)));
    expect([0, 1, 2, 3, 4].map((i) => standingOf(five, `p${i}`)?.onPodium)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
  });

  it('knows nobody it was not given', () => {
    expect(standingOf(ranked, 'nobody')).toBeNull();
  });
});

describe('topOf never lists the last player (but a lone or level field has none)', () => {
  const players = (n: number) =>
    rankPlayers(
      Array.from({ length: n }, (_, i) => ({
        id: `p${i}`,
        name: `P${i}`,
        points: 100 - i,
        streak: 0,
        joinedAt: new Date(i),
      }))
    );

  it.each([
    [1, 1],
    [2, 1],
    [3, 2],
    [5, 4],
    [6, 5],
    [40, 5],
  ])('with %i players the screen lists %i', (count, listed) => {
    expect(topOf(players(count))).toHaveLength(listed);
  });

  it('lists a lone player and a fully level field: nobody is behind the leader', () => {
    const level = (n: number) =>
      rankPlayers(
        Array.from({ length: n }, (_, i) => ({
          id: `p${i}`,
          name: `P${i}`,
          points: 0,
          streak: 0,
          joinedAt: new Date(i),
        }))
      );
    expect(topOf(level(1), 3)).toHaveLength(1);
    expect(topOf(level(3))).toHaveLength(3);
    expect(topOf(level(9), 3)).toHaveLength(3);
  });

  it.each([
    [[10, 0, 0], ['p0']],
    [
      [10, 5, 0, 0],
      ['p0', 'p1'],
    ],
    [
      [10, 10, 0],
      ['p0', 'p1'],
    ],
    [
      [10, 10, 0, 0, 0, 0, 0, 0],
      ['p0', 'p1'],
    ],
  ])('never lists anyone tied for the lowest score: %j', (points, listed) => {
    const ranked = rankPlayers(
      points.map((pts, i) => ({
        id: `p${i}`,
        name: `P${i}`,
        points: pts,
        streak: 0,
        joinedAt: new Date(i),
      }))
    );
    expect(topOf(ranked).map((p) => p.playerId)).toEqual(listed);
  });

  it('honours a smaller size (the podium)', () => {
    expect(topOf(players(3), 3)).toHaveLength(2);
    expect(topOf(players(9), 3)).toHaveLength(3);
  });
});

describe('a pseudonym the host hid', () => {
  const field = [
    { ...player('a', 300, 1), nameHidden: true },
    player('b', 200, 2),
    player('c', 100, 3),
  ];

  it('is masked in the rank itself, and keeps its place and points', () => {
    const ranked = rankPlayers(field);
    expect(ranked[0]).toMatchObject({ playerId: 'a', name: '', nameHidden: true, rank: 1 });
    expect(ranked[1]).not.toHaveProperty('nameHidden');
  });

  it('is masked in the neighbours another player is told about', () => {
    const s = standingOf(rankPlayers(field), 'b');
    expect(s?.gapUp?.name).toBe('');
    expect(JSON.stringify(s)).not.toContain('"A"');
  });
});
