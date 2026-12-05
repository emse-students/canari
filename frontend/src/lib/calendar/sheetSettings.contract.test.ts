/**
 * The export page's half of `libs/contracts/calendar-sheet-settings.json`, also read by the social
 * service's `calendar-month-rules.spec.ts` - so a control never offers a value a saved month refuses.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BLUR_MAX_PX,
  CELL_BORDER_COLORS,
  CELL_BORDER_WIDTHS,
  DEFAULT_EXPORT_OPTIONS,
  SCRIM_MAX,
  VIGNETTE_MAX,
} from '$lib/utils/calendarExport';

const CONTRACT = JSON.parse(
  readFileSync(
    join(__dirname, '..', '..', '..', '..', 'libs', 'contracts', 'calendar-sheet-settings.json'),
    'utf8'
  )
) as {
  numbers: Record<string, { min: number; max: number; default: number }>;
  colors: Record<string, string>;
  choices: Record<string, { values: unknown[]; default: unknown }>;
};

describe('the export page follows the shared sheet-settings contract', () => {
  it('starts from the defaults the contract names, and from nothing else', () => {
    const defaults = {
      ...Object.fromEntries(Object.entries(CONTRACT.numbers).map(([k, v]) => [k, v.default])),
      ...CONTRACT.colors,
      ...Object.fromEntries(Object.entries(CONTRACT.choices).map(([k, v]) => [k, v.default])),
    };
    expect({ ...DEFAULT_EXPORT_OPTIONS }).toEqual(defaults);
  });

  it('offers the bounds the contract names', () => {
    expect(CONTRACT.numbers.scrimOpacity.max).toBe(SCRIM_MAX);
    expect(CONTRACT.numbers.vignetteOpacity.max).toBe(VIGNETTE_MAX);
    expect(CONTRACT.numbers.bgBlur.max).toBe(BLUR_MAX_PX);
    for (const key of ['bgOpacity', 'cellBgOpacity', 'logoOpacity']) {
      expect(CONTRACT.numbers[key]).toMatchObject({ min: 0, max: 100 });
    }
    expect(CONTRACT.choices.cellBorderWidth.values).toEqual([...CELL_BORDER_WIDTHS]);
    expect(CONTRACT.choices.cellBorderColor.values).toEqual([...CELL_BORDER_COLORS]);
  });
});
