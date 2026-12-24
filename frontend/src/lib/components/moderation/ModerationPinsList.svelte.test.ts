// @vitest-environment happy-dom
/**
 * THE PINNED POSTS OF A SPACE (moderation, "Epingles"): choosing a space reads its pins, each row
 * says shown or pending with the post's text, an empty space says so, and "Desepingler" unpins THAT
 * post in THAT space and reads the list again (a pending pin is promoted by the server).
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';

const api = vi.hoisted(() => ({
  listPinnableSpaces: vi.fn(),
  listSpacePins: vi.fn(),
  getPostsByIds: vi.fn(),
  unpinPost: vi.fn(),
  showToast: vi.fn(),
}));
vi.mock('$lib/posts/api', async (orig) => ({
  ...(await orig<typeof import('$lib/posts/api')>()),
  listPinnableSpaces: api.listPinnableSpaces,
  listSpacePins: api.listSpacePins,
  getPostsByIds: api.getPostsByIds,
  unpinPost: api.unpinPost,
}));
vi.mock('$lib/stores/toast.svelte', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/toast.svelte')>()),
  showToast: api.showToast,
}));

import ModerationPinsList from './ModerationPinsList.svelte';

afterAll(adoptTransitionAnimations());

let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

const settle = async () => {
  for (let i = 0; i < 6; i++) await tick();
  flushSync();
};

async function render() {
  const target = document.body.appendChild(document.createElement('div'));
  app = mount(ModerationPinsList, { target });
  await settle();
  return target;
}

/** Opens the space picker and chooses the n-th option. */
async function chooseSpace(target: HTMLElement, n: number) {
  target.querySelector<HTMLButtonElement>('button')!.click();
  await settle();
  document.querySelectorAll<HTMLButtonElement>('[role="option"]')[n]!.click();
  await settle();
  // The picker's outro runs to its end HERE, not at teardown: an unmount in flight cancels it.
  await vi.waitFor(() => expect(document.querySelector('[role="listbox"]')).toBeNull());
}

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  api.listPinnableSpaces.mockResolvedValue([
    { id: 's1', formation: 'ISMIN', campus: 'GARDANNE' },
    { id: 's2', formation: 'ICM', campus: 'SAINT_ETIENNE' },
  ]);
  api.getPostsByIds.mockResolvedValue({
    p1: { post: { id: 'p1', markdown: '# Welcome **all**' } },
  });
});

