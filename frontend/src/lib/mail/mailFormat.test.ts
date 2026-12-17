import { describe, expect, it } from 'vitest';
import type { MailAddress } from './mailTypes';
import { m } from '$lib/paraglide/messages';
import {
  attachmentFileName,
  attachmentViewKind,
  displayNameOf,
  isSelf,
  MAIL_LIST_FILTERS,
  mailDayGroup,
  newestFirst,
  mailListDate,
  mailListQuery,
  sendersLine,
  rowFaces,
  mailFirstName,
  foldRecipients,
} from './mailFormat';

/** The list's words: a sender, a date, a search - pure, the clock a parameter. */

const SELF = ['camille.martin@etu.example.test'];

describe('senders', () => {
  it('names a person by display name, else by the local part', () => {
    expect(displayNameOf({ address: 'bde@example.test', name: ' BDE ' })).toBe('BDE');
    expect(displayNameOf({ address: 'bde@example.test', name: null })).toBe('bde');
  });

  const who = (first: string, family = 'NOM'): MailAddress => ({
    address: `${first.toLowerCase()}@example.test`,
    name: `${first} ${family}`,
  });
  const me: MailAddress = { address: 'Camille.Martin@etu.example.test', name: 'Camille' };

  it('the account is "moi" (any case) and is recognised by an alias too', () => {
    expect(isSelf(me, SELF)).toBe(true);
  });

  it('Zimbra lists senders OLDEST first: the row reads newest first, faces in that order', () => {
    const thread = [who('Arnauld'), who('Jacques'), who('Anne')];
    expect(sendersLine(thread, SELF)).toBe('Anne, Jacques, Arnauld');
    expect(rowFaces(thread, SELF).map((a) => a.address)).toEqual([
      'anne@example.test',
      'jacques@example.test',
    ]);
  });

  it('"moi" is always last, one other is named in full, and counts as one face', () => {
    const line = sendersLine([me, who('Sandrine', 'BONNY')], SELF);
    expect(line).toBe(`Sandrine BONNY, ${m.mail_sender_me()}`);
    expect(sendersLine([who('Bruno', 'MAYORGAS'), me, who('Bruno', 'MAYORGAS')], SELF)).toBe(
      `Bruno MAYORGAS, ${m.mail_sender_me()}`
    );
    expect(rowFaces([me, who('Sandrine', 'BONNY')], SELF).map((a) => a.address)).toEqual([
      'sandrine@example.test',
    ]);
    // Even when "moi" wrote last, it stays at the end.
    expect(sendersLine([who('Anne'), who('Paul'), me], SELF)).toBe(
      `Paul, Anne, ${m.mail_sender_me()}`
    );
  });

  it('a lone sender is named in full; the account alone is "moi" with its own face', () => {
    expect(sendersLine([who('Laurent', 'PERIER-CAMBY')], SELF)).toBe('Laurent PERIER-CAMBY');
    expect(sendersLine([me], SELF)).toBe(m.mail_sender_me());
    expect(rowFaces([me], SELF)).toEqual([me]);
    expect(sendersLine([], SELF)).toBe(m.mail_sender_unknown());
    expect(rowFaces([], SELF)).toEqual([]);
  });

  it('past three names the rest are counted, "moi" included when cut off', () => {
    const five = [me, who('Paul'), who('Anne'), who('Léa'), who('Marc')];
    expect(sendersLine(five, SELF)).toBe(`Marc, Léa, Anne ${m.mail_senders_more({ count: 2 })}`);
    expect(rowFaces(five, SELF).map((a) => a.address)).toEqual([
      'marc@example.test',
      'léa@example.test',
    ]);
    // Three others and "moi": "moi" is the one counted.
    expect(sendersLine([me, who('Anne'), who('Léa'), who('Marc')], SELF)).toBe(
      `Marc, Léa, Anne ${m.mail_senders_more({ count: 1 })}`
    );
  });

  it('a first name: the word after the comma of "LAST, First", else the first word', () => {
    const named = (name: string): MailAddress => ({ address: 'x@example.test', name });
    expect(mailFirstName(named('BONNY, Sandrine'))).toBe('Sandrine');
    expect(mailFirstName(named('Anne-Marie Dupont'))).toBe('Anne-Marie');
    expect(mailFirstName(named('Madonna'))).toBe('Madonna');
    expect(
      sendersLine([named('BONNY, Sandrine'), { ...named('MARC, Luc'), address: 'l@e.t' }], SELF)
    ).toBe('Luc, Sandrine');
  });

  it('each person once, whatever the case of the address', () => {
    expect(sendersLine([who('Alix'), { ...who('Alix'), address: 'ALIX@example.test' }], SELF)).toBe(
      'Alix NOM'
    );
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

describe('attachmentViewKind', () => {
  it('opens the types the app has a viewer for, by declared type', () => {
    expect(attachmentViewKind('application/pdf', 'a')).toBe('pdf');
    expect(attachmentViewKind('image/png', 'a')).toBe('image');
    expect(attachmentViewKind('video/mp4; x=y', 'a')).toBe('video');
    expect(attachmentViewKind('audio/mpeg', 'a')).toBe('audio');
  });

  it('falls back to the extension only for a missing or generic type', () => {
    expect(attachmentViewKind('application/octet-stream', 'Rapport.PDF')).toBe('pdf');
    expect(attachmentViewKind('', 'a.mp3')).toBe('audio');
    expect(attachmentViewKind('application/zip', 'a.pdf')).toBeNull();
  });

  it('keeps everything else, SVG included, save-only', () => {
    expect(attachmentViewKind('image/svg+xml', 'a.svg')).toBeNull();
    expect(attachmentViewKind('application/octet-stream', 'a.docx')).toBeNull();
    expect(attachmentViewKind('application/octet-stream', 'noext')).toBeNull();
  });
});

describe('a draft row names its recipients', () => {
  it('"À : name", the first names of several, "+N" past three, and "Sans destinataire" for none', async () => {
    const { recipientsLine, recipientFaces } = await import('./mailFormat');
    const bob = { address: 'bob@etu.emse.fr', name: 'Bob DURAND' };
    const ann = { address: 'ann@etu.emse.fr', name: 'Ann MARTIN' };
    const cat = { address: 'cat@etu.emse.fr', name: null };
    const dan = { address: 'dan@etu.emse.fr', name: null };
    expect(recipientsLine([])).toBe('Sans destinataire');
    expect(recipientsLine([bob])).toBe('À : Bob DURAND');
    expect(recipientsLine([bob, ann])).toBe('À : Bob, Ann');
    expect(recipientsLine([bob, ann, cat, dan])).toBe('À : Bob, Ann, cat +1');
    expect(recipientFaces([bob, ann, cat])).toEqual([bob, ann]);
  });
});

describe('mailDayGroup', () => {
  const now = new Date(2026, 10, 27, 15, 0).getTime();
  const at = (y: number, mo: number, d: number, h = 9) => new Date(y, mo, d, h, 0).getTime();

  it('files a date under today, yesterday, the week, the month, then earlier', () => {
    expect(mailDayGroup(at(2026, 10, 27, 0), now)).toBe('today');
    expect(mailDayGroup(at(2026, 10, 26, 23), now)).toBe('yesterday');
    expect(mailDayGroup(at(2026, 10, 21), now)).toBe('week');
    expect(mailDayGroup(at(2026, 10, 20), now)).toBe('month');
    expect(mailDayGroup(at(2026, 9, 31), now)).toBe('earlier');
    expect(mailDayGroup(at(2025, 10, 27), now)).toBe('earlier');
  });

  it('a date in the future is today, never an unplaceable heading', () => {
    expect(mailDayGroup(at(2026, 10, 29), now)).toBe('today');
  });

  it('the week is the span mailListDate writes as a weekday', () => {
    // days < 7: six days ago is still "week", seven is not.
    expect(mailDayGroup(at(2026, 10, 21), now)).toBe('week');
    expect(mailDayGroup(at(2026, 10, 20), now)).not.toBe('week');
  });
});

describe('newestFirst', () => {
  it('holds for a non-increasing run, not for a rise', () => {
    expect(newestFirst([])).toBe(true);
    expect(newestFirst([5, 5, 3])).toBe(true);
    expect(newestFirst([3, 5])).toBe(false);
  });
});
