import { describe, expect, it, vi } from 'vitest';
import { MailError } from './mailErrors';
import { headersProven, resetHeaderProof } from './mailHeaderProof.svelte';
import {
  flattenFolders,
  parseAuth,
  parseAutoComplete,
  parseConversation,
  parseConversationPage,
  parseCreatedFolder,
  parseFlags,
  parseFolders,
  parseInfo,
  parseMailbox,
  parseMessage,
  parseMessagePage,
  parseUploadAnswer,
  parseWrittenMessageId,
} from './zimbraParse';

/** Zimbra's answers (shapes as partage.emse.fr sends them), read into the domain types. */

describe('session answers', () => {
  it('AuthResponse: the token, as an array or an object', () => {
    expect(parseAuth({ AuthResponse: { authToken: [{ _content: 't' }], lifetime: 1 } })).toEqual({
      token: 't',
    });
    expect(parseAuth({ AuthResponse: { authToken: { _content: 't2' } } })).toEqual({ token: 't2' });
  });

  it('an answer without what the call is for is a typed server failure', () => {
    expect(() => parseAuth({ AuthResponse: {} })).toThrow(MailError);
    expect(() => parseAuth({})).toThrow(MailError);
    try {
      parseInfo({ GetInfoResponse: {} });
    } catch (err) {
      expect(err).toMatchObject({ kind: 'server' });
    }
  });

  it('GetInfoResponse: the canonical address and the display name', () => {
    expect(
      parseInfo({
        GetInfoResponse: { name: 'a@emse.fr', attrs: { _attrs: { displayName: 'A' } } },
      })
    ).toEqual({ address: 'a@emse.fr', displayName: 'A', aliases: [] });
    expect(
      parseInfo({
        GetInfoResponse: { name: 'a@emse.fr', attrs: { _attrs: { zimbraMailAlias: 'b@emse.fr' } } },
      }).aliases
    ).toEqual(['b@emse.fr']);
    expect(
      parseInfo({
        GetInfoResponse: {
          name: 'a@emse.fr',
          attrs: { _attrs: { zimbraMailAlias: ['b@emse.fr', 'c@emse.fr'] } },
        },
      }).aliases
    ).toEqual(['b@emse.fr', 'c@emse.fr']);
    expect(parseInfo({ GetInfoResponse: { name: 'a@emse.fr' } }).displayName).toBeNull();
  });
});

describe('parseFolders', () => {
  const answer = {
    GetFolderResponse: {
      folder: [
        {
          id: '1',
          name: 'USER_ROOT',
          folder: [
            {
              id: '2',
              name: 'Inbox',
              absFolderPath: '/Inbox',
              n: 40,
              u: 3,
              view: 'message',
              folder: [{ id: '300', name: 'School', absFolderPath: '/Inbox/School', n: 2 }],
            },
            { id: '5', name: 'Sent', absFolderPath: '/Sent', n: 10, view: 'message' },
            { id: '10', name: 'Calendar', view: 'appointment', n: 4 },
            { id: '7', name: 'Contacts', view: 'contact' },
            { id: '3', name: 'Trash', absFolderPath: '/Trash' },
          ],
        },
      ],
    },
  };

  it('keeps mail folders, with roles, counts (u absent is 0) and children', () => {
    const folders = parseFolders(answer);
    expect(folders.map((f) => f.id)).toEqual(['2', '5', '3']);
    expect(folders[0]).toMatchObject({ role: 'inbox', total: 40, unread: 3, parentId: null });
    expect(folders[0].children[0]).toMatchObject({
      id: '300',
      path: '/Inbox/School',
      parentId: '2',
      role: null,
      unread: 0,
    });
    expect(folders[2]).toMatchObject({ role: 'trash', total: 0, unread: 0 });
    expect(flattenFolders(folders).map((f) => f.id)).toEqual(['2', '300', '5', '3']);
  });
});

