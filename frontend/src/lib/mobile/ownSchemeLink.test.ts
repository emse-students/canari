import { describe, expect, it } from 'vitest';
import { parseOwnLink } from './ownSchemeLink';

describe('parseOwnLink', () => {
  it.each([
    ['fr.emse.canari://callback/x?code=1#h', 'callback', '/x', '?code=1', '#h'],
    ['fr.emse.canari:///callback/x?code=1#h', 'callback', '/x', '?code=1', '#h'],
    ['fr.emse.canari://chat/g%201', 'chat', '/g%201', '', ''],
    ['fr.emse.canari://posts', 'posts', '', '', ''],
    ['fr.emse.canari:///posts?a=b', 'posts', '', '?a=b', ''],
    ['fr.emse.canari://', '', '', '', ''],
  ])('reads %s', (link, name, pathname, search, hash) => {
    expect(parseOwnLink(link)).toMatchObject({ name, pathname, search, hash });
  });

  it('exposes the query as parameters', () => {
    expect(
      parseOwnLink('fr.emse.canari:///callback?code=abc&state=xyz')?.searchParams.get('state')
    ).toBe('xyz');
  });

  it('ignores outer whitespace and embedded tabs or newlines, as the URL parser does', () => {
    expect(parseOwnLink(' fr.emse.canari://call\nback?code=1\t ')).toMatchObject({
      name: 'callback',
      search: '?code=1',
    });
  });

  it('returns null for any other scheme', () => {
    expect(parseOwnLink('https://canari.emse.fr/posts/1')).toBeNull();
    expect(parseOwnLink('other.app://callback')).toBeNull();
  });
});
