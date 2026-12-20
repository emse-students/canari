// @vitest-environment happy-dom
/**
 * THE SEARCH FIELD AND THE LIST NEVER DISAGREE (2026-12-08: a member searched, left, came back, and
 * saw an empty field over a list of two hits). The store holds the search and the filter; the screen
 * draws them, so a remount, an emptied field and a view change all leave the two together.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { FakeZimbra, zimbraBody } from '../../../test/mailFakes';
import { MailApi } from '$lib/mail/mailApi';
import { MailSession } from '$lib/mail/mailSession';
import { MailStore } from '$lib/mail/mailStore.svelte';
import { ZimbraSoapClient } from '$lib/mail/soapClient';
import type { MailClient } from '$lib/mail/mailClient.svelte';
import MailScreen from './MailScreen.svelte';
import { OVERLAY_LAYOUT_QUERY } from '$lib/utils/viewport';

vi.mock('$lib/components/shared/Avatar.svelte', () => import('./avatarStub.svelte'));

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));
const ADDRESS = 'ada@etu.emse.fr';

function conv(id: string) {
  return { id, su: `s${id}`, d: 1, n: 1, u: 0, f: '', e: [] };
}

async function setup() {
  const queries: string[] = [];
  const zimbra = new FakeZimbra((r) => {
    const name = r.soap!.name;
    if (name === 'AuthRequest')
      return zimbraBody({ AuthResponse: { authToken: [{ _content: 't' }] } });
    if (name === 'GetInfoRequest') return zimbraBody({ GetInfoResponse: { name: ADDRESS } });
    if (name === 'GetFolderRequest') {
      return zimbraBody({
        GetFolderResponse: {
          folder: [
            {
              id: '1',
              folder: [
                { id: '2', name: 'Inbox', n: 3, u: 0 },
                { id: '3', name: 'Trash' },
              ],
            },
          ],
        },
      });
    }
    if (name === 'SearchRequest') {
      const { query } = r.soap!.element as { query: string };
      queries.push(query);
      const filtered = query.includes('gala');
      return zimbraBody({
        SearchResponse: { c: (filtered ? ['g1'] : ['a1', 'a2', 'a3']).map(conv), more: false },
      });
    }
    return zimbraBody({});
  });
  const session = new MailSession(new ZimbraSoapClient(zimbra.openStream), {
    userId: 'u',
    deviceKey: () => KEY,
    mailAddress: async () => ADDRESS,
    noSchoolAddress: async () => false,
  });
  const store = new MailStore(new MailApi(session), session, 20);
  await session.signIn(ADDRESS, 'pw', false);
  await store.ensureFolders();
  await store.openFolder('2');
  const client = {
    store,
    session,
    api: new MailApi(session),
    outbox: { items: [], refresh: async () => {}, onEvent: () => () => {} },
    ownAddress: async () => ADDRESS,
    warmUp: async () => {},
  } as unknown as MailClient;
  return { store, client, queries };
}

const mounted: (() => void)[] = [];
beforeEach(() => localStorage.clear());
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

/** Draws the screen and, like a reader, taps the magnifier unless the field is already open. */
function draw(client: MailClient, open = true) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MailScreen, {
    target,
    props: { client, conversationId: null, onNavigate: () => {}, drawerOpen: true },
  });
  const stop = () => void unmount(app);
  mounted.push(stop);
  flushSync();
  if (open) document.querySelector<HTMLElement>('[data-mail-search-open]')?.click();
  flushSync();
  return { target, stop };
}

const field = () => document.querySelector<HTMLInputElement>('#mail-search')!;
const rows = (store: MailStore) => store.conversations.map((c) => c.id);

async function settle() {
  for (let i = 0; i < 10; i++) await tick();
  await new Promise((r) => setTimeout(r, 0));
  flushSync();
}

async function typeAndSubmit(text: string) {
  field().value = text;
  field().dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
  field().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle();
}

