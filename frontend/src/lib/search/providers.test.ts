import { afterEach, describe, expect, it, vi } from 'vitest';
const nicknames = vi.hoisted(() => new Map<string, string>());
vi.mock('$lib/utils/users/conversationNicknames.svelte', () => ({
  visibleNickname: (scope: string, userId: string) => nicknames.get(`${scope}/${userId}`) ?? null,
}));
vi.mock('$lib/utils/users/displayName', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/users/displayName')>()),
  getUserDisplayNameSync: (id: string, fallback: string) =>
    id === 'peer-g-9' ? 'Resolved Name' : fallback,
}));
import { serializeEnvelope } from '$lib/envelope';
import type { StoredMessage } from '$lib/db/types';
import type { HeldConversation } from '$lib/utils/chat/heldConversations';
import type { ChannelSidebarWorkspace } from '$lib/composables/useChannelWorkspaces.svelte';
import type { Association, AssociationCalendarFeedEvent } from '$lib/associations/api';
import type { Form } from '$lib/forms/api';
import { settingsSearchIndex } from '$lib/settings/settingsSections';
import { m } from '$lib/paraglide/messages';
import { LocalMessageIndex, discardLocalMessageIndex } from './localMessageIndex';
import {
  associationsProvider,
  commentsProvider,
  communitiesProvider,
  discussionsProvider,
  eventsProvider,
  eventsWindow,
  formsProvider,
  discussionPeopleProvider,
  peopleProvider,
  postSearchHit,
  roomsProvider,
  settingsProvider,
} from './providers';
import type { CommentSearchHit, PostEntity } from '$lib/posts/api';
import type { ListedSpace } from '$lib/bookings/api';

/** One test per section: what it reads, what it ranks first, where a row leads. */
afterEach(() => discardLocalMessageIndex('test teardown'));

describe('Personnes', () => {
  it('asks the directory with the words and keeps the order and count of the server', async () => {
    const searchDirectory = vi.fn(async () => ({
      total: 12,
      users: [
        {
          id: 'u-1',
          displayName: 'Camille Dupont',
          promo: 2026,
          formation: 'ICM',
          campus: null,
          cursus: [{ formation: 'ICM', promo: 2026 }],
          posts: [],
          bio: null,
        },
      ],
    }));
    const answer = await peopleProvider({ searchDirectory } as never).search({
      query: ' camille ',
      limit: 3,
    });
    expect(searchDirectory).toHaveBeenCalledWith({ q: 'camille', limit: 3 });
    expect(answer.total).toBe(12);
    expect(answer.hits[0]).toMatchObject({
      title: 'Camille Dupont',
      href: '/profile/u-1',
      avatarUserId: 'u-1',
    });
    expect(answer.hits[0].subtitle).toContain('ICM');
  });

  it('throws what the server refused, never an empty list', async () => {
    const provider = peopleProvider({
      searchDirectory: async () => {
        throw new Error('503');
      },
    });
    await expect(provider.search({ query: 'cam', limit: 3 })).rejects.toThrow('503');
  });
});

describe('Personnes of the chat list (no conversation yet)', () => {
  const user = (id: string, displayName: string) => ({
    id,
    displayName,
    promo: 2026,
    formation: 'ICM',
    campus: null,
    cursus: [],
    posts: [],
    bio: null,
  });
  const make = (start = vi.fn()) => ({
    start,
    provider: discussionPeopleProvider({
      searchDirectory: async () => ({
        total: 5,
        users: [
          user('me', 'Me Myself'),
          user('dm-peer', 'Already Here'),
          user('Blocked-One', 'Blocked One'),
          user('new-1', 'New One'),
          user('new-2', 'New Two'),
        ],
      }),
      directPeers: async () => ['DM-peer'],
      blocked: async () => ['blocked-one'],
      selfId: () => 'ME',
      start,
    } as never),
  });

  it('offers people with no DM, never the reader, an existing DM peer or a blocked account', async () => {
    const { provider } = make();
    const answer = await provider.search({ query: 'ne', limit: 8 });
    expect(answer.hits.map((h) => h.key)).toEqual(['new-1', 'new-2']);
    expect(answer.hits[0]).toMatchObject({ title: 'New One', avatarUserId: 'new-1' });
    expect(answer.hits[0].href).toBeUndefined();
  });

  it('a tap starts the conversation once, through the start path', async () => {
    const { provider, start } = make();
    const answer = await provider.search({ query: 'ne', limit: 8 });
    answer.hits[1].open!();
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith('new-2');
  });
});

