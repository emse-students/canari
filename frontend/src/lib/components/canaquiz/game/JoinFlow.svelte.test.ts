// @vitest-environment happy-dom
/**
 * THE JOIN SCREENS (reading of 1.11.1-alpha.1): a game whose host switched pseudonyms off never asks for one. The
 * server drops a member's typed pseudonym in that case (CanaquizGameService.join), so asking was a question with
 * no effect. A guest (no `needsPseudonym`) has no other name and is always asked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import JoinFlow from './JoinFlow.svelte';
import { m } from '$lib/paraglide/messages';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn() } }));

let component: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});

type Join = (code: string, pseudonym: string) => Promise<void>;

function render(props: { onJoin: Join; needsPseudonym?: (code: string) => Promise<boolean> }) {
  component = mount(JoinFlow, {
    target: document.body,
    props: { initialCode: 'ABC123', ...props },
  });
  flushSync();
}
async function settle() {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await tick();
    flushSync();
  }
}
const press = async (label: string) => {
  const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.includes(label));
  if (!b) throw new Error(`no button ${label}`);
  b.click();
  await settle();
};
const pseudoField = () => document.querySelector('#cq-pseudo');

/** Types the code (already filled), then goes through the character step. */
async function toPick() {
  document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
}

describe('the pseudonym step of the join flow', () => {
  it('skips the pseudonym when the game takes none, and joins with an empty one', async () => {
    const onJoin = vi.fn<Join>().mockResolvedValue(undefined);
    const needs = vi.fn().mockResolvedValue(false);
    render({ onJoin, needsPseudonym: needs });
    await toPick();
    expect(needs).toHaveBeenCalledExactlyOnceWith('ABC123');
    await press(m.canaquiz_game_next());
    expect(pseudoField()).toBeNull();
    expect(onJoin).toHaveBeenCalledExactlyOnceWith('ABC123', '', expect.anything());
  });

  it('asks the pseudonym when the game takes one', async () => {
    const onJoin = vi.fn<Join>().mockResolvedValue(undefined);
    render({ onJoin, needsPseudonym: async () => true });
    await toPick();
    await press(m.canaquiz_game_next());
    expect(pseudoField()).not.toBeNull();
    expect(onJoin).not.toHaveBeenCalled();
  });

  it('always asks a guest, who has no other name (no needsPseudonym given)', async () => {
    render({ onJoin: vi.fn<Join>().mockResolvedValue(undefined) });
    await toPick();
    await press(m.canaquiz_game_next());
    expect(pseudoField()).not.toBeNull();
  });

  it('says a refused code on the code screen and stays there', async () => {
    render({
      onJoin: vi.fn<Join>(),
      needsPseudonym: async () => {
        throw new Error('No game has this code.');
      },
    });
    await toPick();
    expect(document.body.textContent).toContain('No game has this code.');
    expect(document.querySelector('#cq-code')).not.toBeNull();
  });

  it('shows a refusal of the join on the character screen when no pseudonym step exists', async () => {
    render({
      onJoin: vi.fn<Join>().mockRejectedValue(new Error('The host removed you from this game.')),
      needsPseudonym: async () => false,
    });
    await toPick();
    await press(m.canaquiz_game_next());
    expect(document.body.textContent).toContain('The host removed you from this game.');
  });
});
