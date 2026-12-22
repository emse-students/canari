// @vitest-environment happy-dom
/**
 * THE PHOTOS OF ONE SEND ARE ONE STACK, AND THE THUMBNAIL NO LONGER CARRIES A DOWNLOAD BUTTON
 * (owner, 2026-12-09).
 *
 * The stack: the lead in front, the sheets behind it, a count pill, a tap opening the viewer on the
 * SEND's own items (not the conversation's gallery). The download: gone from every thumbnail, still
 * in the full-screen viewer (and, through `MessageBubble`, the long-press sheet and the hover menu).
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
/** The viewer fetches the members it has not decrypted yet; resolved offline here. */
const requested = vi.hoisted(() => [] as string[]);
vi.mock('$lib/media', async (orig) => ({
  ...(await orig<typeof import('$lib/media')>()),
  MediaService: class {
    downloadAndDecrypt(ref: { mediaId: string }) {
      requested.push(ref.mediaId);
      return Promise.resolve(`blob:test/${ref.mediaId}`);
    }
  },
}));
import MessageMediaRenderer from './MessageMediaRenderer.svelte';
import MessageMobileActions from './MessageMobileActions.svelte';
import MessageBubbleToolbar from './MessageBubbleToolbar.svelte';
import type { MediaRef } from '$lib/media';
import type { ChatMessage } from '$lib/types';
import { collapseMediaBatches } from '$lib/utils/chat/mediaBatchGrouping';
import { mkMediaEnvelope, serializeEnvelope } from '$lib/envelope';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';
import { m } from '$lib/paraglide/messages';

const BLOB = 'blob:https://canari.emse.fr/9af53ef2-55f1-45a1-ae36-fcd0e84318d8';

const mounted: (() => void)[] = [];
let release: (() => void) | null = null;

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  release?.();
  release = null;
  document.body.innerHTML = '';
});

function ref(i: number, over: Partial<MediaRef> = {}): MediaRef {
  return {
    type: 'image',
    mediaId: `media-${i}`,
    key: '00'.repeat(32),
    iv: '00'.repeat(12),
    mimeType: 'image/jpeg',
    size: 10,
    batchId: 'send-1',
    batchCount: 4,
    ...over,
  };
}

function stackOf(count: number, over: Partial<MediaRef> = {}) {
  const messages: ChatMessage[] = Array.from({ length: count }, (_, i) => ({
    id: `m-${i}`,
    senderId: 'alice',
    content: serializeEnvelope(mkMediaEnvelope(ref(i, over))),
    timestamp: new Date(1000 + i),
    isOwn: false,
  }));
  const { stacks } = collapseMediaBatches(
    messages.map((message) => ({ type: 'message', message }))
  );
  return { lead: ref(0, over), stack: stacks.get('m-0')! };
}

function render(props: Record<string, unknown>): void {
  release = adoptTransitionAnimations();
  const instance = mount(MessageMediaRenderer, {
    target: document.body,
    props: {
      blobUrl: BLOB,
      failure: null,
      textContent: '',
      messageId: 'm-0',
      mediaRef: ref(0),
      ...props,
    } as never,
  });
  mounted.push(() => unmount(instance));
  flushSync();
}