function held(
  id: string,
  displayName: string,
  conversationType: HeldConversation['conversationType'] = 'direct'
): HeldConversation {
  return {
    meta: { id, name: displayName, lifecycle: 'active', updatedAt: 0 },
    contactId: conversationType === 'direct' ? `peer-${id}` : '',
    displayName,
    displayNameResolved: true,
    unnamedGroup: false,
    conversationType,
    isReady: true,
    unreadCount: 0,
    imageMediaId: null,
    order: { id, messages: [], lastMessageAt: 0, hasRealMessage: true },
  };
}

/** Reads batches until the proof that nothing is left: what a reader who asks for more does. */ async function drain(
  index: LocalMessageIndex
): Promise<void> {
  for (let i = 0; i < 1000 && !index.exhausted; i++) await index.advance();
  await Promise.resolve();
}
const text = (s: string) => serializeEnvelope({ kind: 'text', text: s });
const message = (conversationId: string, id: string, s: string, timestamp: number) =>
  ({ id, conversationId, senderId: 'u-a', content: text(s), timestamp }) as StoredMessage;

describe('Discussions', () => {
  function provider(conversations: HeldConversation[], store: Map<string, StoredMessage[]>) {
    const open = vi.fn();
    const index = new LocalMessageIndex(
      {
        conversationIds: async () => conversations.map((c) => c.meta.id),
        readPage: async (id, limit, before) => {
          const all = [...(store.get(id) ?? [])].sort((a, b) => a.timestamp - b.timestamp);
          const upto = before ? all.filter((m) => m.timestamp < before.orderAt) : all;
          return upto.slice(-limit).map((m) => ({
            ...m,
            pageKey: { orderAt: m.timestamp, id: m.id, provisional: false },
          }));
        },
        readMessagesByIds: async (id, ids) =>
          (store.get(id) ?? []).filter((msg) => ids.includes(msg.id)),
      },
      () => {}
    );
    const p = discussionsProvider({
      conversations: async () => conversations,
      index: () => index,
      selfLabels: () => ['Camille DUPONT (Notes)', 'notes', 'mes notes'],
      open,
    });
    return { p, open, index };
  }

  it('lists the conversations by the NAME they show, then the messages, on the device', async () => {
    // The row's key is never what it is found by (SEARCH-6 of the cross-client campaign).
    const conversations = [held('g-1', 'Renée Lévêque'), held('g-2', 'Bureau', 'group')];
    const store = new Map([['g-2', [message('g-2', 'm-1', 'on attend Renée demain', 5)]]]);
    const { p, open, index } = provider(conversations, store);
    expect(p.source).toBe('device');
    await drain(index);
    const answer = await p.search({ query: 'renee', limit: 10 });
    expect(answer.hits.map((h) => h.key)).toEqual(['conversation/g-1', 'message/g-2/m-1']);
    expect(answer.total).toBe(2);
    expect(answer.hits[1].snippet?.text).toContain('Renée');
    answer.hits[1].open?.();
    // A message hit opens its conversation AT that message; a name hit has no message to name.
    expect(open).toHaveBeenCalledWith('g-2', 'm-1');
    expect((await p.search({ query: 'g-1', limit: 10 })).hits).toEqual([]);
    index.discard();
  });

  it('hands every conversation hit the input the chat list tile draws its avatar from', async () => {
    const group = { ...held('g-2', 'Canari x BDE', 'group'), imageMediaId: 'media-9' };
    const conversations = [held('g-1', 'Canari Lea', 'direct'), group];
    const store = new Map([['g-2', [message('g-2', 'm-1', 'canari demain', 5)]]]);
    const { p, index } = provider(conversations, store);
    await drain(index);
    const answer = await p.search({ query: 'canari', limit: 10 });
    const byKey = new Map(answer.hits.map((h) => [h.key, h]));
    expect(byKey.get('conversation/g-1')?.conversation).toEqual({
      conversationId: 'g-1',
      contactName: 'peer-g-1',
      displayName: 'Canari Lea',
      conversationType: 'direct',
      imageMediaId: null,
      unnamed: false,
    });
    const named = byKey.get('conversation/g-2')?.conversation;
    expect(named).toMatchObject({
      conversationId: 'g-2',
      conversationType: 'group',
      imageMediaId: 'media-9',
    });
    // A message hit wears the same face as its conversation's name row, never the sender's.
    expect(byKey.get('message/g-2/m-1')?.conversation).toEqual(named);
    expect(byKey.get('message/g-2/m-1')?.avatarUserId).toBeUndefined();
    index.discard();
  });

  it('titles a direct hit as the list does: nickname first, then the resolved name', async () => {
    nicknames.set('g-8/peer-g-8', 'Chouchou');
    const unresolved = { ...held('g-9', 'Camille peer-g-9'), displayNameResolved: false };
    const { p, index } = provider([held('g-8', 'Camille Real'), unresolved], new Map());
    const hits = (await p.search({ query: 'camille', limit: 10 })).hits;
    const faces = new Map(hits.map((h) => [h.key, h.conversation?.displayName]));
    expect(faces.get('conversation/g-8')).toBe('Chouchou');
    expect(faces.get('conversation/g-9')).toBe('Resolved Name');
    nicknames.clear();
    index.discard();
  });

  it('asks for member faces on an unnamed group, on its name row AND its message rows, never on a named one', async () => {
    const unnamed = { ...held('g-3', 'Alice, Bob', 'group'), unnamedGroup: true };
    const store = new Map([['g-3', [message('g-3', 'm-1', 'alice parle ici', 5)]]]);
    const { p, index } = provider([unnamed, held('g-4', 'Alice club', 'group')], store);
    await drain(index);
    const answer = await p.search({ query: 'alice', limit: 10 });
    const byKey = new Map(answer.hits.map((h) => [h.key, h]));
    expect(byKey.get('conversation/g-3')?.conversation?.unnamed).toBe(true);
    expect(byKey.get('message/g-3/m-1')?.conversation?.unnamed).toBe(true);
    expect(byKey.get('conversation/g-4')?.conversation?.unnamed).toBe(false);
    // Never a person's face: a group has no single user to draw.
    expect(byKey.get('conversation/g-3')?.avatarUserId).toBeUndefined();
    index.discard();
  });

  it('finds "Mes notes" by the own name and by its old words', async () => {
    const { p, index } = provider([held('g-self', '', 'self')], new Map());
    const answer = await p.search({ query: 'notes', limit: 3 });
    expect(answer.hits.map((h) => h.title)).toEqual(['Camille DUPONT (Notes)']);
    index.discard();
  });

  it('keeps names first and fills the rest of the limit with messages', async () => {
    const conversations = [held('g-1', 'Gala'), held('g-2', 'Bureau', 'group')];
    const store = new Map([
      ['g-2', [message('g-2', 'a', 'le gala', 1), message('g-2', 'b', 'gala encore', 2)]],
    ]);
    const { p, index } = provider(conversations, store);
    await drain(index);
    const answer = await p.search({ query: 'gala', limit: 2 });
    expect(answer.hits.map((h) => h.key)).toEqual(['conversation/g-1', 'message/g-2/b']);
    expect(answer.total).toBe(3);
    index.discard();
  });

  it('answers the NAMES at once, never waiting for the index, and the messages as it fills', async () => {
    const conversations = [held('g-1', 'Gala'), held('g-2', 'Bureau', 'group')];
    const store = new Map([['g-2', [message('g-2', 'a', 'le gala', 1)]]]);
    const { p, index } = provider(conversations, store);
    const first = await p.search({ query: 'gala', limit: 5 });
    expect(first.hits.map((h) => h.key)).toEqual(['conversation/g-1']);
    expect(first.partial).toBe(true);
    // The search this answer was given to is told again once the index is full.
    await drain(index);
    const second = await p.search({ query: 'gala', limit: 5 });
    expect(second.hits.map((h) => h.key)).toEqual(['conversation/g-1', 'message/g-2/a']);
    expect(second.partial).toBe(false);
    index.discard();
  });

  it('reads the next batch only while the section is short of hits, and says so', async () => {
    // Five conversations x 150 messages: three pages per batch, so two batches cover everything.
    const conversations = Array.from({ length: 5 }, (_, i) =>
      held(`g-${i}`, `Salon ${i}`, 'group')
    );
    const store = new Map(
      conversations.map((c, i) => [
        c.meta.id,
        Array.from({ length: 150 }, (_, k) =>
          message(c.meta.id, `m-${i}-${k}`, k === 0 ? 'gala' : 'bruit', i * 1000 + k + 1)
        ),
      ])
    );
    const { p, index } = provider(conversations, store);
    const advance = vi.spyOn(index, 'advance');
    // Nothing found yet and the index unread: it reads, and says results are still coming.
    const first = await p.search({ query: 'gala', limit: 3 });
    expect(first.partial).toBe(true);
    expect(advance).toHaveBeenCalledTimes(1);
    await advance.mock.results[0].value;
    // The section is full (3 hits): the scan RESTS and offers more, instead of reading on.
    const full = await p.search({ query: 'gala', limit: 3 });
    expect(full.hits).toHaveLength(3);
    expect(full.partial).toBe(false);
    expect(full.more).toBe(true);
    expect(full.complete).toBeFalsy();
    const reads = advance.mock.calls.length;
    await p.search({ query: 'gala', limit: 3 });
    expect(advance).toHaveBeenCalledTimes(reads);
    // A larger limit (show more) resumes the scan until the proof that nothing is left.
    await drain(index);
    const all = await p.search({ query: 'gala', limit: 10 });
    expect(all.hits).toHaveLength(5);
    expect(all.complete).toBe(true);
    expect(all.partial).toBe(false);
    index.discard();
  });

  it('answers names alone when no store is open', async () => {
    const p = discussionsProvider({
      conversations: async () => [held('g-1', 'Gala')],
      index: () => null,
      selfLabels: () => [],
      open: () => {},
    });
    expect((await p.search({ query: 'gala', limit: 3 })).hits).toHaveLength(1);
  });
});

