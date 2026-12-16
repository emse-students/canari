import { describe, expect, it } from 'vitest';
import { emptyMessage } from './mailCompose';
import type { OutgoingMessage } from './mailTypes';
import {
  actionRequest,
  authRequest,
  autoCompleteRequest,
  conversationConstraint,
  createFolderRequest,
  endSessionRequest,
  getConvRequest,
  getFolderRequest,
  getInfoRequest,
  getMsgRequest,
  saveDraftRequest,
  parenthesesBalanced,
  quoteSearchValue,
  searchQuery,
  searchRequest,
  sendMsgRequest,
  sendRawMsgRequest,
  ownDraftParts,
} from './zimbraRequests';

/** The headers a read asks for: the reaction target, and what forbids sending one. */
const REACTION_HEADERS = [
  { n: 'In-Reply-To' },
  { n: 'References' },
  { n: 'X-MS-Reactions' },
  { n: 'List-Id' },
  { n: 'Precedence' },
  { n: 'List-Unsubscribe' },
  { n: 'List-Post' },
  { n: 'Auto-Submitted' },
];

/** Every SOAP request the client sends, in the shape measured on partage.emse.fr. */

describe('a reaction is sent as uploaded raw MIME', () => {
  it('SendMsg names the upload (aid), the reply origin and the send id, and carries no mp', () => {
    const message = { ...emptyMessage(), suid: 'u-1' } as OutgoingMessage;
    expect(sendRawMsgRequest(message, 'up-9')).toEqual({
      SendMsgRequest: { _jsns: 'urn:zimbraMail', suid: 'u-1', m: { aid: 'up-9' } },
    });
    const reply = {
      ...message,
      origin: { kind: 'reply', messageId: '12', messageIdHeader: '<a@b>' },
    };
    expect(sendRawMsgRequest(reply as OutgoingMessage, 'up-9')).toEqual({
      SendMsgRequest: {
        _jsns: 'urn:zimbraMail',
        suid: 'u-1',
        m: { aid: 'up-9', origid: '12', rt: 'r' },
      },
    });
  });
});

describe('session requests', () => {
  it('AuthRequest names the account by name and carries the password', () => {
    expect(authRequest('a@emse.fr', 'pw')).toEqual({
      AuthRequest: {
        _jsns: 'urn:zimbraAccount',
        account: { by: 'name', _content: 'a@emse.fr' },
        password: { _content: 'pw' },
      },
    });
  });

  it('EndSession, GetInfo and GetFolder', () => {
    expect(endSessionRequest()).toEqual({
      EndSessionRequest: { _jsns: 'urn:zimbraAccount', logoff: '1' },
    });
    expect(getInfoRequest()).toEqual({
      GetInfoRequest: { _jsns: 'urn:zimbraAccount', sections: 'mbox,attrs' },
    });
    expect(getFolderRequest()).toEqual({ GetFolderRequest: { _jsns: 'urn:zimbraMail' } });
  });

  it('CreateFolder makes a mail folder at the root, and returns the existing one (fie)', () => {
    expect(createFolderRequest('Archives')).toEqual({
      CreateFolderRequest: {
        _jsns: 'urn:zimbraMail',
        folder: { name: 'Archives', l: '1', view: 'message', fie: 1 },
      },
    });
    expect(createFolderRequest('Clubs', '300')).toMatchObject({
      CreateFolderRequest: { folder: { l: '300' } },
    });
  });
});

