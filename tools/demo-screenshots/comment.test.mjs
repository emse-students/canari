import { describe, expect, test } from 'bun:test';
import { MARKER, isShotName, renderComment, renderCrash } from './comment.mjs';

const url = (side, name) => `https://img.example/${side}/${name}`;

describe('the visual diff comment', () => {
  test('says plainly that nothing differs', () => {
    const md = renderComment({ differing: [], identical: 40, missing: [] }, { imageUrl: url, runUrl: 'https://run.example/1' });
    expect(md).toContain(MARKER);
    expect(md).toContain('Aucune différence visible sur les 40 captures comparées.');
    expect(md).not.toContain('<img');
  });

  test('draws only the screens that differ, before and after', () => {
    const md = renderComment({ differing: ['feed-dark-phone.png'], identical: 39, missing: [] }, { imageUrl: url, runUrl: 'https://run.example/1' });
    expect(md).toContain('Fil · sombre · téléphone');
    expect(md).toContain('https://img.example/before/feed-dark-phone.png');
    expect(md).toContain('https://img.example/after/feed-dark-phone.png');
    expect(md.match(/<img/g)).toHaveLength(2);
  });

  test('never lets a name from the untrusted report reach the markdown or a URL', () => {
    expect(isShotName('feed-dark-phone.png')).toBe(true);
    for (const bad of ['../x-dark-phone.png', 'feed-dark-phone.png"><script>', 'nope-dark-phone.png', 'feed-blue-phone.png']) {
      expect(isShotName(bad)).toBe(false);
    }
    const md = renderComment({ differing: ['feed-dark-phone.png"><script>.png'], identical: 0, missing: [] }, { imageUrl: url, runUrl: 'x' });
    expect(md).not.toContain('script');
    expect(md).toContain('Aucune différence visible');
  });

  test('a crash of the tool is its own comment, on the same marker', () => {
    const md = renderCrash('https://run.example/2');
    expect(md).toContain(MARKER);
    expect(md).toContain("L'outil de captures a échoué");
  });

  test('refuses a report whose identical count is not a non-negative integer', () => {
    for (const bad of ['40', -1, 1.5, '<b>x</b>', null, undefined]) {
      expect(() => renderComment({ differing: [], identical: bad, missing: [] }, { imageUrl: url, runUrl: 'x' })).toThrow();
    }
  });

  test('never embeds a picture the publisher skipped: it says "image absente"', () => {
    const md = renderComment(
      { differing: ['feed-dark-phone.png'], identical: 39, missing: [] },
      { imageUrl: url, runUrl: 'x', published: new Set(['before/feed-dark-phone.png']) }
    );
    expect(md).toContain('https://img.example/before/feed-dark-phone.png');
    expect(md).not.toContain('https://img.example/after/feed-dark-phone.png');
    expect(md).toContain('image absente');
    expect(md.match(/<img/g)).toHaveLength(1);
  });
});