describe('Communautés', () => {
  const workspaces = [
    {
      id: 'ws-1',
      name: 'Club Photo',
      avatarUserId: '',
      channels: [
        { id: 'channel_a', name: 'général' },
        { id: 'channel_b', name: 'photos de soirée' },
        { id: 'channel_c', name: 'photos privées', hasAccess: false },
      ],
    },
  ] as unknown as ChannelSidebarWorkspace[];

  it('finds a community and its readable salons, and opens the salon itself', async () => {
    const open = vi.fn();
    const p = communitiesProvider({ workspaces: () => workspaces, open });
    const answer = await p.search({ query: 'photo', limit: 5 });
    // "photos de soirée" starts with the word, "Club Photo" only has it: the salon ranks first.
    expect(answer.hits.map((h) => h.key)).toEqual(['salon/channel_b', 'community/ws-1']);
    expect(answer.hits[0].subtitle).toBe(m.search_salon_in({ community: 'Club Photo' }));
    answer.hits[1].open?.();
    expect(open).toHaveBeenCalledWith('channel_a');
    answer.hits[0].open?.();
    expect(open).toHaveBeenLastCalledWith('channel_b');
  });
});

describe('Associations', () => {
  it('matches the directory on the device, with a typo, and links the page', async () => {
    const directory = vi.fn(async () => [
      { id: 'a-1', name: 'Bureau des Élèves', slug: 'bde', description: 'Le BDE', logoUrl: null },
      { id: 'a-2', name: 'Club Théâtre', slug: 'theatre', description: null, logoUrl: '/l.png' },
    ]);
    const p = associationsProvider({
      directory: directory as unknown as () => Promise<Association[]>,
    });
    expect(p.source).toBe('list');
    const answer = await p.search({ query: 'theatr', limit: 3 });
    expect(answer.hits).toEqual([
      expect.objectContaining({ title: 'Club Théâtre', href: '/associations/theatre' }),
    ]);
    expect((await p.search({ query: 'eleves', limit: 3 })).hits[0].title).toBe('Bureau des Élèves');
    expect((await p.search({ query: 'theatte', limit: 3 })).hits).toHaveLength(1);
  });
});

