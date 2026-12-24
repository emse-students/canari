import { describe, expect, it } from 'vitest';
import { campusBars } from './campusBars';

describe('campusBars', () => {
  it('names campuses in words, never as slugs, and keeps the server order', () => {
    const bars = campusBars([
      { campus: 'saint-etienne', accounts: 600 },
      { campus: 'gardanne', accounts: 25 },
      { campus: null, accounts: 3 },
    ]);
    expect(bars.map((b) => b.label)).toEqual(['Saint-Étienne', 'Gardanne', 'Sans campus']);
    expect(bars.map((b) => b.value)).toEqual([600, 25, 3]);
    expect(bars.map((b) => b.valueLabel)).toEqual(['600', '25', '3']);
  });

  it('keeps a campus this build does not know, rather than dropping its accounts', () => {
    const [bar] = campusBars([{ campus: 'lyon', accounts: 4 }]);
    expect(bar).toMatchObject({ key: 'lyon', label: 'lyon', value: 4 });
  });
});