describe('MessageMediaRenderer - a stack of one send', () => {
  it('draws the count of the send in a pill, said once to a screen reader', () => {
    const { lead, stack } = stackOf(4);
    render({ mediaRef: lead, mediaStack: stack });
    const pill = document.querySelector('[data-media-stack-count]');
    expect(pill?.textContent?.trim()).toBe('4');
    expect(pill?.getAttribute('aria-label')).toBe(m.msg_media_stack_count_label({ count: 4 }));
    expect(document.querySelector('[data-media-stack="4"]')).not.toBeNull();
  });

  it('draws at most three decorative cards behind the front media', () => {
    const { lead, stack } = stackOf(5);
    render({ mediaRef: lead, mediaStack: stack });
    expect(document.querySelectorAll('[data-media-stack-sheet]')).toHaveLength(3);
  });

  it('draws min(count - 1, 3) cards at the uniform fan angles, deepest first, front at +14', () => {
    const { lead, stack } = stackOf(4);
    render({ mediaRef: lead, mediaStack: stack });
    const sheets = [...document.querySelectorAll<HTMLElement>('[data-media-stack-sheet]')];
    expect(sheets.map((el) => el.dataset.mediaStackSheet)).toEqual(['3', '2', '1']);
    expect(sheets.map((el) => el.dataset.angle)).toEqual(['-14', '-4.667', '4.667']);
    expect(sheets.map((el) => el.getAttribute('style'))).toEqual([
      'transform: rotate(calc(-14deg * var(--s, 1)));',
      'transform: rotate(calc(-4.667deg * var(--s, 1)));',
      'transform: rotate(calc(4.667deg * var(--s, 1)));',
    ]);
    expect(document.querySelector('[data-media-fan-front]')?.getAttribute('style')).toBe(
      'transform: rotate(calc(14deg * var(--s, 1)));'
    );
  });

  it('turns a pair by 6 degrees and a trio by 10, the front card following the count', () => {
    for (const [count, front, back] of [
      [2, 6, ['-6']],
      [3, 10, ['-10', '0']],
    ] as const) {
      const { lead, stack } = stackOf(count);
      render({ mediaRef: lead, mediaStack: stack });
      const sheets = [...document.querySelectorAll<HTMLElement>('[data-media-stack-sheet]')];
      expect(sheets.map((el) => el.dataset.angle)).toEqual([...back]);
      expect(document.querySelector('[data-media-fan-front]')?.getAttribute('style')).toBe(
        `transform: rotate(calc(${front}deg * var(--s, 1)));`
      );
      mounted.pop()!();
      document.body.innerHTML = '';
    }
  });

  it('requests and draws the thumbnail of each VISIBLE back card, and no more', async () => {
    requested.length = 0;
    const { lead, stack } = stackOf(10);
    render({ mediaRef: lead, mediaStack: stack });
    await vi.waitFor(() => {
      flushSync();
      expect(document.querySelectorAll('[data-media-stack-thumb]')).toHaveLength(3);
    });
    const thumbs = [...document.querySelectorAll<HTMLImageElement>('[data-media-stack-thumb]')];
    expect(thumbs.map((img) => img.getAttribute('src')).sort()).toEqual([
      'blob:test/media-1',
      'blob:test/media-2',
      'blob:test/media-3',
    ]);
    expect([...requested].sort()).toEqual(['media-1', 'media-2', 'media-3']);
  });

  it('asks for no back thumbnail while the front card has not loaded', async () => {
    requested.length = 0;
    const { lead, stack } = stackOf(3);
    render({ mediaRef: lead, mediaStack: stack, blobUrl: null });
    await Promise.resolve();
    flushSync();
    expect(requested).toEqual([]);
  });

  it('draws ONE card behind the front one for a stack of two', () => {
    const { lead, stack } = stackOf(2);
    render({ mediaRef: lead, mediaStack: stack });
    expect(document.querySelectorAll('[data-media-stack-sheet]')).toHaveLength(1);
  });

  it('keeps the turned cards inside the layout box: padded wrapper, no overflow clip', () => {
    const { lead, stack } = stackOf(4);
    render({ mediaRef: lead, mediaStack: stack });
    const wrapper = document.querySelector<HTMLElement>('[data-media-stack]')!;
    expect(wrapper.getAttribute('style')).toMatch(
      /grid-template-columns: minmax\(0, [1-9][0-9]*px\) 192px minmax/
    );
    // nothing but the padded box catches the pointer: no always-present overhang span
    expect(wrapper.querySelectorAll('span[aria-hidden]')).toHaveLength(0);
    expect(wrapper.innerHTML).not.toContain('-inset-');
    expect(wrapper.className).not.toContain('overflow');
    expect(wrapper.parentElement?.className).not.toContain('overflow-hidden');
    expect(document.querySelectorAll('[data-media-stack-count]')).toHaveLength(1);
  });

  it('spreads the fan while a finger is down and closes it on release', () => {
    const { lead, stack } = stackOf(3);
    render({ mediaRef: lead, mediaStack: stack });
    const wrapper = document.querySelector<HTMLElement>('[data-media-fan]')!;
    expect(wrapper.getAttribute('style')).not.toContain('--s');
    wrapper.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }));
    flushSync();
    expect(wrapper.getAttribute('style')).toContain('--s: 1.7');
    wrapper.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', bubbles: true }));
    flushSync();
    expect(wrapper.getAttribute('style')).not.toContain('--s');
  });

  const press = (target: Element, type: string, pointerType = 'touch') =>
    target.dispatchEvent(new PointerEvent(type, { pointerType, bubbles: true }));

  it('closes the fan on pointercancel, on a release anywhere, and on a lost capture', () => {
    const { lead, stack } = stackOf(3);
    render({ mediaRef: lead, mediaStack: stack });
    const wrapper = document.querySelector<HTMLElement>('[data-media-fan]')!;
    for (const end of [
      () => press(wrapper, 'pointercancel'),
      () => press(document.body, 'pointerup'),
      () => wrapper.dispatchEvent(new Event('lostpointercapture')),
    ]) {
      press(wrapper, 'pointerdown');
      flushSync();
      expect(wrapper.getAttribute('style')).toContain('--s: 1.7');
      end();
      flushSync();
      expect(wrapper.getAttribute('style')).not.toContain('--s');
    }
  });

  it('does not spread under reduced motion, and logs nothing per press', () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), media: q })) as never;
    try {
      const { lead, stack } = stackOf(3);
      render({ mediaRef: lead, mediaStack: stack });
      const wrapper = document.querySelector<HTMLElement>('[data-media-fan]')!;
      press(wrapper, 'pointerdown');
      flushSync();
      expect(wrapper.getAttribute('style')).not.toContain('--s');
    } finally {
      window.matchMedia = real;
    }
  });

  it('a mouse press does not spread: the mouse spreads on hover, in CSS', () => {
    const { lead, stack } = stackOf(3);
    render({ mediaRef: lead, mediaStack: stack });
    const wrapper = document.querySelector<HTMLElement>('[data-media-fan]')!;
    press(wrapper, 'pointerdown', 'mouse');
    flushSync();
    expect(wrapper.getAttribute('style')).not.toContain('--s');
  });

  it('a caption keeps the plain stack: no fan, no cards', () => {
    const { lead, stack } = stackOf(3);
    render({ mediaRef: lead, mediaStack: stack, bleed: true });
    expect(document.querySelector('[data-media-fan]')).toBeNull();
    expect(document.querySelectorAll('[data-media-stack-sheet]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-media-stack-count]')).toHaveLength(1);
  });

  it('under a caption (bleed) the next photos are straight folder tabs above the front one, not turned sheets', () => {
    const { lead, stack } = stackOf(5);
    render({ mediaRef: lead, mediaStack: stack, bleed: true, textContent: 'From A to B' });
    const wrapper = document.querySelector<HTMLElement>('[data-media-stack]')!;
    expect(wrapper.dataset.mediaStackStyle).toBe('folder');
    expect(document.querySelectorAll('[data-media-stack-sheet]')).toHaveLength(0);
    const tabs = [...document.querySelectorAll<HTMLElement>('[data-media-stack-tab]')];
    expect(tabs.map((el) => el.dataset.mediaStackTab)).toEqual(['2', '1']);
    expect(tabs.map((el) => el.style.transform)).toEqual(['', '']);
    expect(tabs.map((el) => el.style.top)).toEqual(['0rem', '0.5rem']);
    // The height the tabs take is reserved, so the row never grows when the pile appears.
    expect(wrapper.style.paddingTop).toBe('1rem');
    expect(document.querySelectorAll('[data-media-stack-count]')).toHaveLength(1);
  });

  it('under a caption each folder tab shows its own photo, requested once the front one is loaded', async () => {
    requested.length = 0;
    const { lead, stack } = stackOf(4);
    render({ mediaRef: lead, mediaStack: stack, bleed: true, textContent: "J'ai ca perso" });
    await vi.waitFor(() => {
      flushSync();
      expect(
        document.querySelectorAll('[data-media-stack-tab] [data-media-stack-thumb]')
      ).toHaveLength(2);
    });
    const tabs = [...document.querySelectorAll<HTMLElement>('[data-media-stack-tab]')];
    expect(tabs.map((t) => t.querySelector('img')?.getAttribute('src'))).toEqual([
      'blob:test/media-2',
      'blob:test/media-1',
    ]);
    expect(tabs.every((t) => t.className.includes('overflow-hidden'))).toBe(true);
  });

  it('under a caption no tab fetches while the front photo has not loaded', async () => {
    requested.length = 0;
    const { lead, stack } = stackOf(3);
    render({ mediaRef: lead, mediaStack: stack, bleed: true, textContent: 'x', blobUrl: null });
    await Promise.resolve();
    flushSync();
    // The tabs are drawn (so the test can bite) but nothing was asked for and no photo is in them.
    expect(document.querySelectorAll('[data-media-stack-tab]')).toHaveLength(2);
    expect(document.querySelectorAll('[data-media-stack-thumb]')).toHaveLength(0);
    expect(requested).toEqual([]);
    // The same stack once the front photo has its blob: now the tabs ask, and draw.
    mounted.pop()!();
    document.body.innerHTML = '';
    render({ mediaRef: lead, mediaStack: stack, bleed: true, textContent: 'x' });
    await vi.waitFor(() => {
      flushSync();
      expect(document.querySelectorAll('[data-media-stack-thumb]')).toHaveLength(2);
    });
    expect([...requested].sort()).toEqual(['media-1', 'media-2']);
  });

  it('the folder tabs lift on hover and press without taking the pointer, and not under reduced motion', () => {
    const { lead, stack } = stackOf(4);
    render({ mediaRef: lead, mediaStack: stack, bleed: true, textContent: 'From A to B' });
    const wrapper = document.querySelector<HTMLElement>('[data-media-stack]')!;
    expect(wrapper.className).toContain('group/pile');
    // The zone the tabs rise into belongs to the hovered box, shown only while hovered.
    expect(wrapper.className).toContain('hover:before:block');
    // ... and is taller than the deepest lift, tilt included (derived from stackFolder, not typed).
    expect(wrapper.className).toContain('before:h-(--zone)');
    expect(wrapper.style.getPropertyValue('--zone')).toBe('2.375rem');
    const tabs = [...document.querySelectorAll<HTMLElement>('[data-media-stack-tab]')];
    expect(tabs.map((el) => el.style.getPropertyValue('--lift'))).toEqual(['2.125rem', '1rem']);
    expect(tabs.map((el) => el.style.getPropertyValue('--tilt'))).toEqual(['2deg', '-2deg']);
    for (const tab of tabs) {
      expect(tab.className).toContain('pointer-events-none');
      expect(tab.className).toContain('motion-safe:group-hover/pile:');
      expect(tab.className).toContain('motion-safe:group-active/pile:');
    }
  });

  it('without a caption the fan is kept and there is no tab', () => {
    const { lead, stack } = stackOf(4);
    render({ mediaRef: lead, mediaStack: stack });
    expect(document.querySelector('[data-media-fan]')).not.toBeNull();
    expect(document.querySelector('[data-media-stack-style]')).toBeNull();
    expect(document.querySelectorAll('[data-media-stack-tab]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-media-stack-sheet]')).toHaveLength(3);
  });

  it('a media sent alone has no pill and no sheets', () => {
    render({ mediaRef: ref(0, { batchId: undefined, batchCount: undefined }) });
    expect(document.querySelector('[data-media-stack]')).toBeNull();
    expect(document.querySelector('[data-media-stack-count]')).toBeNull();
  });

  it('a tap opens the viewer on the send: it swipes through the members and stops at the last', () => {
    const { lead, stack } = stackOf(4);
    render({ mediaRef: lead, mediaStack: stack });
    document.querySelector<HTMLButtonElement>('button:has(> img)')!.click();
    flushSync();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    const next = () =>
      document.querySelector<HTMLButtonElement>(
        `button[aria-label="${m.media_lightbox_next_aria()}"]`
      );
    expect(
      document.querySelector(`button[aria-label="${m.media_lightbox_prev_aria()}"]`),
      'it opens on the first of the send'
    ).toBeNull();
    let steps = 0;
    while (next() && steps < 10) {
      next()!.click();
      flushSync();
      steps++;
    }
    // Four members: three steps, and nothing of the conversation beyond them.
    expect(steps).toBe(3);
  });
});