describe('parseCreatedFolder', () => {
  it('a folder made under the root is root-level (parentId null, as parseFolders gives it)', () => {
    const folder = parseCreatedFolder({
      CreateFolderResponse: {
        folder: [
          { id: '412', name: 'Archives', l: '1', absFolderPath: '/Archives', view: 'message' },
        ],
      },
    });
    expect(folder).toMatchObject({ id: '412', name: 'Archives', parentId: null, role: null });
  });

  it('a folder made under another keeps that parent', () => {
    const folder = parseCreatedFolder({
      CreateFolderResponse: { folder: [{ id: '413', name: 'Clubs', l: '300' }] },
    });
    expect(folder.parentId).toBe('300');
  });

  it('an answer with no folder is a typed server failure', () => {
    expect(() => parseCreatedFolder({ CreateFolderResponse: {} })).toThrow(MailError);
  });
});

describe('lists', () => {
  it('parseFlags reads every letter it knows', () => {
    expect(parseFlags('ufarwd')).toEqual({
      unread: true,
      flagged: true,
      attachment: true,
      replied: true,
      forwarded: true,
      draft: true,
    });
    expect(parseFlags(undefined).unread).toBe(false);
  });

  it('a conversation page, with its senders and whether more follow', () => {
    const page = parseConversationPage(
      {
        SearchResponse: {
          more: true,
          c: [
            {
              id: '-5',
              su: 'Exam',
              fr: 'The exam is...',
              d: 1700000000000,
              n: 3,
              u: 1,
              f: 'ua',
              e: [
                { t: 'f', a: 'prof@emse.fr', p: 'Prof' },
                { t: 'f', a: 'me@etu.emse.fr' },
              ],
            },
          ],
        },
      },
      50
    );
    expect(page).toEqual({
      offset: 50,
      hasMore: true,
      items: [
        {
          id: '-5',
          subject: 'Exam',
          fragment: 'The exam is...',
          date: 1700000000000,
          messageCount: 3,
          unreadCount: 1,
          senders: [
            { address: 'prof@emse.fr', name: 'Prof' },
            { address: 'me@etu.emse.fr', name: null },
          ],
          recipients: [],
          flags: parseFlags('ua'),
        },
      ],
    });
    expect(parseConversationPage({ SearchResponse: {} }, 0)).toEqual({
      items: [],
      offset: 0,
      hasMore: false,
    });
  });

  it("a row is dated and sorted by its newest RECEIVED message, never the account's own", () => {
    const page = parseConversationPage(
      {
        SearchResponse: {
          c: [
            // Answered last by the account: its Sent hit (300) must not date or bump the row.
            {
              id: 'a',
              d: 300,
              m: [
                { id: '1', l: '2', d: 100 },
                { id: '2', l: '5', d: 300 },
              ],
            },
            { id: 'b', d: 200, m: [{ id: '3', l: '2', sf: '200' }] },
            // Every hit is the account's own (a Sent list): the own date stands.
            { id: 'c', d: 50, m: [{ id: '4', l: '5', d: 50 }] },
            // No hits carrying a date: the conversation's own date.
            { id: 'd', d: 400 },
          ],
        },
      },
      0
    );
    expect(page.items.map((c) => [c.id, c.date])).toEqual([
      ['d', 400],
      ['b', 200],
      ['a', 100],
      ['c', 50],
    ]);
  });

  it('a row ignores Trash and Junk hits like the thread, and warns once when hits carry nothing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const page = parseConversationPage(
      {
        SearchResponse: {
          c: [
            {
              id: 'a',
              d: 900,
              m: [
                { id: '1', l: '2', d: 100 },
                { id: '2', l: '3', d: 500 },
                { id: '3', l: '4', d: 700 },
              ],
            },
            { id: 'b', d: 50, m: [{ id: '4' }] },
            { id: 'c', d: 40, m: [{ id: '5' }] },
          ],
        },
      },
      0
    );
    expect(page.items.map((c) => [c.id, c.date])).toEqual([
      ['a', 100],
      ['b', 50],
      ['c', 40],
    ]);
    const fallbackWarns = warn.mock.calls.filter((call) =>
      String(call[0]).includes('no folder or date')
    );
    expect(fallbackWarns.length).toBeLessThanOrEqual(1);
    warn.mockRestore();
  });

  it('a message page', () => {
    const page = parseMessagePage(
      {
        SearchResponse: {
          m: [
            {
              id: '9',
              cid: '-9',
              l: '6',
              su: 'Draft',
              d: 5,
              f: 'd',
              e: [{ t: 't', a: 'x@emse.fr' }],
            },
          ],
        },
      },
      0
    );
    expect(page.items[0]).toMatchObject({
      id: '9',
      conversationId: '-9',
      folderId: '6',
      from: null,
      to: [{ address: 'x@emse.fr', name: null }],
      flags: { draft: true },
    });
  });
});

