// @vitest-environment happy-dom
/** A forwarded message draws its caption above the bubble, like a reply's; an ordinary one, none. */
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import MessageBubble from './MessageBubble.svelte';
import { mkMediaEnvelope, mkTextEnvelope, serializeEnvelope } from '$lib/envelope';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()?.();
  document.body.innerHTML = '';
});

function render(content: string, extra: Record<string, unknown> = {}): string | null {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MessageBubble, {
    target,
    props: {
      messageId: 'm1',
      senderId: 'u-other',
      currentUserId: 'u-me',
      content,
      timestamp: new Date('2026-10-05T10:00:00Z'),
      isOwn: false,
      ...extra,
    } as never,
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return document.querySelector('[data-forwarded-caption]')?.textContent?.trim() ?? null;
}

describe('MessageBubble - forwarded caption', () => {
  it('shows "Message transféré" on a forwarded text under a group header', () => {
    const out = render(serializeEnvelope(mkTextEnvelope('hello', undefined, true)), {
      senderHeaderShown: true,
    });
    expect(out).toBe('Message transféré');
  });

  it('says "Tu as transféré un message" on my own forward', () => {
    const out = render(serializeEnvelope(mkTextEnvelope('hello', undefined, true)), {
      isOwn: true,
      senderId: 'u-me',
    });
    expect(out).toBe('Tu as transféré un message');
  });

  it('shows it on a forwarded attachment too', () => {
    const ref = {
      type: 'file' as const,
      mediaId: 'm',
      key: '00'.repeat(32),
      iv: '00'.repeat(12),
      mimeType: 'application/pdf',
      size: 1,
    };
    expect(render(serializeEnvelope(mkMediaEnvelope(ref, '', undefined, true)))).toContain(
      'transféré'
    );
  });

  it('draws nothing on a forwarded message that was deleted', () => {
    const content = serializeEnvelope(mkTextEnvelope('hello', undefined, true));
    expect(render(content, { senderHeaderShown: true })).toBe('Message transféré');
    document.body.innerHTML = '';
    expect(render(content, { senderHeaderShown: true, isDeleted: true })).toBeNull();
  });

  it('draws nothing on an ordinary message', () => {
    expect(render(serializeEnvelope(mkTextEnvelope('hello')))).toBeNull();
  });

  it('draws nothing on a legacy plain-text row', () => {
    expect(render('hello')).toBeNull();
  });
});
