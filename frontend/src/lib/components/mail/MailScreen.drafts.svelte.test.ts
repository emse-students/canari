// @vitest-environment happy-dom
/**
 * THE DRAFTS FOLDER (owner screenshot, 2026-12-16): a row names its recipients with a draft marker, and
 * a press reopens the draft in the composer - never an empty thread. Saving it again REPLACES the
 * draft (its id goes with the save), so one composition stays one draft.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { FakeZimbra, zimbraBody } from '../../../test/mailFakes';
import { MailApi } from '$lib/mail/mailApi';
import { MailSession } from '$lib/mail/mailSession';
import { MailStore } from '$lib/mail/mailStore.svelte';
import { ZimbraSoapClient } from '$lib/mail/soapClient';
import type { MailClient } from '$lib/mail/mailClient.svelte';
import { mailDraftStoreFor } from '$lib/mail/mailLocalDraft';
import { dismissToast, toastStore } from '$lib/stores/toast.svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';
import MailScreen from './MailScreen.svelte';

vi.mock('$lib/components/shared/Avatar.svelte', () => import('./avatarStub.svelte'));
vi.mock('$lib/mail/mailSenderFaces.svelte', () => ({
  canariSenderOf: () => null,
  wantCanariSender: () => undefined,
  senderRetryEpoch: () => 0,
  reaskUnmatchedMailSenders: () => undefined,
}));

// The font menu's outro is a Web Animation that may finish after the last test.
adoptTransitionAnimations();

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const ADDRESS = 'ada@etu.emse.fr';
const USER = 'user-drafts';

async function setup(folder: '2' | '6', olderDraft = false) {
  const zimbra = new FakeZimbra((r) => {
    // The reopened draft's file is downloaded once, and a save sends it again as a fresh upload.
    if (r.path.startsWith('/service/home/')) return { body: 'PDF' };
    if (r.path.startsWith('/service/upload')) {
      return {
        body: `200,'null',[{"aid":"up-1","ct":"application/pdf","filename":"a.pdf","s":3}]`,
      };
    }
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
                { id: '2', name: 'Inbox' },
                { id: '6', name: 'Drafts' },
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
            {
              id: '-9',
              su: 'PO10342356',
              fr: 'bonjour',
              d: 5,
              n: 1,
              u: 0,
              f: 'a',
              e: [{ t: 't', a: 'bob@etu.emse.fr', p: 'Bob DURAND' }],
            },
            { id: '-10', su: 'Empty one', d: 4, n: 1, u: 0, f: '', e: [] },
          ],
          more: false,
        },
      });
    }
    if (name === 'GetConvRequest') {
      return zimbraBody({
        GetConvResponse: {
          c: [
            {
              id: '-9',
              su: 'PO10342356',
              m: [
                ...(olderDraft
                  ? [
                      {
                        id: '76',
                        l: '6',
                        d: 3,
                        su: 'PO10342356',
                        e: [{ t: 't', a: 'bob@etu.emse.fr', p: 'Bob DURAND' }],
                        mp: [
                          {
                            part: '1',
                            ct: 'text/plain',
                            body: true,
                            content: 'Le vieux brouillon',
                          },
                        ],
                      },
                    ]
                  : []),
                {
                  id: '77',
                  l: '6',
                  d: 5,
                  su: 'PO10342356',
                  e: [{ t: 't', a: 'bob@etu.emse.fr', p: 'Bob DURAND' }],
                  mp: [
                    { part: '1', ct: 'text/plain', body: true, content: 'Le texte du brouillon' },
                    {
                      part: '2',
                      ct: 'application/pdf',
                      filename: 'po.pdf',
                      cd: 'attachment',
                      s: 9,
                    },
                  ],
                },
              ],
            },
          ],
        },
      });
    }
    if (name === 'SaveDraftRequest') {
      return zimbraBody({ SaveDraftResponse: { m: [{ id: '78' }] } });
    }
    return zimbraBody({});
  });
  const session = new MailSession(new ZimbraSoapClient(zimbra.openStream), {
    userId: USER,
    deviceKey: () => KEY,
    mailAddress: async () => ADDRESS,
    noSchoolAddress: async () => false,
  });
  const api = new MailApi(session);
  const store = new MailStore(api, session, 20);
  await session.signIn(ADDRESS, 'pw', false);
  await store.ensureFolders();
  await store.openFolder(folder);
  const client = {
    userId: USER,
    store,
    session,
    api,
    outbox: { items: [], refresh: async () => {}, onEvent: () => () => {} },
    draftStore: (mailbox: string) => mailDraftStoreFor(USER, () => KEY, mailbox),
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

function draw(client: MailClient, onNavigate: (id: string | null) => void) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MailScreen, {
    target,
    props: { client, conversationId: null, onNavigate, drawerOpen: true },
  });
  mounted.push(() => void unmount(app));
  flushSync();
}

const press = async (id: string) => {
  (
    document.querySelector(`[data-conversation-id="${id}"] [data-mail-row-open]`) as HTMLElement
  ).click();
  for (let i = 0; i < 10; i++) await tick();
};

describe('the Drafts folder', () => {
  it('names the recipients with a draft marker, and "Sans destinataire" when there are none', async () => {
    const { client } = await setup('6');
    draw(client, () => {});
    const row = (id: string) => document.querySelector(`[data-conversation-id="${id}"]`)!;
    expect(row('-9').querySelector('[data-mail-row-senders]')!.textContent).toBe('À : Bob DURAND');
    expect(row('-9').querySelector('[data-mail-row-draft]')).not.toBeNull();
    expect(row('-10').querySelector('[data-mail-row-senders]')!.textContent).toBe(
      'Sans destinataire'
    );
    expect(document.body.textContent).not.toContain('Expéditeur inconnu');
  });

  it('a press reopens the draft in the composer, filled in, and opens no thread', async () => {
    const { client } = await setup('6');
    const navigated = vi.fn();
    draw(client, navigated);
    await press('-9');
    await vi.waitFor(() => expect(document.querySelector('div[data-mail-compose]')).not.toBeNull());
    expect((document.getElementById('mail-subject') as HTMLInputElement).value).toBe('PO10342356');
    expect((document.querySelector('[data-mail-body]') as HTMLTextAreaElement).value).toBe(
      'Le texte du brouillon'
    );
    expect(document.querySelector('div[data-mail-compose]')!.textContent).toContain('Bob DURAND');
    expect(navigated).not.toHaveBeenCalled();
  });

  it('closing it after an edit REPLACES the draft: the save carries the draft id and keeps its parts, the file fetched once before', async () => {
    const { client, zimbra } = await setup('6');
    draw(client, () => {});
    await press('-9');
    await vi.waitFor(() => expect(document.querySelector('[data-mail-body]')).not.toBeNull());
    const body = document.querySelector('[data-mail-body]') as HTMLTextAreaElement;
    body.value = 'Le texte du brouillon, suite';
    body.dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
    (document.querySelector('div[data-mail-compose] header button') as HTMLElement).click();
    await vi.waitFor(() => expect(zimbra.soapNames).toContain('SaveDraftRequest'));
    const save = zimbra.requests.find((r) => r.soap?.name === 'SaveDraftRequest')!.soap!
      .element as {
      m: { id: string; attach: { aid?: string; mp?: { mid: string; part: string }[] } };
    };
    expect(save.m.id).toBe('77');
    expect(save.m.attach.mp).toEqual([{ mid: '77', part: '2' }]);
    expect(zimbra.requests.filter((r) => r.path.startsWith('/service/home/'))).toHaveLength(1);
  });

  it('an untouched draft closes without saving a second one', async () => {
    const { client, zimbra } = await setup('6');
    draw(client, () => {});
    await press('-9');
    await vi.waitFor(() => expect(document.querySelector('div[data-mail-compose]')).not.toBeNull());
    (document.querySelector('div[data-mail-compose] header button') as HTMLElement).click();
    await tick();
    expect(zimbra.soapNames).not.toContain('SaveDraftRequest');
  });

  it('the Inbox is unchanged: a press navigates to the conversation', async () => {
    const { client } = await setup('2');
    const navigated = vi.fn();
    draw(client, navigated);
    await press('-9');
    expect(navigated).toHaveBeenCalledWith('-9');
    expect(document.querySelector('div[data-mail-compose]')).toBeNull();
    expect(document.querySelector('[data-mail-row-draft]')).toBeNull();
  });

  it('a conversation holding several drafts opens the NEWEST one', async () => {
    const { client } = await setup('6', true);
    draw(client, () => {});
    await press('-9');
    await vi.waitFor(() => expect(document.querySelector('[data-mail-body]')).not.toBeNull());
    expect((document.querySelector('[data-mail-body]') as HTMLTextAreaElement).value).toBe(
      'Le texte du brouillon'
    );
  });
});