describe('ModerationPinsList', () => {
  it('asks for a space first and reads no pins before one is chosen', async () => {
    const target = await render();
    expect(target.querySelector('[data-moderation-pins-pick]')).not.toBeNull();
    expect(api.listSpacePins).not.toHaveBeenCalled();
  });

  it('says so, and offers no picker choice, for a holder who governs no space', async () => {
    api.listPinnableSpaces.mockResolvedValue([]);
    const target = await render();
    expect(target.querySelector('[data-moderation-pins-no-space]')).not.toBeNull();
    expect(api.listSpacePins).not.toHaveBeenCalled();
  });

  it('offers a retry, not the pick-a-space text, when the space list fails, and recovers on retry', async () => {
    api.listPinnableSpaces.mockRejectedValueOnce(new Error('503'));
    const target = await render();
    expect(target.querySelector('[data-moderation-pins-error]')).not.toBeNull();
    expect(target.querySelector('[data-moderation-pins-pick]')).toBeNull();
    target.querySelector<HTMLButtonElement>('[data-moderation-pins-retry]')!.click();
    await settle();
    expect(api.listPinnableSpaces).toHaveBeenCalledTimes(2);
    expect(target.querySelector('[data-moderation-pins-error]')).toBeNull();
    expect(target.querySelector('[data-moderation-pins-pick]')).not.toBeNull();
  });

  it('unpins in the space the click was made in, even if the picker moved meanwhile', async () => {
    api.listSpacePins.mockResolvedValue([
      { postId: 'p1', pinnedAt: '2026-12-01T10:00:00.000Z', state: 'shown' },
    ]);
    let release!: () => void;
    api.unpinPost.mockReturnValue(
      new Promise((res) => {
        release = () => res({ ok: true, pinned: false, spaceId: 's1', state: null });
      })
    );
    const target = await render();
    await chooseSpace(target, 0);
    target.querySelector<HTMLButtonElement>('[data-moderation-pin-unpin]')!.click();
    await settle();
    await chooseSpace(target, 1);
    api.listSpacePins.mockClear();
    release();
    await settle();
    expect(api.unpinPost).toHaveBeenCalledWith('p1', 's1');
    expect(api.listSpacePins).not.toHaveBeenCalledWith('s1');
  });

  it('draws the pins of the chosen space, shown then pending, with the post text', async () => {
    api.listSpacePins.mockResolvedValue([
      { postId: 'p1', pinnedAt: '2026-12-01T10:00:00.000Z', state: 'shown' },
      { postId: 'p2', pinnedAt: '2026-12-02T10:00:00.000Z', state: 'pending' },
    ]);
    const target = await render();
    await chooseSpace(target, 1);
    expect(api.listSpacePins).toHaveBeenCalledWith('s2');
    const rows = [...target.querySelectorAll('[data-moderation-pin-row]')];
    expect(rows.map((r) => r.getAttribute('data-moderation-pin-row'))).toEqual(['p1', 'p2']);
    expect(rows[0].textContent).toContain('Welcome all');
    expect(rows[0].textContent).toContain(m.moderation_pins_state_shown());
    expect(rows[1].textContent).toContain(m.moderation_pins_state_pending());
    expect(rows[1].textContent).toContain(m.moderation_pins_post_unavailable());
  });

  it('says so when the space has no pin', async () => {
    api.listSpacePins.mockResolvedValue([]);
    const target = await render();
    await chooseSpace(target, 0);
    expect(target.querySelector('[data-moderation-pins-empty]')).not.toBeNull();
    expect(api.getPostsByIds).not.toHaveBeenCalled();
  });

  it('shows an error, not an empty state, when the read fails', async () => {
    api.listSpacePins.mockRejectedValue(new Error('403'));
    const target = await render();
    await chooseSpace(target, 0);
    expect(target.querySelector('[data-moderation-pins-error]')?.textContent).toContain(
      m.moderation_pins_load_error()
    );
    expect(target.querySelector('[data-moderation-pins-empty]')).toBeNull();
  });

  it('unpins from the list in that space, then reads the list again', async () => {
    api.listSpacePins
      .mockResolvedValueOnce([
        { postId: 'p1', pinnedAt: '2026-12-01T10:00:00.000Z', state: 'shown' },
      ])
      .mockResolvedValueOnce([]);
    api.unpinPost.mockResolvedValue({ ok: true, pinned: false, spaceId: 's1', state: null });
    const target = await render();
    await chooseSpace(target, 0);
    target.querySelector<HTMLButtonElement>('[data-moderation-pin-unpin]')!.click();
    await settle();
    expect(api.unpinPost).toHaveBeenCalledWith('p1', 's1');
    expect(api.listSpacePins).toHaveBeenCalledTimes(2);
    expect(api.showToast).toHaveBeenCalledWith(m.post_unpinned(), 'info');
    expect(target.querySelector('[data-moderation-pin-row]')).toBeNull();
  });

  it('keeps the row and says so when the unpin is refused', async () => {
    api.listSpacePins.mockResolvedValue([
      { postId: 'p1', pinnedAt: '2026-12-01T10:00:00.000Z', state: 'shown' },
    ]);
    api.unpinPost.mockRejectedValue(new Error('boom'));
    const target = await render();
    await chooseSpace(target, 0);
    target.querySelector<HTMLButtonElement>('[data-moderation-pin-unpin]')!.click();
    await settle();
    expect(api.showToast).toHaveBeenCalledWith(m.moderation_pins_unpin_error(), 'error');
    expect(target.querySelector('[data-moderation-pin-row]')).not.toBeNull();
  });
});
