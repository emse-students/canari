// @vitest-environment happy-dom
/**
 * THE EXPLICIT STEP THAT SEALS THE EXISTING NAMES: offered only while something has no record,
 * run only by a tap, and its result told in words (sealed-names, the mirrored heal).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import CommunitySealNames from './CommunitySealNames.svelte';
import { m } from '$lib/paraglide/messages';

const plan = vi.fn();
const heal = vi.fn();
vi.mock('$lib/utils/graine/stateHeal', () => ({
  planStateHeal: (...a: unknown[]) => plan(...a),
  healCommunityState: (...a: unknown[]) => heal(...a),
}));

const mounted: (() => void)[] = [];
const settle = async () => {
  flushSync();
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
  flushSync();
};
const card = () => document.querySelector('[data-testid="seal-names-card"]');

async function render() {
  const instance = mount(CommunitySealNames, {
    target: document.body,
    props: { workspaceId: 'ws1' },
  });
  mounted.push(() => unmount(instance));
  await settle();
}

beforeEach(() => {
  plan.mockReset();
  heal.mockReset();
});
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

describe('CommunitySealNames', () => {
  it('draws nothing while nothing is missing, and runs nothing by itself', async () => {
    plan.mockResolvedValue({ writerEnabled: true, missing: 0 });
    await render();
    expect(card()).toBeNull();
    expect(heal).not.toHaveBeenCalled();
  });

  it('shows the count, but does NOT heal until the button is tapped', async () => {
    // MUTATION: calling healCommunityState from the effect seals names with no one asking.
    plan.mockResolvedValue({ writerEnabled: true, missing: 4 });
    await render();
    expect(document.querySelector('[data-testid="seal-names-count"]')?.textContent).toContain('4');
    expect(heal).not.toHaveBeenCalled();
  });

  it('runs the heal on the tap and says how many names were sealed', async () => {
    plan.mockResolvedValueOnce({ writerEnabled: true, missing: 4 });
    plan.mockResolvedValue({ writerEnabled: true, missing: 0 });
    heal.mockResolvedValue({ missing: 4, sealed: 4, skipped: 0, stoppedBecause: null });
    await render();
    (document.querySelector('button') as HTMLButtonElement).click();
    await settle();
    expect(heal).toHaveBeenCalledWith('ws1');
    expect(document.querySelector('[data-testid="seal-names-result"]')?.textContent).toContain(
      m.chat_community_seal_names_done({ sealed: 4 })
    );
  });

  it('tells a follower tab why nothing happened', async () => {
    plan.mockResolvedValue({ writerEnabled: true, missing: 2 });
    heal.mockResolvedValue({ missing: 2, sealed: 0, skipped: 2, stoppedBecause: 'not-leader' });
    await render();
    (document.querySelector('button') as HTMLButtonElement).click();
    await settle();
    expect(document.querySelector('[data-testid="seal-names-result"]')?.textContent).toContain(
      m.chat_community_seal_names_not_leader()
    );
  });
});
