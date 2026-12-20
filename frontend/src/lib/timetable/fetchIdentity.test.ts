import { describe, expect, it } from 'vitest';
import { contentId } from './fetchIdentity';

describe('contentId', () => {
  it('is the same for the same text and differs when one character does', () => {
    const a = 'BEGIN:VCALENDAR\nEND:VCALENDAR';
    expect(contentId(a)).toBe(contentId(a));
    expect(contentId(a)).not.toBe(contentId(a.replace('BEGIN', 'BEGIN ')));
    expect(contentId(a)).not.toBe(contentId(a.replace('END', 'ENd')));
  });
});
