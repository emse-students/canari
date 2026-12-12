// @vitest-environment happy-dom
/**
 * EVERY SWIPE LEAVES AN UNDO PILL (owner, 2026-12-10), asserted through the mounted screen: a real
 * touch stroke on a row, whatever action the side is set to, ends with ONE "Annuler" toast, and the
 * next swipe's pill takes the place of the one before it (only the latest action is undoable).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { FakeZimbra, zimbraBody } from '../../../test/mailFakes';
import { MailApi } from '$lib/mail/mailApi';
import { MailSession } from '$lib/mail/mailSession';
import { MailStore } from '$lib/mail/mailStore.svelte';
import { ZimbraSoapClient } from '$lib/mail/soapClient';
import { setMailSwipeChoice } from '$lib/mail/mailSwipeSetting.svelte';
import type { MailSwipeChoice } from '$lib/mail/mailGestures';
import type { MailClient } from '$lib/mail/mailClient.svelte';
import { dismissToast, toastStore } from '$lib/stores/toast.svelte';
import MailScreen from './MailScreen.svelte';

vi.mock('$lib/components/shared/Avatar.svelte', () => import('./avatarStub.svelte'));
vi.mock('$lib/utils/pointerDevice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/pointerDevice')>()),
  isCoarsePointerDevice: () => true,
}));

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));
const ADDRESS = 'ada@etu.emse.fr';
const USER = 'user-swipe-undo';

async function setup() {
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
                { id: '2', name: 'Inbox', n: 3, u: 1 },
                { id: '3', name: 'Trash' },
                { id: '412', name: 'Archives' },
              ],
            },
          ],
        },
      });
    }
    if (name === 'SearchRequest') {
      return zimbraBody({
        SearchResponse: {
          c: [
            { id: 'c1', su: 'one', d: 2, n: 1, u: 1, f: 'u', e: [] },
            { id: 'c2', su: 'two', d: 1, n: 1, u: 0, f: '', e: [] },
          ],
          more: false,
        },
      });
    }
    if (name === 'GetConvRequest') {
      const id = (r.soap!.element.c as { id: string }).id;
      return zimbraBody({
        GetConvResponse: { c: [{ id, su: 's', m: [{ id: `m-${id}`, l: '2', d: 1, f: 'u' }] }] },
      });
    }
    return zimbraBody({});
  });
  const session = new MailSession(new ZimbraSoapClient(zimbra.openStream), {
    userId: USER,
    deviceKey: () => KEY,
    mailAddress: async () => ADDRESS,
    noSchoolAddress: async () => false,
  });
  const store = new MailStore(new MailApi(session), session, 20);
  await session.signIn(ADDRESS, 'pw', false);
  await store.ensureFolders();
  await store.openFolder('2');
  const client = {
    userId: USER,
    store,
    session,
    api: new MailApi(session),
    outbox: { items: [], refresh: async () => {}, onEvent: () => () => {} },
    ownAddress: async () => ADDRESS,
    warmUp: async () => {},
  } as unknown as MailClient;
  return { client, zimbra };
}

const mounted: (() => void)[] = [];
beforeEach(() => localStorage.clear());
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  toastStore.toasts.forEach((t) => dismissToast(t.id));
  document.body.innerHTML = '';
});

function draw(client: MailClient) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MailScreen, {
    target,
    props: { client, conversationId: null, onNavigate: () => {}, drawerOpen: true },
  });
  mounted.push(() => void unmount(app));
  flushSync();
}

/** One touch event with a finger at `x`, on `el`. */
function touch(el: Element, type: string, x: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'touches', {
    value: type === 'touchend' ? [] : [{ clientX: x, clientY: 10 }],
  });
  el.dispatchEvent(event);
}

/** A left swipe (a finger dragged from right to left) on the row of `id`. */
async function swipeLeft(id: string) {
  const row = document.querySelector(`[data-conversation-id="${id}"]`)!;
  touch(row, 'touchstart', 300);
  touch(row, 'touchmove', 280);
  touch(row, 'touchmove', 150);
  touch(row, 'touchend', 150);
  for (let i = 0; i < 10; i++) await tick();
}

const pills = () => toastStore.toasts.filter((t) => t.action !== undefined);

describe('a swipe on the mounted screen always leaves an undo pill', () => {
  const choices: [MailSwipeChoice, string][] = [
    ['archive', 'ConvActionRequest'],
    ['trash', 'ConvActionRequest'],
    ['toggle_read', 'ConvActionRequest'],
    ['toggle_flag', 'ConvActionRequest'],
  ];
  for (const [choice, request] of choices) {
    it(`left = ${choice}: the action is sent and ONE undo pill is offered`, async () => {
      setMailSwipeChoice(USER, 'left', choice);
      const { client, zimbra } = await setup();
      draw(client);
      await swipeLeft('c1');
      await vi.waitFor(() => expect(pills()).toHaveLength(1));
      expect(zimbra.soapNames).toContain(request);
    });
  }

  it('left = none: nothing is sent and no pill appears', async () => {
    setMailSwipeChoice(USER, 'left', 'none');
    const { client, zimbra } = await setup();
    draw(client);
    await swipeLeft('c1');
    expect(pills()).toHaveLength(0);
    expect(zimbra.soapNames).not.toContain('ConvActionRequest');
  });

  it('only the LATEST action is undoable: the second swipe replaces the first pill', async () => {
    setMailSwipeChoice(USER, 'left', 'toggle_flag');
    const { client } = await setup();
    draw(client);
    await swipeLeft('c1');
    await vi.waitFor(() => expect(pills()).toHaveLength(1));
    const first = pills()[0].id;
    await swipeLeft('c2');
    await vi.waitFor(() => expect(pills().map((t) => t.id)).not.toContain(first));
    expect(pills()).toHaveLength(1);
  });
});
