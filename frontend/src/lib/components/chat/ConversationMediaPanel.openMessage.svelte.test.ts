// @vitest-environment happy-dom
/**
 * AN ITEM OF THE ATTACHMENTS TAB TAKES THE READER TO ITS MESSAGE (owner relay, 2026-12-11), not
 * straight to the file or link. Opening the file or link stays one tap away, as a secondary control.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import ConversationMediaPanel from './ConversationMediaPanel.svelte';
import type { SharedContent } from '$lib/utils/chat/sharedContent';

vi.mock('$lib/paraglide/messages', () => ({
  m: new Proxy({}, { get: (_t, key) => () => String(key) }),
}));
vi.mock('$lib/media', () => ({ MediaService: class {} }));
vi.mock('$lib/utils/openExternal', () => ({ openExternal: vi.fn(async () => {}) }));
vi.mock('$lib/utils/users/displayName', () => ({ getUserDisplayNameSync: () => 'alice' }));
// No IntersectionObserver in happy-dom, and the thumbnail would decrypt: keep it inert.
vi.mock('$lib/actions/nearViewport', () => ({ nearViewport: () => ({}) }));
vi.mock('$lib/utils/mediaBlobCache', () => ({ releaseDecryptedMediaBlobUrl: vi.fn() }));

const media = { mediaId: 'md1', type: 'image' } as never;
const content: SharedContent = {
  media: [{ messageId: 'old-media-msg', senderId: 'a', timestamp: 1, media }],
  links: [{ messageId: 'old-link-msg', senderId: 'a', timestamp: 1, url: 'https://example.org/x' }],
  files: [
    {
      messageId: 'old-file-msg',
      senderId: 'a',
      timestamp: 1,
      media: { mediaId: 'f1', type: 'file', fileName: 'a.pdf', size: 3 } as never,
    },
  ],
} as never;

const mounted: Record<string, unknown>[] = [];
afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

async function setup() {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const onOpenMessage = vi.fn();
  const target = document.createElement('div');
  document.body.appendChild(target);
  mounted.push(
    mount(ConversationMediaPanel, {
      target,
      props: {
        conversationId: 'c1',
        loadSharedContent: async () => content,
        onOpenMessage,
      },
    })
  );
  flushSync();
  await vi.waitFor(() =>
    expect(target.querySelector('button[aria-label="chat_show_message_label"]')).not.toBeNull()
  );
  return { target, onOpenMessage };
}

const tabButton = (target: HTMLElement, key: string) =>
  [...target.querySelectorAll<HTMLElement>('[role="tab"], button')].find((b) =>
    b.textContent?.includes(key)
  );

describe('attachments tab: the tap shows the message', () => {
  it('a media tile asks for the message that carried it', async () => {
    const { target, onOpenMessage } = await setup();
    target.querySelector<HTMLElement>('button[aria-label="chat_show_message_label"]')!.click();
    expect(onOpenMessage).toHaveBeenCalledWith('old-media-msg');
  });

  it('a link row asks for its message and its icon still opens the link', async () => {
    const { target, onOpenMessage } = await setup();
    tabButton(target, 'chat_links_tab')!.click();
    await tick();
    flushSync();
    target.querySelector<HTMLElement>('[data-show-message]')!.click();
    expect(onOpenMessage).toHaveBeenCalledWith('old-link-msg');
    target.querySelector<HTMLElement>('[data-open-link]')!.click();
    const { openExternal } = await import('$lib/utils/openExternal');
    expect(openExternal).toHaveBeenCalledWith('https://example.org/x');
    expect(onOpenMessage).toHaveBeenCalledTimes(1);
  });

  it('a file row asks for its message and keeps its own download control', async () => {
    const { target, onOpenMessage } = await setup();
    tabButton(target, 'chat_files_tab')!.click();
    await tick();
    flushSync();
    target.querySelector<HTMLElement>('[data-show-message]')!.click();
    expect(onOpenMessage).toHaveBeenCalledWith('old-file-msg');
    expect(target.querySelector('[data-download-file]')).not.toBeNull();
  });
});
