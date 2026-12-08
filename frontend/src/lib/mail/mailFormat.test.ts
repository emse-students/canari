import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import {
  attachmentFileName,
  displayNameOf,
  isSelf,
  MAIL_LIST_FILTERS,
  mailListDate,
  mailListQuery,
  sendersLine,
  foldRecipients,
  initiallyExpanded,
} from './mailFormat';

/** The list's words: a sender, a date, a search - pure, the clock a parameter. */

const SELF = ['camille.martin@etu.example.test'];

describe('senders', () => {
  it('names a person by display name, else by the local part', () => {
    expect(displayNameOf({ address: 'bde@example.test', name: ' BDE ' })).toBe('BDE');
    expect(displayNameOf({ address: 'bde@example.test', name: null })).toBe('bde');
  });

  it('the account is "moi" (any case), each person once, three names at most', () => {
    expect(isSelf({ address: 'Camille.Martin@etu.example.test', name: null }, SELF)).toBe(true);
    const line = sendersLine(
      [
        { address: 'a@example.test', name: 'Alix' },
        { address: 'camille.martin@etu.example.test', name: 'Camille' },
        { address: 'A@example.test', name: 'Alix again' },
        { address: 'b@example.test', name: 'Bastien' },
        { address: 'c@example.test', name: 'Chloé' },
      ],
      SELF
    );
    expect(line).toBe(`Alix, ${m.mail_sender_me()}, Bastien`);
    expect(sendersLine([], SELF)).toBe(m.mail_sender_unknown());
  });
});

describe('mailListDate', () => {
  const now = new Date(2026, 10, 27, 15, 0).getTime();

  it('yesterday is a word, the rest is formatted for the locale', () => {
    expect(mailListDate(new Date(2026, 10, 26, 9, 0).getTime(), now)).toBe(m.mail_date_yesterday());
    const today = mailListDate(new Date(2026, 10, 27, 9, 5).getTime(), now);
    expect(today).toMatch(/09.05/);
    const lastYear = mailListDate(new Date(2025, 0, 3).getTime(), now);
    expect(lastYear).toMatch(/2025|25/);
  });
});

describe('mailListQuery', () => {
  it("ANDs the reader's words with the filter's term", () => {
    expect(MAIL_LIST_FILTERS).toEqual(['all', 'unread', 'flagged', 'attachment']);
    expect(mailListQuery('  gala ', 'all')).toBe('gala');
    expect(mailListQuery('', 'unread')).toBe('is:unread');
    expect(mailListQuery('from:bde', 'flagged')).toBe('(from:bde) is:flagged');
    // An `or` among the reader's words stays inside them (review of #4211, P3-6).
    expect(mailListQuery('gala or soiree', 'unread')).toBe('(gala or soiree) is:unread');
    // Unbalanced words would close the parentheses and escape the term: refused, typed (review P3-a).
    expect(() => mailListQuery('a ) or ( b', 'unread')).toThrow(
      expect.objectContaining({ kind: 'invalid_query' })
    );
    expect(mailListQuery('', 'attachment')).toBe('has:attachment');
  });
});

describe('attachmentFileName (review I4)', () => {
  it('reduces a stranger-written name to a bare basename', () => {
    expect(attachmentFileName('rapport.pdf')).toBe('rapport.pdf');
    expect(attachmentFileName('../../.ssh/authorized_keys')).toBe('authorized_keys');
    expect(attachmentFileName('C:\\Windows\\evil.exe')).toBe('evil.exe');
    expect(attachmentFileName('note.txt:hidden')).toBe('note.txthidden');
    expect(attachmentFileName('..bashrc')).toBe('bashrc');
    expect(attachmentFileName('a\u0000b\u001fc\u007f.txt')).toBe('abc.txt');
  });

  it('drops bidi controls, Windows-reserved characters and trailing dots or spaces (M-3)', () => {
    // U+202E makes "facture[U+202E]fdp.exe" read as "facture" + "exe.pdf".
    expect(attachmentFileName('facture\u202efdp.exe')).toBe('facturefdp.exe');
    expect(attachmentFileName('a\u2066b\u2069c\u200e\u200f.txt')).toBe('abc.txt');
    expect(attachmentFileName('ra<p>p"o|r?t*.pdf')).toBe('rapport.pdf');
    expect(attachmentFileName('photo.jpg. . ')).toBe('photo.jpg');
  });

  it('gives the generic name when nothing is left', () => {
    for (const name of ['', '..', '/', 'dir/', ' . ']) {
      expect(attachmentFileName(name)).toBe(m.mail_attachment_unnamed());
    }
  });
});

describe('foldRecipients', () => {
  it('names everyone up to one past the limit, then folds the rest into a count', () => {
    expect(foldRecipients(['a', 'b', 'c'])).toEqual({ shown: ['a', 'b', 'c'], others: 0 });
    expect(foldRecipients(['a', 'b', 'c', 'd', 'e'])).toEqual({ shown: ['a', 'b'], others: 3 });
    expect(foldRecipients([])).toEqual({ shown: [], others: 0 });
  });
});

describe('initiallyExpanded', () => {
  const msg = (id: string, unread = false) => ({ id, flags: { unread } });
  it('opens a lone message', () => {
    expect([...initiallyExpanded([msg('a')])]).toEqual(['a']);
  });
  it('opens the newest and every unread one, folds the earlier read ones', () => {
    const open = initiallyExpanded([msg('new'), msg('mid', true), msg('old')]);
    expect([...open].sort()).toEqual(['mid', 'new']);
  });
});