describe('the mail search field and the list', () => {
  it('shows the search a remounted screen finds in the store', async () => {
    const { store, client } = await setup();
    const first = draw(client);
    await typeAndSubmit('gala');
    expect(rows(store)).toEqual(['g1']);
    // Leaving the Mail tab drops the screen; the store keeps the list.
    first.stop();
    draw(client);
    flushSync();
    expect(rows(store)).toEqual(['g1']);
    expect(field().value).toBe('gala');
  });

  it('lists the folder again, without the search, when the field is emptied without a submit', async () => {
    const { store, client, queries } = await setup();
    draw(client);
    await typeAndSubmit('gala');
    queries.length = 0;
    // The native clear button of a search field, or deleting the text: no submit follows.
    field().value = '';
    field().dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(queries.some((q) => q.includes('gala'))).toBe(false);
    expect(queries.length).toBeGreaterThan(0);
    expect(rows(store)).toEqual(['a1', 'a2', 'a3']);
    expect(store.searchText).toBe('');
  });

  it('starts a picked folder without the last search, the field emptied with it', async () => {
    const { store, client } = await setup();
    draw(client);
    await typeAndSubmit('gala');
    const trash = [...document.querySelectorAll<HTMLElement>('button, a, [role]')]
      .reverse()
      .find((b) => b.textContent?.includes('Corbeille'));
    expect(trash, 'the trash entry of the folder list').toBeTruthy();
    trash!.click();
    await settle();
    expect(store.searchText).toBe('');
    expect(document.querySelector('#mail-search')).toBeNull();
    expect(store.query).toBe('');
  });

  it('clears the search when another quick filter is picked, and keeps it on the same one', async () => {
    const { store, client } = await setup();
    draw(client);
    await typeAndSubmit('gala');
    const pill = (label: string) =>
      [...document.querySelectorAll<HTMLElement>('[data-mail-filters] button')].find(
        (b) => b.textContent?.trim() === label
      )!;
    // The pill already pressed ("Tous") lists again and keeps the search.
    pill('Tous').click();
    await settle();
    expect(store.searchText).toBe('gala');
    expect(field().value).toBe('gala');
    pill('Non lus').click();
    await settle();
    expect(store.filter).toBe('unread');
    expect(store.searchText).toBe('');
    expect(field().value).toBe('');
    expect(store.query).toBe('is:unread');
  });

  it('clears text typed but never submitted when a folder or another filter is picked', async () => {
    const { store, client } = await setup();
    draw(client);
    const type = (text: string) => {
      field().value = text;
      field().dispatchEvent(new Event('input', { bubbles: true }));
      flushSync();
    };
    const pill = (label: string) =>
      [...document.querySelectorAll<HTMLElement>('[data-mail-filters] button')].find(
        (b) => b.textContent?.trim() === label
      )!;
    type('xyz');
    expect(store.searchText).toBe('');
    pill('Non lus').click();
    await settle();
    expect(field().value).toBe('');
    type('xyz');
    const trash = [...document.querySelectorAll<HTMLElement>('button, a, [role]')]
      .reverse()
      .find((b) => b.textContent?.includes('Corbeille'));
    trash!.click();
    await settle();
    expect(document.querySelector('#mail-search')).toBeNull();
  });

  it('never leaves the store query filtered under an empty field', async () => {
    const { store, client } = await setup();
    draw(client);
    for (const action of ['gala', '', 'gala']) {
      await typeAndSubmit(action);
      expect(field().value.trim() === '', `after "${action}"`).toBe(store.query === '');
    }
  });

  it('titles the list in the section-title style of Discussions, under the common header, not in a display face', async () => {
    const { client } = await setup();
    draw(client, false);
    await settle();
    const title = document.querySelector<HTMLElement>('[data-mail-list-title]')!;
    // The phone keeps the Canari header above, so the title takes the other tabs' step.
    expect(title.className).toContain('text-base');
    expect(title.className).toContain('font-bold');
    expect(title.className).not.toContain('text-2xl');
    expect(title.className).not.toContain('font-display');
  });
});