describe('messages', () => {
  const raw = {
    id: '40',
    cid: '-40',
    l: '2',
    d: 1000,
    su: 'Hi',
    fr: 'frag',
    f: 'a',
    mid: '<abc@x>',
    e: [
      { t: 'f', a: 'from@emse.fr', p: 'From' },
      { t: 't', a: 'to@emse.fr' },
      { t: 'c', a: 'cc@emse.fr' },
      { t: 'r', a: 'reply@emse.fr' },
    ],
    mp: [
      {
        part: 'TEXT',
        ct: 'multipart/mixed',
        mp: [
          {
            part: '1',
            ct: 'multipart/alternative',
            mp: [
              { part: '1.1', ct: 'text/plain', s: 4, content: 'text' },
              { part: '1.2', ct: 'text/html', s: 11, body: true, content: '<p>html</p>' },
            ],
          },
          { part: '2', ct: 'application/pdf', s: 1234, cd: 'attachment', filename: 'cours.pdf' },
          { part: '3', ct: 'image/png', s: 99, cd: 'inline', filename: 'logo.png', ci: '<logo@x>' },
        ],
      },
    ],
  };

  it('GetMsg: an RFC 9078 reaction part is read apart from the body, with the In-Reply-To header', () => {
    const reaction = {
      id: '41',
      f: '2',
      mid: '<r1@example.org>',
      header: [{ n: 'In-Reply-To', _content: '<abc@example.com>' }],
      mp: [
        {
          part: 'TEXT',
          ct: 'multipart/mixed',
          mp: [
            { part: '1', ct: 'text/plain', cd: 'reaction', content: '\u{1F44D}\r\n' },
            { part: '2', ct: 'text/plain', body: true, content: 'Ada reacted with a thumbs up' },
          ],
        },
      ],
    };
    const message = parseMessage({ GetMsgResponse: { m: [reaction] } });
    expect(message.inReplyTo).toBe('<abc@example.com>');
    expect(message.reactionPart).toEqual({ emojis: ['\u{1F44D}'], placed: true });
    expect(message.text).toBe('Ada reacted with a thumbs up');
    expect(message.attachments).toEqual([]);
  });

  it('proves the headers are honoured only when a read returns one (fail closed otherwise)', () => {
    resetHeaderProof();
    parseMessage({
      GetMsgResponse: {
        m: [
          {
            id: '4',
            f: '2',
            mid: '<q@x>',
            mp: [{ part: '1', ct: 'text/plain', body: true, content: 'x' }],
          },
        ],
      },
    });
    expect(headersProven()).toBe(false);
    parseMessage({
      GetMsgResponse: {
        m: [
          {
            id: '5',
            f: '2',
            mid: '<p@x>',
            header: [{ n: 'In-Reply-To', _content: '<a@x>' }],
            mp: [{ part: '1', ct: 'text/plain', body: true, content: 'x' }],
          },
        ],
      },
    });
    expect(headersProven()).toBe(true);
    resetHeaderProof();
  });

  it('GetMsg: X-MS-Reactions and List-Id are read when the read asked for them', () => {
    const plain = parseMessage({
      GetMsgResponse: {
        m: [
          {
            id: '5',
            f: '2',
            mid: '<p@example.com>',
            header: [
              { n: 'X-MS-Reactions', _content: 'disallow' },
              { n: 'List-Id', _content: '<list.example.com>' },
              { n: 'References', _content: '<a@x> <b@x>' },
              { n: 'Precedence', _content: 'bulk' },
              { n: 'List-Unsubscribe', _content: '<mailto:u@example.com>' },
              { n: 'List-Post', _content: '<mailto:l@example.com>' },
              { n: 'Auto-Submitted', _content: 'auto-generated' },
            ],
            mp: [{ part: '1', ct: 'text/plain', body: true, content: 'x' }],
          },
        ],
      },
    });
    expect(plain.reactionsPolicy).toBe('disallow');
    expect(plain.listId).toBe('<list.example.com>');
    expect(plain.references).toBe('<a@x> <b@x>');
    expect(plain.precedence).toBe('bulk');
    expect(plain.listUnsubscribe).toBe('<mailto:u@example.com>');
    expect(plain.listPost).toBe('<mailto:l@example.com>');
    expect(plain.autoSubmitted).toBe('auto-generated');
    const none = parseMessage({
      GetMsgResponse: {
        m: [{ id: '6', f: '2', mp: [{ part: '1', ct: 'text/plain', content: 'x' }] }],
      },
    });
    expect(none.reactionsPolicy).toBeNull();
    expect(none.listId).toBeNull();
    expect(none.precedence).toBeNull();
    expect(none.autoSubmitted).toBeNull();
  });

  it('GetMsg: a reaction part that is not the first of the outermost multipart is not placed', () => {
    const second = {
      id: '44',
      f: '2',
      mp: [
        {
          part: 'TEXT',
          ct: 'multipart/mixed',
          mp: [
            { part: '1', ct: 'text/plain', body: true, content: 'Contract attached' },
            { part: '2', ct: 'text/plain', cd: 'reaction', content: '\u{1F44D}\r\n' },
          ],
        },
      ],
    };
    expect(parseMessage({ GetMsgResponse: { m: [second] } }).reactionPart?.placed).toBe(false);
  });

  it('GetMsg: a reaction part sent without its content has no emoji, a plain mail has no part', () => {
    const bare = {
      id: '42',
      f: '2',
      mp: [{ part: '1', ct: 'text/plain', cd: 'reaction' }],
    };
    expect(parseMessage({ GetMsgResponse: { m: [bare] } }).reactionPart).toEqual({
      emojis: [],
      placed: true,
    });
    const plain = {
      id: '43',
      f: '2',
      mp: [{ part: '1', ct: 'text/plain', body: true, content: 'hi' }],
    };
    const message = parseMessage({ GetMsgResponse: { m: [plain] } });
    expect(message.reactionPart).toBeNull();
    expect(message.inReplyTo).toBeNull();
  });

  it('GetMsg: addresses by type, the bodies, the attachments and inline images', () => {
    const message = parseMessage({ GetMsgResponse: { m: [raw] } });
    expect(message).toMatchObject({
      id: '40',
      conversationId: '-40',
      folderId: '2',
      from: { address: 'from@emse.fr', name: 'From' },
      to: [{ address: 'to@emse.fr', name: null }],
      cc: [{ address: 'cc@emse.fr', name: null }],
      replyTo: [{ address: 'reply@emse.fr', name: null }],
      messageIdHeader: '<abc@x>',
      html: '<p>html</p>',
      text: 'text',
    });
    expect(message.attachments).toEqual([
      {
        messageId: '40',
        part: '2',
        filename: 'cours.pdf',
        contentType: 'application/pdf',
        size: 1234,
        contentId: null,
        inline: false,
      },
      {
        messageId: '40',
        part: '3',
        filename: 'logo.png',
        contentType: 'image/png',
        size: 99,
        contentId: 'logo@x',
        inline: true,
      },
    ]);
  });

  it('GetConv: the messages newest first', () => {
    const conversation = parseConversation({
      GetConvResponse: {
        c: [{ id: '-40', su: 'Hi', m: [{ ...raw, id: '41', d: 2000 }, raw] }],
      },
    });
    expect(conversation.id).toBe('-40');
    expect(conversation.messages.map((m) => m.id)).toEqual(['41', '40']);
  });

  it('SendMsg / SaveDraft: the id written, or a typed failure', () => {
    expect(
      parseWrittenMessageId({ SendMsgResponse: { m: [{ id: '77' }] } }, 'SendMsgResponse')
    ).toBe('77');
    expect(() => parseWrittenMessageId({ SaveDraftResponse: {} }, 'SaveDraftResponse')).toThrow(
      MailError
    );
  });
});