describe('Associations homonyms', () => {
  const rule = (campus: string | null) => [{ formation: null, campus }];
  const directory = (rows: unknown[]) => async () => rows as unknown as Association[];

  it('tells two homonyms apart by campus, and leaves a lone name unlabelled', async () => {
    const p = associationsProvider({
      directory: directory([
        { id: 'a-1', name: 'BDA', slug: 'bda-se', description: null, reach: rule('saint-etienne') },
        { id: 'a-2', name: 'BDA', slug: 'bda-g', description: 'Arts', reach: rule('gardanne') },
        {
          id: 'a-3',
          name: 'Club Theatre',
          slug: 'theatre',
          description: null,
          reach: rule('gardanne'),
        },
      ]),
    });
    const { hits } = await p.search({ query: 'bda', limit: 5 });
    const byKey = Object.fromEntries(hits.map((h) => [h.key, h.subtitle]));
    expect(byKey['a-1']).toBe('Saint-Étienne');
    expect(byKey['a-2']).toBe('Gardanne \u00b7 Arts');
    const all = await p.search({ query: 'theatre', limit: 5 });
    expect(all.hits[0].subtitle).toBeUndefined();
  });

  it('labels only the rows shown: a homonym cut by the limit leaves the other bare', async () => {
    const p = associationsProvider({
      directory: directory([
        { id: 'a-1', name: 'BDA', slug: 'x', description: null, reach: rule('saint-etienne') },
        { id: 'a-2', name: 'BDA', slug: 'y', description: null, reach: rule('gardanne') },
      ]),
    });
    const { hits } = await p.search({ query: 'bda', limit: 1 });
    expect(hits).toHaveLength(1);
    expect(hits[0].subtitle).toBeUndefined();
  });
});

