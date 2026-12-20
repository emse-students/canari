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
    expect(field().value).toBe('');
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
    expect(field().value).toBe('');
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

  it('keeps the phone "+" in the header, where the field no longer is', async () => {
    const { client } = await setup();
    draw(client, false);
    // Phones only: on a wide layout the folder column keeps its own button.
    const plus = document.querySelector<HTMLButtonElement>('header [data-mail-compose]');
    const wide = document.querySelector('[data-mail-shortcuts-open]') !== null;
    expect(plus !== null).toBe(!wide);
    // The field is closed, so the "+" is no longer drawn beside it either way.
    expect(document.querySelector('#mail-search')).toBeNull();
  });
});
