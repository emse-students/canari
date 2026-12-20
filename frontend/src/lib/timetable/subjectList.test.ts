import { describe, expect, it } from 'vitest';
import { subjectRows } from './subjectList';

describe('subjectRows', () => {
  it('folds the sessions of one subject into one row, labelled by its shortest title', () => {
    const rows = subjectRows([
      'Cours Maths',
      'TD Maths',
      'Examen ecrit Maths - groupe 2',
      'Physique',
    ]);
    expect(rows.map((r) => r.key)).toEqual(['maths', 'physique']);
    expect(rows[0].label.length).toBeLessThanOrEqual('TD Maths'.length);
  });

  it('is empty without lessons', () => {
    expect(subjectRows([])).toEqual([]);
  });
});
