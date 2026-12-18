// @vitest-environment happy-dom
/**
 * A PLAYER WHO RELOADS COMES BACK TO THE GAME (dev reading of 1.11.1-alpha.4): the page forgot the
 * game and asked for a code the projector no longer shows.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';

const h = vi.hoisted(() => ({
  url: new URL('https://x.test/canaquiz/play'),
  goto: vi.fn(async () => {}),
  state: vi.fn(),
  join: vi.fn(),
  before: null as null | ((nav: unknown) => void),
  confirm: vi.fn(),
  gotoApp: vi.fn(async () => {}),
}));
vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn() } }));
vi.mock('$app/state', () => ({
  page: {
    get url() {
      return h.url;
    },
  },
}));
vi.mock('$app/navigation', () => ({
  goto: h.goto,
  beforeNavigate: (cb: (nav: unknown) => void) => (h.before = cb),
}));
vi.mock('$lib/stores/confirm.svelte', () => ({ showConfirm: h.confirm }));
vi.mock('$lib/navigation/gotoAppPath', () => ({ gotoAppPath: h.gotoApp }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => `/${p}` }));
vi.mock('$lib/canaquiz/characterApi', () => ({
  loadMyCharacter: async () => null,
  saveMyCharacter: async (c: unknown) => c,
}));
vi.mock('$lib/canaquiz/gameApi', () => ({
  memberClient: { state: h.state, answer: vi.fn() },
  joinAccess: async () => ({ pseudonyms: false }),
  joinGame: h.join,
}));

import { resetUnloadPromptsForTests, suppressUnloadPrompts } from '$lib/navigation/unloadPrompt';
import Page from './+page.svelte';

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
};

let component: ReturnType<typeof mount> | null = null;
afterEach(async () => {
  if (component) await unmount(component);
  component = null;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});
const open = (search: string) => {
  h.url = new URL(`https://x.test/canaquiz/play${search}`);
  component = mount(Page, { target: document.body });
};
const codeField = () => document.querySelector('form');

describe('the play page after a reload', () => {
  it('reads the game of the URL back, and never asks for the code', async () => {
    h.state.mockResolvedValue(lobby);
    open('?game=g1');
    expect(codeField()).toBeNull();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Player'));
    expect(h.state).toHaveBeenCalledWith('g1');
    expect(codeField()).toBeNull();
  });

  it('gives the code screen, and a clean URL, when the server refuses the game', async () => {
    h.state.mockRejectedValue(new ApiRefusalError(404, null, 'Game not found'));
    open('?game=g1');
    await vi.waitFor(() => expect(codeField()).not.toBeNull());
    expect(h.goto).toHaveBeenCalledWith(
      '/canaquiz/play',
      expect.objectContaining({ shallow: true, replace: true })
    );
  });

  it('rewrites no address once the player left the page', async () => {
    let refuse: (err: unknown) => void = () => {};
    h.state.mockReturnValue(new Promise((_, reject) => (refuse = reject)));
    open('?game=g1');
    await vi.waitFor(() => expect(h.state).toHaveBeenCalled());
    await unmount(component!);
    component = null;
    refuse(new ApiRefusalError(404, null, 'Game not found'));
    await new Promise((done) => setTimeout(done, 0));
    expect(h.goto).not.toHaveBeenCalled();
  });

  it('asks for the code when no game is named', () => {
    open('');
    expect(codeField()).not.toBeNull();
    expect(h.state).not.toHaveBeenCalled();
  });
});

describe('leaving the play page', () => {
  const leave = (type = 'link', delta?: number) => {
    const nav = {
      type,
      delta,
      willUnload: false,
      cancel: vi.fn(),
      to: { url: new URL('https://x.test/canaquiz?a=1'), route: { id: '/canaquiz' } },
    };
    h.before!(nav);
    return nav;
  };

  it('gives a member the arrow back to the hub, on the code screen and in the game', async () => {
    open('');
    await vi.waitFor(() => expect(codeField()).not.toBeNull());
    expect(document.querySelector('[data-back-link]')?.getAttribute('href')).toBe('/canaquiz');
    unmount(component!);
    document.body.innerHTML = '';
    h.state.mockResolvedValue(lobby);
    open('?game=g1');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Player'));
    expect(document.querySelector('[data-back-link]')).not.toBeNull();
  });

  it('lets the code screen go without a question', async () => {
    open('');
    await vi.waitFor(() => expect(codeField()).not.toBeNull());
    const nav = leave();
    expect(nav.cancel).not.toHaveBeenCalled();
    expect(h.confirm).not.toHaveBeenCalled();
  });

  it('asks before a running game is left, and stays on a no', async () => {
    h.state.mockResolvedValue(lobby);
    h.confirm.mockResolvedValue(false);
    open('?game=g1');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Player'));
    const nav = leave();
    expect(nav.cancel).toHaveBeenCalled();
    await vi.waitFor(() => expect(h.confirm).toHaveBeenCalled());
    expect(h.gotoApp).not.toHaveBeenCalled();
  });

  it('goes where the player was heading once they confirm', async () => {
    h.state.mockResolvedValue(lobby);
    h.confirm.mockResolvedValue(true);
    open('?game=g1');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Player'));
    leave();
    await vi.waitFor(() => expect(h.gotoApp).toHaveBeenCalledWith('/canaquiz?a=1'));
    // The confirmed way out is not asked a second time.
    const again = leave();
    expect(again.cancel).not.toHaveBeenCalled();
    // ...and only once: the next way out is asked again.
    expect(leave().cancel).toHaveBeenCalled();
  });

  it("walks history by the Back's own delta once confirmed, asked once", async () => {
    h.state.mockResolvedValue(lobby);
    h.confirm.mockResolvedValue(true);
    const go = vi.spyOn(history, 'go').mockImplementation(() => {});
    open('?game=g1');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Player'));
    const nav = leave('popstate', -1);
    expect(nav.cancel).toHaveBeenCalled();
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith(-1));
    expect(h.confirm).toHaveBeenCalledTimes(1);
    expect(h.gotoApp).not.toHaveBeenCalled();
    // The popstate the replay raises passes unasked.
    expect(leave('popstate', -1).cancel).not.toHaveBeenCalled();
    expect(h.confirm).toHaveBeenCalledTimes(1);
    go.mockRestore();
  });

  it('asks again after a confirmed exit that failed', async () => {
    h.state.mockResolvedValue(lobby);
    h.confirm.mockResolvedValue(true);
    h.gotoApp.mockRejectedValueOnce(new Error('no route'));
    open('?game=g1');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Player'));
    leave();
    await vi.waitFor(() => expect(h.gotoApp).toHaveBeenCalled());
    await vi.waitFor(() => expect(leave().cancel).toHaveBeenCalled());
  });

  it('holds nothing while the app is leaving for a sign-out (the one unload gate)', async () => {
    h.state.mockResolvedValue(lobby);
    open('?game=g1');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Player'));
    suppressUnloadPrompts('test sign-out hop');
    try {
      expect(leave().cancel).not.toHaveBeenCalled();
      expect(h.confirm).not.toHaveBeenCalled();
    } finally {
      resetUnloadPromptsForTests();
    }
  });
});
