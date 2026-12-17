import { describe, expect, it } from 'vitest';
import { parsePeopleView, peopleViewQuery } from './peopleViews';

describe('the views of /admin/people', () => {
  it('reads the three views, and an unknown or missing value as the directory', () => {
    expect(parsePeopleView('corrections')).toBe('corrections');
    expect(parsePeopleView('duplicates')).toBe('duplicates');
    expect(parsePeopleView('directory')).toBe('directory');
    expect(parsePeopleView(null)).toBe('directory');
    expect(parsePeopleView('nonsense')).toBe('directory');
  });

  it('writes the directory as the bare address and the queues as ?view=', () => {
    expect(peopleViewQuery('directory')).toBe('');
    expect(peopleViewQuery('corrections')).toBe('?view=corrections');
    expect(peopleViewQuery('duplicates')).toBe('?view=duplicates');
  });

  it('keeps what the old address carried, and its own view is replaced', () => {
    expect(peopleViewQuery('corrections', '?from=push')).toBe('?from=push&view=corrections');
    expect(peopleViewQuery('duplicates', '?view=other&x=1')).toBe('?x=1&view=duplicates');
    expect(peopleViewQuery('directory', '?view=corrections&x=1')).toBe('?x=1');
  });
});