describe('search', () => {
  it('lists a folder by id, the reader query in parentheses', () => {
    expect(searchQuery({ folderId: '2', query: '' })).toBe('inid:"2"');
    expect(searchQuery({ folderId: '2', query: ' from:bob or exam ' })).toBe(
      'inid:"2" (from:bob or exam)'
    );
    expect(searchQuery({ folderId: null, query: 'exam' })).toBe('(exam)');
    expect(searchQuery({ folderId: null, query: '' })).toBe('is:anywhere');
    expect(searchQuery({ folderId: '2"x', query: '' })).toBe('inid:"2\\"x"');
  });

  it('a query whose parentheses do not balance is refused, it cannot escape the folder (M7)', () => {
    for (const query of ['exam) or (in:sent', 'exam)', '(exam', '"open']) {
      expect(() => searchQuery({ folderId: '2', query })).toThrow(
        expect.objectContaining({ name: 'MailError', kind: 'invalid_query' })
      );
    }
    expect(searchQuery({ folderId: '2', query: 'subject:"a ) b"' })).toBe(
      'inid:"2" (subject:"a ) b")'
    );
    expect(parenthesesBalanced('(a (b)) "x\\")"')).toBe(true);
  });

  it('quoteSearchValue cannot be closed by the value it quotes (M7)', () => {
    expect(quoteSearchValue('plain')).toBe('"plain"');
    expect(quoteSearchValue('a"b')).toBe('"a\\"b"');
    expect(quoteSearchValue('a\\')).toBe('"a\\\\"');
    const query = `subject:${quoteSearchValue('x") or (in:sent')}`;
    expect(parenthesesBalanced(query)).toBe(true);
    expect(searchQuery({ folderId: '2', query })).toBe(`inid:"2" (${query})`);
  });

  it('SearchRequest pages newest first, by conversation or by message', () => {
    expect(
      searchRequest('conversation', { folderId: '2', query: '', offset: 50, limit: 25 })
    ).toEqual({
      SearchRequest: {
        _jsns: 'urn:zimbraMail',
        query: 'inid:"2"',
        types: 'conversation',
        sortBy: 'dateDesc',
        offset: 50,
        limit: 25,
      },
    });
    expect(
      (
        searchRequest('message', { folderId: '6', query: '', offset: 0, limit: 10 })
          .SearchRequest as {
          types: string;
        }
      ).types
    ).toBe('message');
  });

  it('GetConv fetches every message, GetMsg one, both with their HTML', () => {
    expect(getConvRequest('-12')).toEqual({
      GetConvRequest: {
        _jsns: 'urn:zimbraMail',
        c: {
          id: '-12',
          fetch: 'all',
          html: 1,
          header: REACTION_HEADERS,
        },
      },
    });
    expect(getMsgRequest('12')).toEqual({
      GetMsgRequest: {
        _jsns: 'urn:zimbraMail',
        m: { id: '12', html: 1, header: REACTION_HEADERS },
      },
    });
  });

  it('AutoComplete includes the directory', () => {
    expect(autoCompleteRequest('ada')).toEqual({
      AutoCompleteRequest: { _jsns: 'urn:zimbraMail', name: 'ada', includeGal: 1 },
    });
  });
});

describe('actions', () => {
  it('one MsgAction for many ids, each op mapped', () => {
    const ops = {
      read: 'read',
      unread: '!read',
      flag: 'flag',
      unflag: '!flag',
      trash: 'trash',
      spam: 'spam',
      not_spam: '!spam',
      delete: 'delete',
    } as const;
    for (const [op, zimbra] of Object.entries(ops)) {
      expect(actionRequest('message', op as keyof typeof ops, ['1', '2', '3'])).toEqual({
        MsgActionRequest: { _jsns: 'urn:zimbraMail', action: { op: zimbra, id: '1,2,3' } },
      });
    }
  });

  it('a move names its folder; a conversation action carries its target constraint', () => {
    expect(
      actionRequest('conversation', 'move', ['-1', '7'], { folderId: '257', constraint: '-tjsd' })
    ).toEqual({
      ConvActionRequest: {
        _jsns: 'urn:zimbraMail',
        action: { op: 'move', id: '-1,7', l: '257', tcon: '-tjsd' },
      },
    });
    // A message action has no constraint, whatever is passed.
    expect(actionRequest('message', 'trash', ['1'], { constraint: '-t' })).toEqual({
      MsgActionRequest: { _jsns: 'urn:zimbraMail', action: { op: 'trash', id: '1' } },
    });
  });

  it('the constraint leaves trash, junk, sent and drafts alone, except the folder listed', () => {
    expect(conversationConstraint('inbox')).toBe('-tjsd');
    expect(conversationConstraint(null)).toBe('-tjsd');
    expect(conversationConstraint('trash')).toBe('-jsd');
    expect(conversationConstraint('sent')).toBe('-tjd');
  });
});

