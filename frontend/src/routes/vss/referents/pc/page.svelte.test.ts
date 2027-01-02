// @vitest-environment happy-dom
/**
 * ADDING A COMPUTER FROM A PHONE: only a computer's code is taken, nothing is signed before the referent
 * says yes (nor after the screen was left), and a refusal is worded.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const h = vi.hoisted(() => ({
  accept: null as null | ((text: string) => boolean),
  listMySchemes: vi.fn(),
  addScannedPc: vi.fn(),
  showConfirm: vi.fn(),
}));
vi.mock('$lib/components/vss/referent/CodeScanner.svelte', () => ({
  default: (_anchor: unknown, props: { accept: (text: string) => boolean }) => {
    h.accept = props.accept;
  },
}));
vi.mock('$lib/vss/referent/api', () => ({ listMySchemes: h.listMySchemes }));
vi.mock('$lib/vss/referent/phonePairing', () => ({ addScannedPc: h.addScannedPc }));
vi.mock('$lib/stores/confirm.svelte', () => ({ showConfirm: h.showConfirm }));
// `spaceFailure` reaches the space's native side through its in-doubt type: not part of this screen.
vi.mock('$lib/vss/referent/space.svelte', () => ({ InDoubt: class extends Error {} }));

import { m } from '$lib/paraglide/messages';
import { dispositifHex, VssError } from '$lib/vss/engine';
import Page from './+page.svelte';

const OPENED = '11111111-2222-3333-4444-555555555555';
const WAITING = '99999999-2222-3333-4444-555555555555';
const CODE = 'canari-vss-pccard:00112233445566778899aabbccddeeff:AAAA:00';

let component: ReturnType<typeof mount> | null = null;

async function settle() {
  for (let i = 0; i < 6; i++) {
    await tick();
    await Promise.resolve();
    flushSync();
  }
}

async function open() {
  component = mount(Page, { target: document.body });
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  h.accept = null;
  h.listMySchemes.mockResolvedValue([
    { id: OPENED, opened: true },
    { id: WAITING, opened: false },
  ]);
  h.showConfirm.mockResolvedValue(true);
  h.addScannedPc.mockResolvedValue(undefined);
});

afterEach(() => {
  if (component) void unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('adding a computer from the phone', () => {
  it('takes no other code than a computer card', async () => {
    await open();
    expect(h.accept?.('canari-vss-card:00:AAAA')).toBe(false);
    expect(h.accept?.('canari-vss-invite:00:1:00')).toBe(false);
    await settle();
    expect(h.showConfirm).not.toHaveBeenCalled();
    expect(h.addScannedPc).not.toHaveBeenCalled();
  });

  it('says what the computer will read, then adds it into the opened schemes only', async () => {
    await open();
    expect(h.accept?.(CODE)).toBe(true);
    await settle();
    expect(h.showConfirm).toHaveBeenCalledWith(m.vss_pc_add_confirm(), {
      confirmLabel: m.vss_pc_add_action(),
    });
    expect(h.addScannedPc).toHaveBeenCalledWith(CODE, [dispositifHex(OPENED)]);
    expect(document.body.textContent).toContain(m.vss_pc_add_done());
  });

  it('signs nothing when the referent declines, and offers to scan again', async () => {
    h.showConfirm.mockResolvedValue(false);
    await open();
    h.accept?.(CODE);
    await settle();
    expect(h.addScannedPc).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(m.vss_pc_add_again());
  });

  it('signs nothing when the screen was left before the answer', async () => {
    let answer: (yes: boolean) => void = () => {};
    h.showConfirm.mockReturnValue(new Promise<boolean>((r) => (answer = r)));
    await open();
    h.accept?.(CODE);
    await settle();
    void unmount(component!);
    component = null;
    answer(true);
    await settle();
    expect(h.addScannedPc).not.toHaveBeenCalled();
  });

  it('words a code the checks turned away', async () => {
    h.addScannedPc.mockRejectedValue(new VssError('refused'));
    await open();
    h.accept?.(CODE);
    await settle();
    expect(document.body.textContent).toContain(m.vss_pc_add_refused());
    expect(document.body.textContent).not.toContain(m.vss_pc_add_done());
  });
});