describe('directory and uploads', () => {
  it('parseMailbox reads the three forms the autocomplete writes', () => {
    expect(parseMailbox('"Lovelace, Ada" <ada@emse.fr>')).toEqual({
      address: 'ada@emse.fr',
      name: 'Lovelace, Ada',
    });
    expect(parseMailbox('Ada <ada@emse.fr>')).toEqual({ address: 'ada@emse.fr', name: 'Ada' });
    expect(parseMailbox('ada@emse.fr')).toEqual({ address: 'ada@emse.fr', name: null });
    expect(parseMailbox('not an address')).toBeNull();
  });

  it('AutoComplete: one suggestion per address, by source', () => {
    expect(
      parseAutoComplete({
        AutoCompleteResponse: {
          match: [
            { email: '"Ada" <ada@emse.fr>', type: 'gal' },
            { email: 'bob@etu.emse.fr', type: 'rankingTable' },
            { email: 'Carol <carol@x.fr>', type: 'contact' },
            { type: 'gal' },
          ],
        },
      })
    ).toEqual([
      { address: 'ada@emse.fr', name: 'Ada', source: 'directory' },
      { address: 'bob@etu.emse.fr', name: null, source: 'recent' },
      { address: 'carol@x.fr', name: 'Carol', source: 'contact' },
    ]);
  });

  it("the upload servlet's raw,extended answer", () => {
    expect(
      parseUploadAnswer(
        `200,'null',[{"aid":"a1:b2","ct":"application/pdf","filename":"c.pdf","s":12}]`
      )
    ).toEqual({
      status: 200,
      uploads: [{ uploadId: 'a1:b2', filename: 'c.pdf', contentType: 'application/pdf', size: 12 }],
    });
    expect(parseUploadAnswer(`413,'null'`)).toEqual({ status: 413, uploads: [] });
    expect(() => parseUploadAnswer('<html>')).toThrow(MailError);
    expect(() => parseUploadAnswer(`200,'null',not json`)).toThrow(MailError);
  });

  it('an upload the server named nothing carries a null name, never an empty one', () => {
    const answer = parseUploadAnswer(`200,'null',[{"aid":"a1:b2","ct":"text/plain","s":3}]`);
    expect(answer.uploads[0].filename).toBeNull();
  });
});