describe('Événements', () => {
  const now = new Date('2026-11-26T12:00:00Z');
  const ev = (id: string, title: string, startsAt: string, kind = 'event') =>
    ({
      id,
      title,
      startsAt,
      kind,
      associationName: 'BDE',
      associationLogoUrl: null,
    }) as unknown as AssociationCalendarFeedEvent;

  it('reads the agenda window and puts the coming events first, soonest first', async () => {
    const agenda = vi.fn(async () => [
      ev('past', 'Soirée', '2026-10-01T20:00:00Z'),
      ev('later', 'Soirée', '2027-02-01T20:00:00Z'),
      ev('soon', 'Soirée', '2026-12-01T20:00:00Z'),
      ev('band', 'Soirée', '2026-12-02T00:00:00Z', 'break'),
    ]);
    const open = vi.fn();
    const p = eventsProvider({ agenda, now: () => now, open });
    const answer = await p.search({ query: 'soiree', limit: 5 });
    expect(agenda).toHaveBeenCalledWith(eventsWindow(now));
    expect(answer.hits.map((h) => h.key)).toEqual(['soon', 'later', 'past']);
    answer.hits[0].open?.();
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ id: 'soon' }));
  });

  it('gives a recurring event ONE hit: its first coming session', async () => {
    const session = (key: string, startsAt: string) => ({
      ...ev('series', 'Yoga', startsAt),
      occurrenceKey: key,
    });
    const p = eventsProvider({
      agenda: async () => [
        session('t1', '2026-10-01T20:00:00Z'),
        session('t3', '2026-12-08T20:00:00Z'),
        session('t2', '2026-12-01T20:00:00Z'),
      ],
      now: () => now,
      open: () => {},
    });
    const hits = (await p.search({ query: 'yoga', limit: 5 })).hits;
    expect(hits.map((h) => h.key)).toEqual(['series']);
    expect(hits[0].subtitle).toContain('2026');
  });

  it('finds an event by its association too', async () => {
    const p = eventsProvider({
      agenda: async () => [ev('x', 'Gala', '2026-12-01T20:00:00Z')],
      now: () => now,
      open: () => {},
    });
    expect((await p.search({ query: 'bde', limit: 3 })).hits).toHaveLength(1);
  });
});