describe('the search field is the header (Gmail, 2026-12-20)', () => {
  const closed = () => document.querySelector('#mail-search') === null;
  const title = () => document.querySelector('[data-mail-list-title]');

  it('draws the title and a magnifier, and no field, until the magnifier is tapped', async () => {
    const { client } = await setup();
    draw(client, false);
    expect(title()).not.toBeNull();
    expect(closed()).toBe(true);
    document.querySelector<HTMLElement>('[data-mail-search-open]')!.click();
    flushSync();
    expect(closed()).toBe(false);
    expect(title()).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  it('closing drops the search it held and gives the title back', async () => {
    const { store, client } = await setup();
    draw(client);
    await typeAndSubmit('gala');
    expect(rows(store)).toEqual(['g1']);
    document.querySelector<HTMLElement>('[data-mail-search-close]')!.click();
    await settle();
    expect(closed()).toBe(true);
    expect(title()).not.toBeNull();
    expect(store.searchText).toBe('');
    expect(rows(store)).toEqual(['a1', 'a2', 'a3']);
  });

  it('Escape closes it like the close button', async () => {
    const { store, client } = await setup();
    draw(client);
    await typeAndSubmit('gala');
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(closed()).toBe(true);
    expect(store.searchText).toBe('');
  });

  it('closing an untouched field lists nothing again', async () => {
    const { client, queries } = await setup();
    draw(client);
    queries.length = 0;
    document.querySelector<HTMLElement>('[data-mail-search-close]')!.click();
    await settle();
    expect(closed()).toBe(true);
    expect(queries).toEqual([]);
  });

  it('keeps the field open over a list that is filtered (a remount never hides a held search)', async () => {
    const { store, client } = await setup();
    const first = draw(client);
    await typeAndSubmit('gala');
    first.stop();
    draw(client, false);
    expect(store.searchText).toBe('gala');
    expect(closed()).toBe(false);
  });

  it('a folder switch closes the field and empties it', async () => {
    const { store, client } = await setup();
    draw(client);
    await typeAndSubmit('gala');
    const trash = [...document.querySelectorAll<HTMLElement>('button, a, [role]')]
      .reverse()
      .find((b) => b.textContent?.includes('Corbeille'));
    trash!.click();
    await settle();
    expect(closed()).toBe(true);
    expect(title()).not.toBeNull();
    expect(store.searchText).toBe('');
  });

  it('closing text typed but never submitted lists nothing again', async () => {
    const { client, queries } = await setup();
    draw(client);
    field().value = 'xyz';
    field().dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    queries.length = 0;
    document.querySelector<HTMLElement>('[data-mail-search-close]')!.click();
    await settle();
    expect(closed()).toBe(true);
    expect(queries).toEqual([]);
  });

  it('takes the focus when the magnifier opens it, never when the end of a selection redraws it', async () => {
    const { store, client } = await setup();
    draw(client, false);
    document.querySelector<HTMLElement>('[data-mail-search-open]')!.click();
    await settle();
    expect(document.activeElement).toBe(field());
    await typeAndSubmit('gala');
    // A selection swaps the header for its banner; ending it draws the held field again.
    store.selected = ['g1'];
    await settle();
    expect(closed()).toBe(true);
    store.clearSelection();
    await settle();
    expect(closed()).toBe(false);
    expect(document.activeElement).not.toBe(field());
  });

  describe('the layout', () => {
    afterEach(() => vi.restoreAllMocks());
    function layout(overlay: boolean) {
      vi.spyOn(window, 'matchMedia').mockImplementation(
        (query: string) =>
          ({
            matches: query === OVERLAY_LAYOUT_QUERY ? overlay : true,
            media: query,
            addEventListener: () => {},
            removeEventListener: () => {},
          }) as unknown as MediaQueryList
      );
    }

    it('on a phone the header carries the "+" and no shortcuts button', async () => {
      layout(true);
      const { client } = await setup();
      draw(client, false);
      expect(document.querySelector('header [data-mail-compose]')).not.toBeNull();
      expect(document.querySelector('[data-mail-shortcuts-open]')).toBeNull();
    });

    it('on a wide layout the header has the shortcuts button and no "+"', async () => {
      layout(false);
      const { client } = await setup();
      draw(client, false);
      expect(document.querySelector('header [data-mail-compose]')).toBeNull();
      expect(document.querySelector('[data-mail-shortcuts-open]')).not.toBeNull();
    });

    it('the "/" key opens the closed field on a wide layout, and not on a phone', async () => {
      layout(false);
      const { client } = await setup();
      const wide = draw(client, false);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }));
      await settle();
      expect(closed()).toBe(false);
      wide.stop();
      document.body.innerHTML = '';
      localStorage.clear();
      layout(true);
      const phone = await setup();
      draw(phone.client, false);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }));
      await settle();
      expect(closed()).toBe(true);
    });
  });
});