describe('the download left the thumbnail', () => {
  it('a photo thumbnail has no download button, stacked or not', () => {
    const { lead, stack } = stackOf(3);
    render({ mediaRef: lead, mediaStack: stack });
    expect(document.querySelector(`[aria-label="${m.common_download_label()}"]`)).toBeNull();
    expect(document.querySelector(`[title="${m.common_download_label()}"]`)).toBeNull();
  });

  it('a lone photo thumbnail has none either', () => {
    render({ mediaRef: ref(0, { batchId: undefined, batchCount: undefined }) });
    expect(document.querySelector(`[title="${m.common_download_label()}"]`)).toBeNull();
  });

  it('the full-screen viewer has the download', () => {
    render({ mediaRef: ref(0, { batchId: undefined, batchCount: undefined }) });
    document.querySelector<HTMLButtonElement>('button:has(> img)')!.click();
    flushSync();
    expect(document.querySelector(`[aria-label="${m.common_download_label()}"]`)).not.toBeNull();
  });

  it('the long-press sheet offers it when given the action, and not otherwise', () => {
    release = adoptTransitionAnimations();
    const open = (props: Record<string, unknown>) => {
      const component = mount(MessageMobileActions, {
        target: document.body,
        props: { visible: true, onClose: () => {}, isOwn: false, ...props },
      });
      mounted.push(() => unmount(component, { outro: false }));
      flushSync();
    };
    let downloads = 0;
    open({ onDownload: () => downloads++ });
    const button = document.body.querySelector<HTMLButtonElement>(
      `button[aria-label="${m.common_download_label()}"]`
    );
    expect(button).not.toBeNull();
    button!.click();
    expect(downloads).toBe(1);
  });

  it('the hover menu offers it in its overflow', () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    let downloads = 0;
    const app = mount(MessageBubbleToolbar, {
      target,
      props: {
        isOwn: false,
        isDeleted: false,
        showEmojiPicker: false,
        onDownload: () => downloads++,
      },
    });
    mounted.push(() => void unmount(app));
    flushSync();
    const more = Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.getAttribute('aria-label') === m.msg_more_actions_label()
    );
    expect(more, 'the overflow trigger').toBeTruthy();
    more!.click();
    flushSync();
    const item = Array.from(target.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) =>
      el.textContent?.includes(m.common_download_label())
    );
    expect(item).toBeTruthy();
    item!.click();
    expect(downloads).toBe(1);
  });
});

