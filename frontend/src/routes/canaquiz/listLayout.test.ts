import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A quiz card on a 393 px phone: the actions go BELOW the title and meta (side by side they shrank
 * the title to "Quiz ..." and wrapped the meta word by word). Pinned on the source because no
 * layout engine runs here: stacked by default, a row only from `sm`.
 */
describe('the quiz card layout on /canaquiz', () => {
  const src = readFileSync(join(process.cwd(), 'src/routes/canaquiz/+page.svelte'), 'utf8');

  it('stacks the card on a phone and rows it from sm', () => {
    expect(src).toContain('flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between');
  });

  it('lets the actions wrap instead of squeezing the title', () => {
    expect(src).toContain('<div class="flex flex-wrap gap-2">');
  });
});
