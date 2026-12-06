import { finalRekeyTarget, planRekeyRecord } from './owedRekeys';

const rec = (fromId: string, toId: string) => ({ fromId, toId, attempts: 0 });

describe('finalRekeyTarget', () => {
  it('follows a chain to its end, so A -> B then B -> C moves A to C', () => {
    expect(finalRekeyTarget([rec('A', 'B'), rec('B', 'C')], 'A')).toBe('C');
    expect(finalRekeyTarget([rec('B', 'C'), rec('A', 'B')], 'A')).toBe('C');
    expect(finalRekeyTarget([rec('A', 'B'), rec('B', 'C')], 'B')).toBe('C');
  });

  it('an id with no record resolves to itself, and a cycle ends the walk', () => {
    expect(finalRekeyTarget([rec('A', 'B')], 'Z')).toBe('Z');
    expect(finalRekeyTarget([rec('A', 'B'), rec('B', 'A')], 'A')).toBe('B');
  });
});

describe('planRekeyRecord - the newest re-key wins', () => {
  it('B -> A after an owed A -> B drops A -> B and records B -> A', () => {
    expect(planRekeyRecord([rec('A', 'B')], 'B', 'A')).toEqual({
      target: 'A',
      rewrite: [],
      drop: [{ fromId: 'A', toId: 'B' }],
    });
  });

  it('B -> C after an owed A -> B re-points A at C', () => {
    expect(planRekeyRecord([rec('A', 'B')], 'B', 'C')).toEqual({
      target: 'C',
      rewrite: [{ fromId: 'A', toId: 'C' }],
      drop: [],
    });
  });

  it('a re-key resolves through what is owed, and one that loops onto itself has no target', () => {
    expect(planRekeyRecord([rec('B', 'C')], 'A', 'B').target).toBe('C');
    expect(planRekeyRecord([rec('B', 'A')], 'A', 'B').target).toBe('B');
    expect(planRekeyRecord([], 'A', 'A').target).toBeNull();
  });
});