describe('Formulaires', () => {
  it('matches the managed forms, most recently updated first within a tier', async () => {
    const forms = [
      { id: 'f-1', title: 'Inscription gala', updatedAt: '2026-01-01', associationName: 'BDE' },
      { id: 'f-2', title: 'Inscription WEI', updatedAt: '2026-06-01', associationName: null },
    ] as unknown as Form[];
    const p = formsProvider({ forms: async () => forms });
    const answer = await p.search({ query: 'inscription', limit: 3 });
    expect(answer.hits.map((h) => h.href)).toEqual(['/forms/f-2', '/forms/f-1']);
  });
});

describe('Paramètres', () => {
  it('finds a section by a control its page draws, and leads to the section', async () => {
    const p = settingsProvider({ index: settingsSearchIndex });
    const answer = await p.search({ query: m.settings_language_label(), limit: 3 });
    expect(answer.hits[0]).toMatchObject({
      title: m.settings_language_label(),
      href: '/settings/preferences',
    });
    expect(p.source).toBe('device');
  });
});

describe('a post as a row of the overview', () => {
  const base = {
    id: 'p-1',
    markdown: '**Les places** pour le gala sont en vente !',
    mentions: [],
    links: [],
    media: [],
    images: [],
    polls: [],
    createdAt: '2026-11-20T10:00:00.000Z',
    publishedAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-11-20T10:00:00.000Z',
  } as unknown as PostEntity;

  it('has the shape of every row: who published it, the words around the match, when, where', () => {
    const hit = postSearchHit(
      { ...base, authorId: 'u-1', authorFirstName: 'Camille', authorLastName: 'Galand' },
      'gala'
    );
    expect(hit.title).toBe('Camille Galand');
    expect(hit.avatarUserId).toBe('u-1');
    expect(hit.snippet?.text).toBe('Les places pour le gala sont en vente !');
    expect(hit.snippet?.ranges).toEqual([[19, 23]]);
    expect(hit.subtitle).toBeTruthy();
    expect(hit.href).toBe('/posts/p-1');
    expect(hit.thumbnailUrl).toBeUndefined();
  });

  it('draws an association post under its logo, and an anonymous one under no face', () => {
    const asso = postSearchHit(
      {
        ...base,
        authorId: 'u-1',
        association: { id: 'a-1', name: 'BDE', slug: 'bde', logoUrl: null },
      },
      'gala'
    );
    expect(asso.title).toBe('BDE');
    expect(asso.avatarUserId).toBeUndefined();
    expect(asso.imageUrl).toBeNull();
    expect(asso.imageId).toBe('a-1');
    const anonymous = postSearchHit({ ...base, authorId: 'u-1', anonymous: true }, 'gala');
    expect(anonymous.title).toBe(m.post_anonymous_label());
    expect(anonymous.avatarUserId).toBeUndefined();
    expect(anonymous.imageUrl).toBeUndefined();
  });
});

