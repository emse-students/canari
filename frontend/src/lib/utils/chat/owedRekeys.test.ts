import { finalRekeyTarget } from './owedRekeys';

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
