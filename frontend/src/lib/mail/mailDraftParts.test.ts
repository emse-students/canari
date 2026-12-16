import { describe, expect, it } from 'vitest';
import { proveDraftParts } from './mailDraftParts';

const stored = (...names: string[]) =>
  names.map((filename, i) => ({ part: String(i + 2), filename }));
const all = () => true;

describe('proveDraftParts', () => {
  it('refuses a part count that differs from what the save carried', () => {
    const proof = proveDraftParts([{ name: 'a', source: 'u1' }], stored('a', 'b'), all);
    expect(proof.ok).toBe(false);
  });

  it('refuses a carried name the read-back does not list (renamed or lost)', () => {
    const proof = proveDraftParts([{ name: 'a', source: 'u1' }], stored('a (1)'), all);
    expect(proof.ok).toBe(false);
  });

  it('ties a part to its upload by a name that is alone on both sides, in any order', () => {
    const proof = proveDraftParts(
      [
        { name: 'a', source: 'u1' },
        { name: 'b', source: 'u2' },
      ],
      stored('b', 'a'),
      all
    );
    expect(proof).toMatchObject({ ok: true });
    if (proof.ok) {
      expect(proof.proven.parts).toEqual([
        { part: '2', filename: 'b', source: 'u2' },
        { part: '3', filename: 'a', source: 'u1' },
      ]);
      expect(proof.proven.ambiguous).toEqual([]);
    }
  });

  it('duplicate names: proven and ambiguous while every file is live, refused once one is gone', () => {
    const carried = [
      { name: 'x', source: 'u1' },
      { name: 'x', source: 'u2' },
    ];
    const live = proveDraftParts(carried, stored('x', 'x'), all);
    expect(live).toMatchObject({ ok: true });
    if (live.ok) {
      expect(live.proven.ambiguous.sort()).toEqual(['u1', 'u2']);
      expect(live.proven.parts.every((p) => p.source === null)).toBe(true);
    }
    const gone = proveDraftParts(carried, stored('x', 'x'), (id) => id !== 'u2');
    expect(gone.ok).toBe(false);
  });

  it('a part with no known name is counted but never tied to a source', () => {
    const proof = proveDraftParts(
      [
        { name: null, source: null },
        { name: 'b', source: 'u1' },
      ],
      stored('anything', 'b'),
      all
    );
    expect(proof).toMatchObject({ ok: true });
    if (proof.ok) expect(proof.proven.parts.map((p) => p.source)).toEqual([null, 'u1']);
  });
});
