import { describe, it, expect } from 'vitest';
import { titleFromUrlPath } from './linkTitleFromPath';

describe('titleFromUrlPath', () => {
  it('reads the last segment', () => {
    expect(titleFromUrlPath('/interne/patrimoine/associations/miprod')).toBe('Miprod');
  });
  it('drops the extension and turns separators into spaces', () => {
    expect(titleFromUrlPath('/docs/getting_started.html')).toBe('Getting started');
    expect(titleFromUrlPath('/a/b+c--d.php')).toBe('B c d');
  });
  it('decodes percent escapes, and keeps a malformed one raw', () => {
    expect(titleFromUrlPath('/caf%C3%A9-du-coin')).toBe('Café du coin');
    expect(titleFromUrlPath('/bad%E0%A4%A-name')).toBe('Bad%E0%A4%A name');
  });
  it('skips numeric ids and generic words, falling back to the previous segment', () => {
    expect(titleFromUrlPath('/2026/leaderboard/private/view/4561917')).toBe('Private');
    expect(titleFromUrlPath('/blog/index.html')).toBe('Blog');
  });
  it('skips opaque ids', () => {
    expect(titleFromUrlPath('/news/0123456789abcdef0123')).toBe('News');
    expect(titleFromUrlPath('/news/xkcdqz')).toBe('News');
  });
  it('is null when nothing qualifies', () => {
    expect(titleFromUrlPath('/')).toBeNull();
    expect(titleFromUrlPath('')).toBeNull();
    expect(titleFromUrlPath('/123/456')).toBeNull();
    expect(titleFromUrlPath('/view')).toBeNull();
  });
});
