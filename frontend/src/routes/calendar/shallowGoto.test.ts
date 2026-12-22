import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The agenda's `afterNavigate` re-reads `?association=` and may open a named event. A shallow
 * `goto` is not an arrival at the agenda, so the handler must return BEFORE it touches either
 * (the page cannot be mounted here: it reads the whole session, so the order is read from source).
 */
describe('calendar afterNavigate and a shallow goto', () => {
  const src = readFileSync(join(__dirname, '+page.svelte'), 'utf8');
  const handler = src.slice(src.indexOf('afterNavigate((n) => {'));

  it('returns on a shallow goto before it reads the filter or opens an event', () => {
    const guard = handler.indexOf("n.shallow && n.type === 'goto'");
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(handler.indexOf('filterAssociationId = next'));
    expect(guard).toBeLessThan(handler.indexOf('openNamedEvent('));
  });
});
