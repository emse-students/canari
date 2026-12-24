import { describe, expect, it } from 'vitest';
import { unsubscribeTarget } from './mailUnsubscribe';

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
    expect(unsubscribeTarget('<https://x.example/u?id=1>')).toEqual({
      kind: 'link',
      url: 'https://x.example/u?id=1',
    });
  });

  it('drops http, javascript and other schemes', () => {
    expect(unsubscribeTarget('<http://x.example/u>')).toBeNull();
    expect(unsubscribeTarget('<javascript:alert(1)>, <ftp://x.example>')).toBeNull();
  });
});
