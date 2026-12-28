// @vitest-environment happy-dom
/**
 * THE TEAM PAGE'S CODE (docs/wiki/vss-first-scheme.md): drawn only when the served chain hashes to the head
 * this phone judged. A server that served another chain than the one the phone judged gets NO code, and the
 * refusal is written to the log; the code is also read as the page's own (checkpoint length included).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';

const ENTRY = btoa('abc');
const ENTRY_HASH = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

const world = vi.hoisted(() => ({ head: '', served: [] as string[], nudge: false, root: true }));
const log = vi.hoisted(() => ({ d: vi.fn() }));
vi.mock('$lib/utils/Log', () => ({ Log: { d: log.d, w: vi.fn(), e: vi.fn(), i: vi.fn() } }));
vi.mock('$app/state', () => ({ page: { params: { id: '07070707-0707-0707-0707-070707070707' } } }));
vi.mock('$lib/components/vss/referent/CodeScanner.svelte', () => ({ default: () => {} }));
vi.mock('$lib/components/vss/referent/ShownCode.svelte', () => ({ default: () => {} }));
vi.mock('$lib/vss/referent/native', () => ({ readCard: vi.fn() }));
vi.mock('$lib/vss/referent/wording', () => ({
  deletedAccounts: async () => [],
  journalLine: () => '',
  platformName: () => '',
  PLATFORM_WEB: 3,
  webDeviceNotices: () => [],
  singlePhoneNudge: () => world.nudge,
  serverName: async () => null,
  spaceFailure: () => 'failure',
}));
vi.mock('$lib/vss/referent/space.svelte', () => ({
  Desk: class {
    walk = async () => undefined;
  },
  Team: class {
    document = null;
    pending = null;
    hex = '07'.repeat(16);
    get served() {
      return world.served;
    }
    get view() {
      return {
        name: 'Scheme',
        length: 1,
        head: world.head,
        me: { account: 'root', device: 'd' },
        referents: [
          { account: 'root', root: world.root, confirmed: world.root, devices: [], coopted: [] },
        ],
        proposals: [],
        journal: [],
      };
    }
    sync = async () => undefined;
  },
}));

import { m } from '$lib/paraglide/messages';
import Page from './+page.svelte';

let component: ReturnType<typeof mount> | null = null;
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await tick();
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
};
const section = () => document.querySelector('[data-testid="vss-fingerprint"]');

beforeEach(() => {
  log.d.mockClear();
  world.head = ENTRY_HASH;
  world.served = [ENTRY];
  world.nudge = false;
  world.root = true;
});
afterEach(() => {
  if (component) void unmount(component);
  component = null;
  document.body.innerHTML = '';
});

describe('the team page code', () => {
  it('shows the code of the chain the phone judged, with its checkpoint length', async () => {
    component = mount(Page, { target: document.body });
    await settle();
    expect(section()).not.toBeNull();
    expect(section()!.textContent).toContain('1 · ba781 6bf8f 01cfe a4141');
  });

  it('shows NOTHING and logs it when the served chain is not the judged head', async () => {
    world.head = 'f'.repeat(64);
    component = mount(Page, { target: document.body });
    await settle();
    // The refusal is written once the digest of the served chain resolves (an async SubtleCrypto
    // call): under a loaded shard six event-loop turns are not always enough, so wait for the line
    // itself - the assertion is unchanged.
    await vi.waitFor(() =>
      expect(log.d).toHaveBeenCalledWith(
        'VSS',
        expect.stringContaining('does not hash to the head')
      )
    );
    expect(section()).toBeNull();
  });
});

describe('the single-phone nudge on the team page', () => {
  const nudge = () => document.querySelector('[data-testid="vss-single-phone-nudge"]');

  it('is drawn when the wording says the referent holds one phone', async () => {
    world.nudge = true;
    component = mount(Page, { target: document.body });
    await settle();
    expect(nudge()).not.toBeNull();
  });

  it('sits with the add button for an unconfirmed referent, who may add their own phone', async () => {
    world.nudge = true;
    world.root = false;
    component = mount(Page, { target: document.body });
    await settle();
    expect(nudge()).not.toBeNull();
    expect(document.body.textContent).toContain(m.vss_ref_add());
  });

  it('sits with the add button for the root', async () => {
    world.nudge = true;
    component = mount(Page, { target: document.body });
    await settle();
    expect(nudge()).not.toBeNull();
    expect(document.body.textContent).toContain(m.vss_ref_add());
  });

  it('is not drawn otherwise', async () => {
    component = mount(Page, { target: document.body });
    await settle();
    expect(nudge()).toBeNull();
  });
});
