import { beforeEach, describe, expect, it, vi } from 'vitest';
import { m } from '$lib/paraglide/messages';

const toast = vi.hoisted(() => ({ showToast: vi.fn(() => 3) }));
const tree = vi.hoisted(() => ({ noteGroupTreeChanged: vi.fn() }));
vi.mock('$lib/stores/toast.svelte', () => toast);
vi.mock('$lib/utils/chat/groupTreeMembers', () => tree);

import { connectivity } from '$lib/stores/connectivity.svelte';
import { pageServiceEnvironment } from './pageServiceEnvironment';

beforeEach(() => {
  toast.showToast.mockClear();
  tree.noteGroupTreeChanged.mockClear();
});

describe("the page's service environment", () => {
  it('renders a notice by key in the page language, with its action id mapped to the page label', () => {
    const run = vi.fn();
    const id = pageServiceEnvironment.showToast({
      key: 'mls_page_ended_other_tab_writing',
      type: 'error',
      pinned: true,
      action: { id: 'reload', run },
    });
    expect(id).toBe(3);
    expect(toast.showToast).toHaveBeenCalledWith(m.mls_page_ended_other_tab_writing(), 'error', {
      pinned: true,
      action: { label: m.common_reload_button(), run },
    });
  });

  it('a plain notice carries no pin and no action', () => {
    pageServiceEnvironment.showToast({ key: 'mls_page_ended_other_tab_writing', type: 'info' });
    expect(toast.showToast).toHaveBeenCalledWith(m.mls_page_ended_other_tab_writing(), 'info', {});
  });

  it('is the real connectivity store, and forwards a group label refresh', () => {
    expect(pageServiceEnvironment.connectivity).toBe(connectivity);
    pageServiceEnvironment.groupTreeChanged('g1', 'why');
    expect(tree.noteGroupTreeChanged).toHaveBeenCalledWith('g1', 'why');
  });
});