describe('SendMsg and SaveDraft', () => {
  const base: OutgoingMessage = {
    ...emptyMessage(),
    to: [{ address: 'a@emse.fr', name: 'Ada' }],
    cc: [{ address: 'b@emse.fr', name: null }],
    bcc: [{ address: 'c@emse.fr', name: null }],
    subject: 'Hello é',
    text: 'body',
  };

  it('a plain message: recipients by type, the subject, one text part', () => {
    expect(sendMsgRequest(base)).toEqual({
      SendMsgRequest: {
        _jsns: 'urn:zimbraMail',
        suid: base.suid,
        m: {
          e: [
            { t: 't', a: 'a@emse.fr', p: 'Ada' },
            { t: 'c', a: 'b@emse.fr' },
            { t: 'b', a: 'c@emse.fr' },
          ],
          su: { _content: 'Hello é' },
          mp: [{ ct: 'text/plain', content: { _content: 'body' } }],
        },
      },
    });
  });

  it('HTML goes beside the text, as multipart/alternative', () => {
    const m = (
      sendMsgRequest({ ...base, html: '<p>body</p>' }).SendMsgRequest as { m: { mp: unknown } }
    ).m;
    expect(m.mp).toEqual([
      {
        ct: 'multipart/alternative',
        mp: [
          { ct: 'text/plain', content: { _content: 'body' } },
          { ct: 'text/html', content: { _content: '<p>body</p>' } },
        ],
      },
    ]);
  });

  it('a reply with uploads, forwarded parts and its draft', () => {
    const message: OutgoingMessage = {
      ...base,
      attachments: [
        { uploadId: 'u1', filename: 'a', contentType: 'x/y', size: 1 },
        { uploadId: 'u2', filename: 'b', contentType: 'x/y', size: 1 },
      ],
      forwardedParts: [{ messageId: '40', part: '2' }],
      origin: { kind: 'reply', messageId: '40', messageIdHeader: '<abc@x>' },
      draftId: '99',
    };
    const sent = (sendMsgRequest(message).SendMsgRequest as { m: Record<string, unknown> }).m;
    expect(sent.attach).toEqual({ aid: 'u1,u2', mp: [{ mid: '40', part: '2' }] });
    expect(sent.origid).toBe('40');
    expect(sent.rt).toBe('r');
    expect(sent.irt).toEqual({ _content: '<abc@x>' });
    expect(sent.did).toBe('99');
    expect(sent.id).toBeUndefined();

    const saved = (saveDraftRequest(message).SaveDraftRequest as { m: Record<string, unknown> }).m;
    expect(saved.id).toBe('99');
    expect(saved.did).toBeUndefined();
    const forward = sendMsgRequest({
      ...message,
      origin: { kind: 'forward', messageId: '40', messageIdHeader: null },
    }).SendMsgRequest as { m: Record<string, unknown> };
    expect(forward.m.rt).toBe('w');
    expect(forward.m.irt).toBeUndefined();
  });
});

describe('folderReadRequest', () => {
  it('marks a whole folder read in one FolderAction', async () => {
    const { folderReadRequest } = await import('./zimbraRequests');
    expect(folderReadRequest('2')).toEqual({
      FolderActionRequest: { _jsns: 'urn:zimbraMail', action: { op: 'read', id: '2' } },
    });
  });
});

describe('folderEmptyRequest', () => {
  it('empties a whole folder (subfolders too) in one FolderAction', async () => {
    const { folderEmptyRequest } = await import('./zimbraRequests');
    expect(folderEmptyRequest('3')).toEqual({
      FolderActionRequest: {
        _jsns: 'urn:zimbraMail',
        action: { op: 'empty', id: '3', recursive: true },
      },
    });
  });
});

describe('the parts of a resumed draft survive a save that replaces its id', () => {
  const held = { ...emptyMessage(), forwardedParts: [{ messageId: '@draft', part: '2' }] };

  it('names the draft by its CURRENT id, whatever id it had when the parts were taken', () => {
    const first = saveDraftRequest({ ...held, draftId: '77' }).SaveDraftRequest as {
      m: { attach: { mp: unknown } };
    };
    expect(first.m.attach.mp).toEqual([{ mid: '77', part: '2' }]);
    // The same message after the server re-id'd the draft: no part was rewritten.
    const second = saveDraftRequest({ ...held, draftId: '78' }).SaveDraftRequest as {
      m: { attach: { mp: unknown } };
    };
    expect(second.m.attach.mp).toEqual([{ mid: '78', part: '2' }]);
  });

  it('leaves the parts of another message alone and drops one with no draft to name', () => {
    const mixed = {
      ...emptyMessage(),
      forwardedParts: [{ messageId: '40', part: '3' }, ...held.forwardedParts],
    };
    expect(ownDraftParts({ ...mixed, draftId: '78' })).toEqual([
      { messageId: '40', part: '3' },
      { messageId: '78', part: '2' },
    ]);
    expect(ownDraftParts({ ...mixed, draftId: null })).toEqual([{ messageId: '40', part: '3' }]);
  });
});
