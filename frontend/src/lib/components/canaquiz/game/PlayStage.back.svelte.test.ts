// @vitest-environment happy-dom
/**
 * THE WAY BACK OF THE PLAYER SCREENS (owner, 2026-12-17: "un bouton retour arriere si on arrive depuis
 * Canari"). A signed-in member gets the ONE back arrow of the app (`data-back-link`, so `backToOrigin`
 * decides history or the structural link); a guest on the QR link has no Canari behind them and gets none.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import JoinFlow from './JoinFlow.svelte';
import PhoneScreen from './PhoneScreen.svelte';
import { DEFAULT_CHARACTER } from '$lib/canaquiz/character';
import type { GameState } from '$lib/canaquiz/gameTypes';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn() } }));

let component: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.innerHTML = '';
});
const arrow = () => document.querySelector<HTMLAnchorElement>('[data-back-link]');

const lobby = {
  gameId: 'g1',
  status: 'lobby',
  mode: 'phones',
  isHost: false,
  index: 0,
  questionCount: 2,
  serverNow: 1000,
  openedAt: null,
  closesAt: null,
  question: null,
  reveal: null,
  ranking: null,
  access: { guestsAllowed: false, pseudonyms: false, joinsClosed: false },
  characters: {},
  me: { playerId: 'p1', name: 'Player', score: 0, removed: false, answered: false, result: null },
} as unknown as GameState;

describe('the back arrow of the player screens', () => {
  it('is on the code screen of a member, pointing at the CanaQuiz hub', () => {
    component = mount(JoinFlow, {
      target: document.body,
      props: { onJoin: async () => {}, backHref: '/canaquiz' },
    });
    flushSync();
    expect(arrow()?.getAttribute('href')).toBe('/canaquiz');
  });

  it('is absent for a guest, who has no Canari behind them', () => {
    component = mount(JoinFlow, { target: document.body, props: { onJoin: async () => {} } });
    flushSync();
    expect(arrow()).toBeNull();
    expect(document.querySelector('[data-play-back]')).toBeNull();
  });

  it('stays during a game for a member, and is absent for a guest', () => {
    const props = { game: lobby, character: { ...DEFAULT_CHARACTER }, fetchedAt: 0, still: true };
    component = mount(PhoneScreen, {
      target: document.body,
      props: { ...props, onAnswer: () => {}, backHref: '/canaquiz' },
    });
    flushSync();
    expect(arrow()).not.toBeNull();
    unmount(component);
    document.body.innerHTML = '';
    component = mount(PhoneScreen, {
      target: document.body,
      props: { ...props, onAnswer: () => {} },
    });
    flushSync();
    expect(arrow()).toBeNull();
  });
});
