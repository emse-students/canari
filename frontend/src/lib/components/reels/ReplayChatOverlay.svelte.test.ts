// @vitest-environment happy-dom
/** THE KEPT CHAT OVER A REPLAY: read-only, and only the author's own lines carry the delete. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import ReplayChatOverlay from './ReplayChatOverlay.svelte';

vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: (id: string) => (id.startsWith('b') ? 'Bob' : ''),
}));

const ME = 'a'.repeat(64);
const BOB = 'b'.repeat(64);
let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

function render(viewerId: string | null, onDelete = vi.fn()) {
  const target = document.createElement('div');
  document.body.append(target);
  app = mount(ReplayChatOverlay, {
    target,
    props: {
      viewerId,
      onDelete,
      lines: [
        { id: 'l1', authorId: BOB, text: 'salut', atMs: 1 },
        { id: 'l2', authorId: ME, text: '<b>moi</b>', atMs: 2 },
      ],
    },
  });
  flushSync();
  return { target, onDelete };
}

describe('ReplayChatOverlay', () => {
  it("draws each line as text, and a delete on the viewer's own line alone", () => {
    const { target, onDelete } = render(ME);
    expect(target.querySelectorAll('[data-replay-chat-line]')).toHaveLength(2);
    expect(target.querySelector('[data-replay-chat-line="l2"]')?.textContent).toContain(
      '<b>moi</b>'
    );
    expect(
      target.querySelector('[data-replay-chat-line="l1"] [data-replay-chat-delete]')
    ).toBeNull();
    const del = target.querySelector<HTMLElement>(
      '[data-replay-chat-line="l2"] [data-replay-chat-delete]'
    )!;
    del.click();
    expect(onDelete).toHaveBeenCalledExactlyOnceWith('l2');
  });
  it('offers no delete to a signed-out reader, and draws nothing for no line', () => {
    const { target } = render(null);
    expect(target.querySelector('[data-replay-chat-delete]')).toBeNull();
    unmount(app!);
    app = mount(ReplayChatOverlay, {
      target,
      props: { lines: [], viewerId: ME, onDelete: vi.fn() },
    });
    flushSync();
    expect(target.querySelector('[data-replay-chat]')).toBeNull();
  });
});
