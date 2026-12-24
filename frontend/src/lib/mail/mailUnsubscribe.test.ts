import { describe, expect, it } from 'vitest';
import { unsubscribeOffer, unsubscribeTarget } from './mailUnsubscribe';

const link = (url: string) => ({ kind: 'link', url });

describe('unsubscribeTarget', () => {
  it('offers nothing without a header', () => {
    expect(unsubscribeTarget(null)).toBeNull();
    expect(unsubscribeTarget('  ')).toBeNull();
  });

  it('prefers the mailto entry and defaults its subject', () => {
    const t = unsubscribeTarget('<https://x.example/u?id=1>, <mailto:leave@x.example>');
    expect(t).toEqual({
      kind: 'mailto',
      message: expect.objectContaining({
        to: [expect.objectContaining({ address: 'leave@x.example' })],
        subject: 'unsubscribe',
      }),
    });
  });

  it('keeps the subject a mailto names', () => {
    const t = unsubscribeTarget('<mailto:leave@x.example?subject=stop%20me>');
    expect(t?.kind === 'mailto' && t.message.subject).toBe('stop me');
  });

  it('falls back to an https link', () => {
    expect(unsubscribeTarget('<https://x.example/u?id=1>')).toEqual(
      link('https://x.example/u?id=1')
    );
  });

  it('drops http, javascript, data and other schemes', () => {
    expect(unsubscribeTarget('<http://x.example/u>')).toBeNull();
    expect(unsubscribeTarget('<javascript:alert(1)>, <ftp://x.example>')).toBeNull();
    expect(unsubscribeTarget('<data:text/html,hi>')).toBeNull();
  });

  describe('hostile headers', () => {
    it('reads an upper-case scheme and normalises it', () => {
      expect(unsubscribeTarget('<HTTPS://X.example/u>')).toEqual(link('https://x.example/u'));
    });

    it('trims leading spaces and tabs', () => {
      expect(unsubscribeTarget(' \t <https://x.example/u> ')).toEqual(link('https://x.example/u'));
    });

    it('unfolds a folded header', () => {
      expect(unsubscribeTarget('<mailto:a@x.example>,\r\n <https://x.example/u>')).toEqual(
        expect.objectContaining({ kind: 'mailto' })
      );
      expect(unsubscribeTarget('<https://x.example/u>,\n\t<mailto:a@x.example>')).toEqual(
        expect.objectContaining({ kind: 'mailto' })
      );
    });

    it('drops an unterminated entry and doubled brackets', () => {
      expect(unsubscribeTarget('<mailto:a@b')).toBeNull();
      expect(unsubscribeTarget('<<https://x.example>>')).toBeNull();
    });

    it('rejects a very long header', () => {
      expect(unsubscribeTarget(`<https://x.example/${'a'.repeat(3000)}>`)).toBeNull();
    });

    it('rejects an https URL without a host, with backslashes, spaces or control characters', () => {
      expect(unsubscribeTarget('<https://>')).toBeNull();
      expect(unsubscribeTarget('<HTTPS://>')).toBeNull();
      expect(unsubscribeTarget('<https:\\\\x.example>')).toBeNull();
      expect(unsubscribeTarget('<https://x.example/a b>')).toBeNull();
      expect(unsubscribeTarget('<https://x.example/a\u0001b>')).toBeNull();
      expect(unsubscribeTarget('<https://x.example/a\tb>')).toBeNull();
    });
  });

  describe('a mailto reaches one person only', () => {
    it('drops cc and bcc', () => {
      const t = unsubscribeTarget(
        '<mailto:a@x.example?cc=c@x.example&bcc=d@x.example&subject=bye&body=stop>'
      );
      expect(t).toEqual({
        kind: 'mailto',
        message: expect.objectContaining({
          to: [expect.objectContaining({ address: 'a@x.example' })],
          cc: [],
          bcc: [],
          subject: 'bye',
        }),
      });
    });

    it('refuses a second recipient, by the path or by a to parameter', () => {
      expect(unsubscribeTarget('<mailto:a@x.example,b@x.example>')).toBeNull();
      expect(unsubscribeTarget('<mailto:a@x.example?to=b@x.example>')).toBeNull();
    });

    it('refuses a mailto with only a bcc, and falls to the https entry', () => {
      expect(unsubscribeTarget('<mailto:?bcc=d@x.example>')).toBeNull();
      expect(unsubscribeTarget('<mailto:?bcc=d@x.example>, <https://x.example/u>')).toEqual(
        link('https://x.example/u')
      );
    });
  });
});

describe('unsubscribeOffer', () => {
  it('offers the link in the inbox and hides it in the Junk folder', () => {
    const header = '<https://x.example/u>';
    expect(unsubscribeOffer({ folderId: '2', listUnsubscribe: header })).toEqual(
      link('https://x.example/u')
    );
    expect(unsubscribeOffer({ folderId: '4', listUnsubscribe: header })).toBeNull();
  });
});
