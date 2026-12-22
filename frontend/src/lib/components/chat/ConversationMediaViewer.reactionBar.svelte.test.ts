// @vitest-environment happy-dom
/**
 * The viewer's reaction bar was drawn over the picture for as long as the viewer was open and never
 * went away (owner, 2026-12-22). It now closes on any touch outside it, on a reaction, and when the
 * page goes hidden; the smiley button brings it back.
 */
import { describe, it, expect, afterAll, afterEach, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';
import type { SharedMediaItem } from '$lib/utils/chat/sharedContent';
import type { MediaRef } from '$lib/media';

vi.mock('$lib/media', () => ({
  MediaService: class {
    downloadAndDecrypt(ref: MediaRef) {
      return Promise.resolve(`blob:${ref.mediaId}`);
    }
  },
}));

import ConversationMediaViewer from './ConversationMediaViewer.svelte';
import { viewerItemKey } from '$lib/utils/chat/viewerSequence';

afterAll(adoptTransitionAnimations());

const handles: (() => void)[] = [];
afterEach(() => {
  while (handles.length) handles.pop()!();
  document.body.innerHTML = '';
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
});

const items: SharedMediaItem[] = ['a', 'b'].map((id) => ({
  messageId: id,
  senderId: 'u',
  timestamp: 1,
  media: { mediaId: `m-${id}`, type: 'image' } as MediaRef,
}));

async function open(reacted: string[]) {
  const instance = mount(ConversationMediaViewer, {
    target: document.body,
    props: {
      items,
      startKey: viewerItemKey(items[0]),
      onClose: () => {},
      onReact: (emoji: string) => reacted.push(emoji),
    },
  });
  handles.push(() => unmount(instance));
  flushSync();
  await tick();
  await tick();
}

const bar = () => document.querySelector('[data-viewer-reactions]');
const reopen = () => document.querySelector('[data-viewer-reactions-open]');
const touch = (el: Element) => {
  el.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
  flushSync();
};

describe('the viewer reaction bar closes', () => {
  it('is open when the viewer opens', async () => {
    await open([]);
    expect(bar()).not.toBeNull();
    expect(reopen()).toBeNull();
  });

  it('on a touch on the media', async () => {
    await open([]);
    touch(document.querySelector('img')!);
    expect(bar()).toBeNull();
    expect(reopen()).not.toBeNull();
  });

  it('on a touch anywhere else in the viewer', async () => {
    await open([]);
    touch(document.body);
    expect(bar()).toBeNull();
  });

  it('when the page goes hidden', async () => {
    await open([]);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    flushSync();
    expect(bar()).toBeNull();
  });

  it('and stays open on a touch inside it, then closes after the reaction', async () => {
    const reacted: string[] = [];
    await open(reacted);
    const first = bar()!.querySelector('button')!;
    touch(first);
    expect(bar()).not.toBeNull();
    first.click();
    flushSync();
    expect(reacted).toEqual(['❤️']);
    expect(bar()).toBeNull();
  });

  it('and the smiley button opens it again', async () => {
    await open([]);
    touch(document.querySelector('img')!);
    (reopen() as HTMLButtonElement).click();
    flushSync();
    expect(bar()).not.toBeNull();
  });
});
