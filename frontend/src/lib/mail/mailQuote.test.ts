// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { splitQuotedHtml, splitQuotedText } from './mailQuote';

describe('splitQuotedText', () => {
  it('folds the "> " lines and the attribution above them', () => {
    const text =
      'Merci, c est bon.\n\nLe 9 dec. 2026 a 10:00, Anne a ecrit :\n> Peux-tu confirmer ?\n> Merci';
    expect(splitQuotedText(text)).toEqual({
      visible: 'Merci, c est bon.',
      quoted: 'Le 9 dec. 2026 a 10:00, Anne a ecrit :\n> Peux-tu confirmer ?\n> Merci',
    });
  });

  it('folds an English attribution too', () => {
    const r = splitQuotedText('Ok\nOn Wed, 9 Dec 2026, Bob wrote:\n> hi');
    expect(r.visible).toBe('Ok');
    expect(r.quoted.startsWith('On Wed')).toBe(true);
  });

  it('folds a "Mail original" block and everything after it', () => {
    const r = splitQuotedText('Salut\n\n----- Mail original -----\nDe : x\nObjet : y\n\ncorps');
    expect(r.visible).toBe('Salut');
    expect(r.quoted.startsWith('----- Mail original -----')).toBe(true);
    expect(r.quoted.endsWith('corps')).toBe(true);
  });

  it('folds an Original Message separator', () => {
    expect(splitQuotedText('A\n-----Original Message-----\nB').quoted).toContain('B');
  });

  it('leaves a text with no quote whole', () => {
    expect(splitQuotedText('Bonjour\nA demain')).toEqual({
      visible: 'Bonjour\nA demain',
      quoted: '',
    });
  });

  it('never hides a message that is only a quote', () => {
    expect(splitQuotedText('> a\n> b')).toEqual({ visible: '> a\n> b', quoted: '' });
  });

  it('never folds an interleaved answer away', () => {
    const text = 'Intro\n> question 1\n\nreponse 1\n\n> question 2\n\nreponse 2';
    expect(splitQuotedText(text)).toEqual({ visible: text, quoted: '' });
  });
});

describe('splitQuotedHtml', () => {
  it('removes a gmail_quote block', () => {
    const r = splitQuotedHtml(
      '<div>Merci</div><div class="gmail_quote"><blockquote>old</blockquote></div>'
    );
    expect(r.quoted).toBe(true);
    expect(r.visible).toContain('Merci');
    expect(r.visible).not.toContain('old');
  });

  it('removes a blockquote cite', () => {
    const r = splitQuotedHtml('<p>ok</p><blockquote type="cite">older</blockquote>');
    expect(r.quoted).toBe(true);
    expect(r.visible).not.toContain('older');
  });

  it("removes Outlook's reply header and everything after it", () => {
    const r = splitQuotedHtml(
      '<div>ok</div><div id="appendonsend"></div><hr><div id="divRplyFwdMsg">From: x</div><div>old body</div>'
    );
    expect(r.quoted).toBe(true);
    expect(r.visible).not.toContain('old body');
    expect(r.visible).not.toContain('From: x');
    expect(r.visible).toContain('ok');
  });

  it('leaves an html with no quote untouched', () => {
    const html = '<p>hello</p>';
    expect(splitQuotedHtml(html)).toEqual({ visible: html, quoted: false });
  });

  it('never hides a message that is only a quote', () => {
    const html = '<blockquote>all of it</blockquote>';
    expect(splitQuotedHtml(html)).toEqual({ visible: html, quoted: false });
  });
});
