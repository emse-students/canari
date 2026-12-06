// @vitest-environment happy-dom
/**
 * THE ERASE-BIO DIALOG (decision 16): the moderator is told, before confirming, that the person READS the
 * reason (decision 14: which place acted and this reason, never who) - the consent the notice rests on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { m } from '$lib/paraglide/messages';
import ModerationEraseBioDialog from './ModerationEraseBioDialog.svelte';

const mounted: (() => void)[] = [];

beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  vi.restoreAllMocks();
});

describe('ModerationEraseBioDialog', () => {
  it('says the person is told the place and this reason, and asks for a reason written for them', () => {
    const target = document.createElement('div');
    document.body.append(target);
    const app = mount(ModerationEraseBioDialog, {
      target,
      props: { open: true, targetLabel: 'Alex', onClose: vi.fn(), onConfirm: vi.fn() },
    });
    flushSync();
    mounted.push(() => {
      unmount(app);
      target.remove();
    });
    const text = document.body.textContent ?? '';
    expect(text).toContain(m.moderation_erase_bio_desc());
    expect(m.moderation_erase_bio_desc()).toMatch(/jamais de qui|never who/);
    const field = document.body.querySelector('textarea')!;
    expect(field.getAttribute('placeholder')).toBe(m.moderation_erase_bio_reason_placeholder());
  });
});