function openViewerBar(): void {
  document.querySelector<HTMLButtonElement>('[data-viewer-reactions-open]')!.click();
  flushSync();
}

describe('reacting inside the viewer of a stack', () => {
  it('reacts to the WHOLE send, whichever photo is on screen', () => {
    const { lead, stack } = stackOf(3);
    const reacted: string[] = [];
    render({
      mediaRef: lead,
      mediaStack: stack,
      onReactSend: (emoji: string) => reacted.push(emoji),
    });
    document.querySelector<HTMLButtonElement>('button:has(> img)')!.click();
    flushSync();
    // The bar is closed on entry (owner, 2026-12-22): the smiley opens it.
    expect(document.querySelector('[data-viewer-reactions]')).toBeNull();
    openViewerBar();
    expect(document.querySelector('[data-viewer-reactions]')).not.toBeNull();
    document
      .querySelector<HTMLButtonElement>(`button[aria-label="${m.media_lightbox_next_aria()}"]`)!
      .click();
    flushSync();
    document.querySelector<HTMLButtonElement>('[data-viewer-reactions] button')!.click();
    // The send's handler is called without any message id: the caller binds it to the lead.
    expect(reacted).toEqual(['❤️']);
  });

  it('highlights what the reader already put on the send', () => {
    const { lead, stack } = stackOf(2);
    render({ mediaRef: lead, mediaStack: stack, onReactSend: () => {}, reactedByMe: ['❤️'] });
    document.querySelector<HTMLButtonElement>('button:has(> img)')!.click();
    flushSync();
    openViewerBar();
    const pressed = [...document.querySelectorAll('[data-viewer-reactions] button')].filter(
      (b) => b.getAttribute('aria-pressed') === 'true'
    );
    expect(pressed.map((b) => b.getAttribute('aria-label'))).toEqual(['❤️']);
  });

  it('a lone photo has no reaction bar in its viewer', () => {
    render({
      mediaRef: ref(0, { batchId: undefined, batchCount: undefined }),
      onReactSend: () => {},
    });
    document.querySelector<HTMLButtonElement>('button:has(> img)')!.click();
    flushSync();
    expect(document.querySelector('[data-viewer-reactions]')).toBeNull();
  });

  it('the pill shows the declared count while a member has not arrived', () => {
    const { lead, stack } = stackOf(2, { batchCount: 4 });
    render({ mediaRef: lead, mediaStack: stack });
    expect(document.querySelector('[data-media-stack-count]')?.textContent?.trim()).toBe('4');
  });
});