describe('a draft as the server lists and returns it', () => {
  it('a conversation row carries its To: recipients apart from its senders', () => {
    const page = parseConversationPage(
      {
        SearchResponse: {
          c: [
            {
              id: '-9',
              su: 'PO10342356',
              e: [
                { t: 't', a: 'bob@etu.emse.fr', p: 'Bob' },
                { t: 'c', a: 'cc@etu.emse.fr' },
              ],
            },
          ],
        },
      },
      0
    );
    expect(page.items[0].senders).toEqual([]);
    expect(page.items[0].recipients).toEqual([{ address: 'bob@etu.emse.fr', name: 'Bob' }]);
  });

  it('GetMsg of a draft: Bcc, and what it answers (origid, rt)', () => {
    const answer = (rt: string) =>
      parseMessage({
        GetMsgResponse: {
          m: [
            {
              id: '77',
              l: '6',
              origid: '12',
              rt,
              e: [{ t: 'b', a: 'hidden@etu.emse.fr' }],
              mp: [{ part: '1', ct: 'text/plain', body: true, content: 'hi' }],
            },
          ],
        },
      });
    expect(answer('r').bcc).toEqual([{ address: 'hidden@etu.emse.fr', name: null }]);
    expect(answer('r').draftOrigin).toEqual({ kind: 'reply', messageId: '12' });
    expect(answer('w').draftOrigin).toEqual({ kind: 'forward', messageId: '12' });
    expect(answer('x').draftOrigin).toBeNull();
  });
});