describe('Commentaires', () => {
  const row = (over: Partial<CommentSearchHit>): CommentSearchHit => ({
    postId: 'p-1',
    commentId: 'c-1',
    text: 'Merci pour le gala, super soiree !',
    createdAt: '2026-12-01T10:00:00.000Z',
    ...over,
  });

  it('sends the words to the server, and draws each answer as a row opening its post at the comment', async () => {
    const searchComments = vi.fn(async () => [row({}), row({ commentId: 'c/2', postId: 'p 2' })]);
    const p = commentsProvider({ searchComments });
    expect(p.section).toBe('comments');
    expect(p.source).toBe('server');
    const answer = await p.search({ query: '  gala ', limit: 3 });
    expect(searchComments).toHaveBeenCalledWith('gala', { limit: 3 });
    expect(answer.hits.map((h) => h.key)).toEqual(['comment/p-1/c-1', 'comment/p 2/c/2']);
    expect(answer.hits[0].href).toBe('/posts/p-1?comment=c-1');
    expect(answer.hits[1].href).toBe('/posts/p%202?comment=c%2F2');
    expect(answer.hits[0].title).toBe(m.search_comment_title());
    expect(answer.hits[0].snippet?.text).toContain('gala');
    expect(answer.hits[0].snippet?.ranges.length).toBeGreaterThan(0);
    // The server counts nothing: the answer claims no total.
    expect(answer.total).toBeUndefined();
  });

  it('draws no face: the server names no writer and the row asks for none', async () => {
    const p = commentsProvider({ searchComments: async () => [row({})] });
    const [hit] = (await p.search({ query: 'gala', limit: 3 })).hits;
    expect(hit.avatarUserId).toBeUndefined();
    expect(hit.imageUrl).toBeUndefined();
  });

  it('throws on a failure, never an empty list', async () => {
    const p = commentsProvider({
      searchComments: async () => {
        throw new Error('down');
      },
    });
    await expect(p.search({ query: 'gala', limit: 3 })).rejects.toThrow('down');
  });
});

describe('Salles', () => {
  const space = (id: string, name: string, associationName: string | null = null): ListedSpace =>
    ({
      id,
      name,
      description: null,
      associationId: null,
      associationName,
      timeZone: 'Europe/Paris',
      resourceCount: 1,
      poster: null,
    }) as ListedSpace;

  it('matches the name and the association on the device, best match first, and opens the booker page', async () => {
    const spaces = vi.fn(async () => [
      space('s-1', 'Salle de reunion', 'BDE'),
      space('s-2', 'Studio de musique', 'Club Zik'),
      space('s-3', 'Reunion de salle'),
    ]);
    const p = roomsProvider({ spaces });
    expect(p.section).toBe('rooms');
    expect(p.source).toBe('list');
    const answer = await p.search({ query: 'salle', limit: 3 });
    expect(answer.hits.map((h) => h.key)).toEqual(['s-1', 's-3']);
    expect(answer.hits[0].href).toBe('/bookings/spaces/s-1');
    expect(answer.hits[0].subtitle).toBe('BDE');
    expect(answer.total).toBe(2);
    const byAssociation = await p.search({ query: 'zik', limit: 3 });
    expect(byAssociation.hits.map((h) => h.key)).toEqual(['s-2']);
  });

  it('answers the whole list ranked but only `limit` rows', async () => {
    const p = roomsProvider({
      spaces: async () => ['a', 'b', 'c', 'd'].map((x) => space(x, `Salle ${x}`)),
    });
    const answer = await p.search({ query: 'salle', limit: 3 });
    expect(answer.hits).toHaveLength(3);
    expect(answer.total).toBe(4);
  });
});