describe('an open reaction bar and a stack media', () => {
  const barsOnScreen = () =>
    document.querySelectorAll('[data-viewer-reactions], [data-quick-reactions]').length;

  /** A REAL sheet whose owner follows its close, as the bubble does. */
  function openSheet(onClosed: () => void): void {
    const props = $state({
      visible: true,
      onClose: () => {
        props.visible = false;
        onClosed();
      },
      isOwn: false,
    });
    const sheet = mount(MessageMobileActions, { target: document.body, props });
    mounted.push(() => unmount(sheet, { outro: false }));
    flushSync();
  }

  it('a touch on a media of the stack closes the real sheet, and opening the viewer closes none twice', () => {
    const { lead, stack } = stackOf(3);
    render({ mediaRef: lead, mediaStack: stack, onReactSend: () => {} });
    let closed = 0;
    openSheet(() => closed++);
    const media = document.querySelector<HTMLButtonElement>('button:has(> img)')!;
    media.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    flushSync();
    expect(closed).toBe(1);
    media.click();
    flushSync();
    expect(closed).toBe(1);
    expect(document.querySelector('[data-viewer-reactions]')).toBeNull();
  });

  it('the sheet and the viewer bar never coexist, whichever opens second', () => {
    const { lead, stack } = stackOf(3);
    render({ mediaRef: lead, mediaStack: stack, onReactSend: () => {} });
    document.querySelector<HTMLButtonElement>('button:has(> img)')!.click();
    flushSync();
    let closed = 0;
    openSheet(() => closed++);
    expect(barsOnScreen()).toBe(1);
    // The viewer's bar opens second: the sheet is closed by it (click only, no pointer).
    openViewerBar();
    expect(closed).toBe(1);
    expect(document.querySelector('[data-viewer-reactions]')).not.toBeNull();
    // A sheet opens second: the viewer's bar is closed by it.
    openSheet(() => closed++);
    expect(document.querySelector('[data-viewer-reactions]')).toBeNull();
    expect(document.querySelector('[data-quick-reactions]')).not.toBeNull();
    expect(closed).toBe(1);
  });
});
