// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_KEY, accountLocalStorageKeysIn } from '$lib/utils/accountLocalKeys';
import { clearLocalDrafts } from '$lib/utils/localDraftErase';
import { emptyMessage } from './mailCompose';
import { MailError } from './mailErrors';
import { mailCopyFor, mailLocalCopyKeys } from './mailLocalCopy';
import { eraseMailLocalData } from './mailLocalData';
import { mailDraftStoreFor, takenBackSlot } from './mailLocalDraft';
import {
  MailOutbox,
  mailOutboxKeys,
  resealMailOutbox,
  retakenMessage,
  type OutboxEvent,
} from './mailOutbox.svelte';
import { owedMailSendCountOnDevice } from './mailOutboxSlots';
import { recordSentReaction } from './mailSentReactions';
import type { MailActionOp, OutgoingMessage } from './mailTypes';

vi.mock('./mailWatchCursor', () => ({
  eraseNativeMailPassword: async () => {},
  forgetNativeMailWatch: async () => {},
}));

/**
 * WHAT IS OWED TO THE MAILBOX SURVIVES A KILL AND IS SENT ONCE (decision 14; principle 2). A "kill" is a
 * new `MailOutbox` over the same storage, with nothing of the old one's memory: only the device remains.
 * A second TAB is the same: another `MailOutbox` over the same storage, behind the same Web Lock.
 */

const KEY_A = btoa(String.fromCharCode(...new Uint8Array(32).fill(3)));
const KEY_B = btoa(String.fromCharCode(...new Uint8Array(32).fill(4)));
const USER = 'user-a';
const BOX = 'ada@etu.emse.fr';

function message(subject = 'Gala secret'): OutgoingMessage {
  return {
    ...emptyMessage(),
    to: [{ address: 'bde@etu.emse.fr', name: 'BDE' }],
    subject,
    text: 'Rendez-vous samedi.',
  };
}

/**
 * A mailbox server that keeps what it SENT, and answers a `suid` it already sent with the first send's
 * id instead of sending again - Zimbra's `SendMsg` contract the outbox's replay relies on.
 */
function fakeServer() {
  const delivered: OutgoingMessage[] = [];
  const seen = new Map<string, string>();
  const deliver = (m: OutgoingMessage) => {
    const known = seen.get(m.suid);
    if (known) return known;
    delivered.push(m);
    const id = `sent-${delivered.length}`;
    seen.set(m.suid, id);
    return id;
  };
  return {
    delivered,
    deliver,
    send: vi.fn(async (m: OutgoingMessage) => deliver(m)),
    act: vi.fn(
      async (_t: string, _op: MailActionOp, _ids: readonly string[], _o?: unknown) => undefined
    ),
  };
}

type Server = ReturnType<typeof fakeServer>;

function outbox(
  server: Pick<Server, 'send' | 'act'>,
  opts: {
    ready?: boolean;
    remembered?: boolean;
    key?: string | null;
    mailbox?: string;
    storage?: Storage;
    now?: () => number;
  } = {}
) {
  const { ready = true, remembered = true, key = KEY_A, mailbox = BOX, storage, now } = opts;
  const state = { ready, remembered, key };
  const box = new MailOutbox({
    userId: USER,
    deviceKey: () => state.key,
    api: server,
    drafts: (mb) => mailDraftStoreFor(USER, () => state.key, mb, storage),
    queueMailbox: () => (state.remembered ? mailbox : null),
    readyMailbox: () => (state.ready ? mailbox : null),
    notReadyCause: () => 'transport',
    storage,
    now,
  });
  return { box, state };
}

const transport = () => new MailError('transport', 'socket-closed');

/**
 * A `Storage` that refuses writes the way a browser does: past `limit` characters with a
 * `QuotaExceededError`, or every write with another error while `broken` is set.
 */
class TightStorage implements Storage {
  private readonly map = new Map<string, string>();
  broken = false;
  constructor(public limit = Infinity) {}
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
  setItem(k: string, v: string) {
    if (this.broken) throw new Error('storage unavailable');
    const used = [...this.map.entries()].reduce(
      (sum, [key, value]) => sum + (key === k ? 0 : value.length),
      0
    );
    if (used + v.length > this.limit) throw new DOMException('full', 'QuotaExceededError');
    this.map.set(k, v);
  }
}

/** A Web Lock manager shared by every "tab": one holder at a time, the others queued in order. */
function installSharedLocks() {
  let tail: Promise<unknown> = Promise.resolve();
  const locks = {
    request: (_name: string, run: () => Promise<unknown>) => {
      const turn = tail.then(run);
      tail = turn.catch(() => {});
      return turn;
    },
  };
  Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  Reflect.deleteProperty(navigator, 'locks');
});

describe('a send through the outbox', () => {
  it('is sent once when the network answers, and nothing stays owed', async () => {
    const server = fakeServer();
    const { box } = outbox(server);
    expect(await box.send(message())).toEqual({ kind: 'sent' });
    expect(server.delivered).toHaveLength(1);
    expect(mailOutboxKeys(USER)).toEqual([]);
    await box.drain();
    expect(server.send).toHaveBeenCalledOnce();
  });

  it('is kept SEALED while owed: no subject, body or address in storage', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(transport());
    const { box } = outbox(server);
    expect(await box.send(message())).toEqual({ kind: 'queued', cause: 'transport' });
    const keys = mailOutboxKeys(USER);
    expect(keys).toHaveLength(1);
    const raw = localStorage.getItem(keys[0])!;
    expect(raw).not.toContain('Gala');
    expect(raw).not.toContain('samedi');
    expect(raw).not.toContain('bde@');
  });

  it('an entry that no longer opens is PARKED: counted, never sent, never dropped unseen', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(transport());
    await outbox(server).box.send(message());
    const other = outbox(server, { key: KEY_B }).box;
    await other.refresh();
    await other.drain();
    expect(other.items).toEqual([]);
    expect(other.unreadable).toBe(1);
    expect(mailOutboxKeys(USER)).toHaveLength(1);
    expect(server.send).toHaveBeenCalledOnce();
    // The reader's choice, and only theirs.
    await other.discardUnreadable();
    expect(other.unreadable).toBe(0);
    expect(mailOutboxKeys(USER)).toEqual([]);
  });

  it('survives a kill while offline, and the next session sends it exactly once', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(transport());
    const before = outbox(server);
    const sent = message();
    expect(await before.box.send(sent)).toMatchObject({ kind: 'queued' });
    expect(server.delivered).toHaveLength(0);

    // Killed: a new page, the same device.
    const after = outbox(server);
    await after.box.drain();
    expect(server.delivered).toHaveLength(1);
    expect(server.delivered[0].suid).toBe(sent.suid);
    expect(mailOutboxKeys(USER)).toEqual([]);
    // Every later drain finds nothing owed.
    await after.box.drain();
    await outbox(server).box.drain();
    expect(server.delivered).toHaveLength(1);
  });

  it('killed DURING the call: the replay carries the same suid, and the server sends it once', async () => {
    const server = fakeServer();
    // The first call reaches the server (it sends) but its answer is never read: the page dies.
    let reached = false;
    server.send.mockImplementationOnce(async (m: OutgoingMessage) => {
      server.deliver(m);
      reached = true;
      return new Promise<string>(() => {});
    });
    const before = outbox(server);
    void before.box.send(message());
    await vi.waitFor(() => expect(reached).toBe(true));

    const after = outbox(server);
    await after.box.drain();
    expect(server.send).toHaveBeenCalledTimes(2);
    expect(server.send.mock.calls[1][0].suid).toBe(server.send.mock.calls[0][0].suid);
    expect(server.delivered).toHaveLength(1);
    expect(mailOutboxKeys(USER)).toEqual([]);
    // The replay of an attempt whose answer was never read is said, at the level that accuses.
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('replayed under the SAME suid')
    );
  });

  it('a failure that PROVES the call did not run takes the attempt back: no false warning', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(new MailError('not_sent', 'http-not_sent'));
    const { box } = outbox(server);
    expect(await box.send(message())).toEqual({ kind: 'queued', cause: 'not_sent' });
    await outbox(server).box.drain();
    expect(server.delivered).toHaveLength(1);
    expect(console.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('replayed under the SAME suid')
    );
  });

  it('two drains at once send it once', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(transport());
    const { box } = outbox(server);
    await box.send(message());
    await Promise.all([box.drain(), box.drain(), box.drain()]);
    expect(server.send).toHaveBeenCalledTimes(2); // the failed attempt, then ONE replay
    expect(server.delivered).toHaveLength(1);
  });

  it('TWO TABS draining at once call the server once, behind the shared Web Lock', async () => {
    installSharedLocks();
    const server = fakeServer();
    server.send.mockRejectedValueOnce(transport());
    await outbox(server).box.send(message());
    const tabA = outbox(server).box;
    const tabB = outbox(server).box;
    await Promise.all([tabA.drain(), tabB.drain(), tabA.drain(), tabB.drain()]);
    expect(server.send).toHaveBeenCalledTimes(2); // the failed attempt, then ONE replay
    expect(mailOutboxKeys(USER)).toEqual([]);
  });

  it('a send another tab answered while this one waited on the lock resolves sent, not queued', async () => {
    installSharedLocks();
    const server = fakeServer();
    const tabA = outbox(server).box;
    const tabB = outbox(server).box;
    // Tab B holds the lock; tab A's send is written and waits for it; B's drain sends it.
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    const bTurn = navigator.locks.request('canari-mail-outbox-user-a', async () => {
      await held;
      await (tabB as unknown as { drainOnce(): Promise<void> }).drainOnce();
    });
    const pending = tabA.send(message());
    await vi.waitFor(() => expect(mailOutboxKeys(USER)).toHaveLength(1));
    release();
    await bTurn;
    expect(await pending).toEqual({ kind: 'sent' });
    expect(server.send).toHaveBeenCalledOnce();
  });

  it('a refusal is thrown to the press and nothing stays owed (the composer holds the message)', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(new MailError('too_large', 'mail.MESSAGE_TOO_BIG'));
    const { box } = outbox(server);
    await expect(box.send(message())).rejects.toMatchObject({ kind: 'too_large' });
    expect(mailOutboxKeys(USER)).toEqual([]);
  });

  it('a replay the server refuses is HELD, shown, and NEVER sent again by itself', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(transport());
    const before = outbox(server);
    const sent = message('Trop gros');
    await before.box.send(sent);

    server.send.mockRejectedValueOnce(new MailError('quota_exceeded', 'mail.QUOTA_EXCEEDED'));
    const after = outbox(server);
    const events: OutboxEvent[] = [];
    after.box.onEvent((e) => events.push(e));
    await after.box.drain();
    const hold = { verdict: 'refused', failure: 'quota_exceeded' };
    expect(events).toEqual([{ kind: 'send_held', hold }]);
    expect(after.box.items).toEqual([
      expect.objectContaining({ kind: 'send', subject: 'Trop gros', held: hold }),
    ]);
    await after.box.drain();
    expect(server.send).toHaveBeenCalledTimes(2);
    // Taken back ("Reprendre") with its OWN suid: Zimbra forgot the one it refused.
    const [item] = after.box.items;
    expect(await after.box.message(item.slot)).toMatchObject({
      subject: 'Trop gros',
      suid: sent.suid,
    });
    after.box.discard(item.slot);
    expect(mailOutboxKeys(USER)).toEqual([]);
  });

  it('an UNREADABLE answer holds the send as UNCERTAIN: never resent alone, "Renvoyer" keeps the suid', async () => {
    const server = fakeServer();
    // The server sent it, then a proxy answered 502: the answer cannot be read.
    server.send.mockImplementationOnce(async (m: OutgoingMessage) => {
      server.deliver(m);
      throw new MailError('answer_unreadable', 'unreadable-502');
    });
    const { box } = outbox(server);
    const sent = message('Incertain');
    expect(await box.send(sent)).toEqual({ kind: 'uncertain' });
    expect(box.items).toEqual([
      expect.objectContaining({
        subject: 'Incertain',
        held: { verdict: 'uncertain', failure: 'answer_unreadable' },
      }),
    ]);
    await outbox(server).box.drain();
    expect(server.send).toHaveBeenCalledOnce();

    // The reader checked and resends: the SAME suid, which the server answers without sending.
    await box.resend(box.items[0].slot);
    expect(server.send).toHaveBeenCalledTimes(2);
    expect(server.send.mock.calls[1][0].suid).toBe(sent.suid);
    expect(server.delivered).toHaveLength(1);
    expect(mailOutboxKeys(USER)).toEqual([]);
  });

  it('a throw no layer typed on a send is uncertain too, never a refusal', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(new Error('a bug'));
    const { box } = outbox(server);
    expect(await box.send(message())).toEqual({ kind: 'uncertain' });
    expect(mailOutboxKeys(USER)).toHaveLength(1);
  });

  it('a refused and an uncertain send never tell the thread (no send_answered)', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(transport());
    const before = outbox(server);
    await before.box.send(message('Refuse'));
    server.send.mockRejectedValueOnce(new MailError('quota_exceeded', 'mail.QUOTA_EXCEEDED'));
    const after = outbox(server);
    const events: OutboxEvent[] = [];
    after.box.onEvent((e) => events.push(e));
    await after.box.drain();
    expect(events.map((e) => e.kind)).toEqual(['send_held']);

    const uncertainServer = fakeServer();
    uncertainServer.send.mockRejectedValueOnce(
      new MailError('answer_unreadable', 'unreadable-502')
    );
    const { box } = outbox(uncertainServer);
    const uncertainEvents: OutboxEvent[] = [];
    box.onEvent((e) => uncertainEvents.push(e));
    expect(await box.send(message('Incertain'))).toEqual({ kind: 'uncertain' });
    expect(uncertainEvents.map((e) => e.kind)).not.toContain('send_answered');
  });

  it('a send still pending at the server (TRY_AGAIN) stays owed, and is sent once after', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(
      new MailError('try_again', 'mail.SENDING_MESSAGE_IN_PENDING_STATE_TRY_AGAIN')
    );
    const { box } = outbox(server);
    expect(await box.send(message())).toEqual({ kind: 'queued', cause: 'try_again' });
    await box.drain();
    expect(server.delivered).toHaveLength(1);
    expect(mailOutboxKeys(USER)).toEqual([]);
  });

  it('is not queued when the password is not remembered: sent at once, nothing kept', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(transport());
    const { box } = outbox(server, { remembered: false });
    await expect(box.send(message())).rejects.toMatchObject({ kind: 'transport' });
    expect(mailOutboxKeys(USER)).toEqual([]);
  });

  it('with no session open, the press is told why (the cause the client reports)', async () => {
    const server = fakeServer();
    const { box } = outbox(server, { ready: false });
    expect(await box.send(message())).toEqual({ kind: 'queued', cause: 'transport' });
    expect(server.send).not.toHaveBeenCalled();
  });

  it('an older owed send leaves before a newer one', async () => {
    const server = fakeServer();
    server.send.mockRejectedValue(transport());
    const { box } = outbox(server);
    await box.send(message('premier'));
    await box.send(message('second'));
    server.send.mockReset();
    const order: string[] = [];
    server.send.mockImplementation(async (m: OutgoingMessage) => {
      order.push(m.subject);
      return 'id';
    });
    await outbox(server).box.drain();
    expect(order).toEqual(['premier', 'second']);
  });

  it('an item of another mailbox is left for that mailbox', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(transport());
    await outbox(server).box.send(message());
    await outbox(server, { mailbox: 'other@etu.emse.fr' }).box.drain();
    expect(server.delivered).toHaveLength(0);
    expect(mailOutboxKeys(USER)).toHaveLength(1);
  });
});

describe('"Reprendre" on a refused send', () => {
  const upload = { uploadId: 'u-1', filename: 'cv.pdf', contentType: 'application/pdf', size: 10 };
  const forwarded = { messageId: 'm-9', part: '2' };

  it('keeps the SAME suid: never a second message for one the server may have sent', () => {
    const kept = { ...message(), attachments: [upload] };
    const { message: retaken, dropped } = retakenMessage(kept, 'too_large');
    expect(retaken).toEqual(kept);
    expect(retaken.suid).toBe(kept.suid);
    expect(dropped).toBe(0);
  });

  it('drops the uploads Zimbra no longer holds, keeps the forwarded parts, and counts what it dropped', () => {
    const kept = {
      ...message(),
      attachments: [upload, { ...upload, uploadId: 'u-2' }],
      forwardedParts: [forwarded],
    };
    const { message: retaken, dropped } = retakenMessage(kept, 'upload_expired');
    expect(dropped).toBe(2);
    expect(retaken.attachments).toEqual([]);
    expect(retaken.forwardedParts).toEqual([forwarded]);
    expect(retaken.suid).toBe(kept.suid);
  });
});

describe('the outbox and the room on the device', () => {
  it('a send refused for room ERASES THE DEVICE COPY and is written: the copy never blocks a send', async () => {
    const storage = new TightStorage(60_000);
    const copy = mailCopyFor(USER, () => KEY_A, BOX, storage);
    await copy.saveThread({ id: 't1', subject: 's', messages: [] });
    await copy.saveList('2', []);
    // Fill the device with the copy, as weeks of reading would, until a write no longer lands.
    for (let i = 0, kept = -1; kept !== mailLocalCopyKeys(USER, storage).length; i++) {
      kept = mailLocalCopyKeys(USER, storage).length;
      await copy.saveThread({ id: `pad${i}`, subject: 'x'.repeat(300), messages: [] });
    }
    expect(storage.limit - usedOf(storage)).toBeLessThan(2_000);
    const server = fakeServer();
    server.send.mockRejectedValueOnce(transport());
    const { box } = outbox(server, { storage });
    const long = { ...message(), text: 'y'.repeat(4_000) };
    expect(await box.send(long)).toMatchObject({ kind: 'queued' });
    expect(mailLocalCopyKeys(USER, storage)).toEqual([]);
    expect(mailOutboxKeys(USER, storage)).toHaveLength(1);
  });

  it('a send that cannot be kept at all is a device_storage failure to the press', async () => {
    const storage = new TightStorage(10);
    const { box } = outbox(fakeServer(), { storage });
    await expect(box.send(message())).rejects.toMatchObject({ kind: 'device_storage' });
  });

  it('a refusal whose mark cannot be written is held in memory: NOT resent at every drain', async () => {
    const storage = new TightStorage();
    const server = fakeServer();
    server.send.mockRejectedValueOnce(transport());
    const { box } = outbox(server, { storage });
    await box.send(message());
    storage.broken = true;
    server.send.mockRejectedValueOnce(new MailError('too_large', 'mail.MESSAGE_TOO_BIG'));
    await box.drain();
    await box.drain();
    await box.drain();
    // The attempt mark failed too, and the send still went once: the refusal is what holds it.
    expect(server.send).toHaveBeenCalledTimes(2);
    expect(box.items).toEqual([
      expect.objectContaining({ held: { verdict: 'refused', failure: 'too_large' } }),
    ]);
  });
});

describe('a folder action owed', () => {
  it('is replayed once, in order, and an item the mailbox no longer holds owes nothing', async () => {
    const server = fakeServer();
    const { box, state } = outbox(server);
    state.ready = false;
    await box.queueAction('flag', ['c1'], null, 'inbox');
    await box.queueAction('move', ['c2'], '7', 'inbox');
    expect(box.owesActions()).toBe(true);
    state.ready = true;
    server.act.mockRejectedValueOnce(new MailError('not_found', 'mail.NO_SUCH_CONV'));
    const events: OutboxEvent[] = [];
    box.onEvent((e) => events.push(e));
    await box.drain();
    expect(server.act.mock.calls.map((c) => c[1])).toEqual(['flag', 'move']);
    expect(server.act.mock.calls[1][3]).toEqual({ folderId: '7', listedRole: 'inbox' });
    expect(events).toEqual([{ kind: 'acts_settled', count: 2 }]);
    expect(mailOutboxKeys(USER)).toEqual([]);
    expect(box.owesActions()).toBe(false);
  });

  it('an undo owed by message id is replayed AS messages, and an entry with no target as conversations', async () => {
    const server = fakeServer();
    const { box, state } = outbox(server);
    state.ready = false;
    await box.queueAction('move', ['m2'], '2', null, 'message');
    await box.queueAction('move', ['c9'], '2', 'trash');
    state.ready = true;
    await box.drain();
    // The target is the first argument of the call: message for the undo, conversation otherwise.
    expect(server.act.mock.calls.map((c) => [c[0], c[2]])).toEqual([
      ['message', ['m2']],
      ['conversation', ['c9']],
    ]);
  });

  it('an owed action is cancelled once, and nothing is sent; one already replayed or not an action is not', async () => {
    const server = fakeServer();
    const { box, state } = outbox(server);
    state.ready = false;
    const slot = await box.queueAction('move', ['c1'], '7', 'inbox');
    expect(await box.cancelAction(slot)).toBe(true);
    expect(mailOutboxKeys(USER)).toEqual([]);
    expect(await box.cancelAction(slot)).toBe(false);
    state.ready = true;
    await box.drain();
    expect(server.act).not.toHaveBeenCalled();
    // Replayed: the slot is gone, so the undo must send a move back instead.
    const replayed = await box.queueAction('move', ['c2'], '7', 'inbox');
    await box.drain();
    expect(await box.cancelAction(replayed)).toBe(false);
    expect(await box.cancelAction('send:whatever')).toBe(false);
  });

  it('settle drains it: answered is true, a network still gone leaves it owed', async () => {
    const server = fakeServer();
    const { box } = outbox(server);
    expect(await box.settle(await box.queueAction('read', ['c1'], null, null))).toBe(true);
    server.act.mockRejectedValueOnce(transport());
    expect(await box.settle(await box.queueAction('read', ['c2'], null, null))).toBe(false);
  });

  it('waits while the network is gone, and the drain stops at the first that waits', async () => {
    const server = fakeServer();
    const { box } = outbox(server);
    await box.queueAction('read', ['c1'], null, null);
    await box.queueAction('read', ['c2'], null, null);
    server.act.mockRejectedValueOnce(transport());
    await box.drain();
    expect(server.act).toHaveBeenCalledOnce();
    expect(mailOutboxKeys(USER)).toHaveLength(2);
  });

  it('refused, it is HELD and shown, never replayed alone, and the reader may delete it', async () => {
    const server = fakeServer();
    const { box, state } = outbox(server);
    state.ready = false;
    const slot = await box.queueAction('move', ['c1'], '7', 'inbox');
    state.ready = true;
    server.act.mockRejectedValueOnce(new MailError('server', 'mail.PERM_DENIED'));
    const events: OutboxEvent[] = [];
    box.onEvent((e) => events.push(e));
    await box.drain();
    const hold = { verdict: 'refused', failure: 'server' };
    expect(events).toEqual([
      { kind: 'act_held', hold },
      { kind: 'acts_settled', count: 1 },
    ]);
    expect(box.items).toEqual([expect.objectContaining({ slot, kind: 'act', held: hold })]);
    await box.drain();
    expect(server.act).toHaveBeenCalledOnce();
    events.length = 0;
    box.discard(slot);
    expect(mailOutboxKeys(USER)).toEqual([]);
    // Applied to the list ahead of the server: dropped, the list is read again.
    expect(events).toEqual([{ kind: 'acts_settled', count: 1 }]);
  });

  it('unconfirmed (an unreadable answer), it is held as UNCERTAIN and "Réessayer" replays it', async () => {
    const server = fakeServer();
    const { box, state } = outbox(server);
    state.ready = false;
    const slot = await box.queueAction('read', ['c1'], null, null);
    state.ready = true;
    server.act.mockRejectedValueOnce(new MailError('answer_unreadable', 'http-502'));
    await box.drain();
    expect(box.items).toEqual([
      expect.objectContaining({
        slot,
        held: { verdict: 'uncertain', failure: 'answer_unreadable' },
      }),
    ]);
    await box.resend(slot);
    expect(server.act).toHaveBeenCalledTimes(2);
    expect(mailOutboxKeys(USER)).toEqual([]);
  });

  it('ONE STUCK ITEM BLOCKS ONLY WHAT TOUCHES IT: another conversation and a send go on', async () => {
    const server = fakeServer();
    const { box, state } = outbox(server);
    state.ready = false;
    await box.queueAction('read', ['c1'], null, null);
    await box.queueAction('flag', ['c1'], null, null);
    await box.queueAction('read', ['c2'], null, null);
    await box.send(message());
    expect(server.send).not.toHaveBeenCalled();
    state.ready = true;
    // The server asks for c1's read again (a 429, a request still pending): c1 waits, nothing else.
    server.act.mockImplementation(async (_t, op, ids) => {
      if (ids.includes('c1')) throw new MailError('try_again', 'http-429');
      return undefined;
    });
    await box.drain();
    // c1's flag was never sent ahead of its read; c2's read and the send went.
    expect(server.act.mock.calls.map((c) => [c[1], [...c[2]]])).toEqual([
      ['read', ['c1']],
      ['read', ['c2']],
    ]);
    expect(server.delivered).toHaveLength(1);
    expect(mailOutboxKeys(USER)).toHaveLength(2);

    // A HELD c1 blocks c1's later action only, too.
    server.act.mockReset();
    server.act.mockRejectedValueOnce(new MailError('server', 'mail.PERM_DENIED'));
    await box.drain();
    expect(server.act).toHaveBeenCalledOnce();
    expect(box.items.map((i) => i.held?.verdict ?? 'owed')).toEqual(['refused', 'owed']);
  });

  it('cannot be owed with nothing to replay it: a typed failure, nothing written', async () => {
    const { box } = outbox(fakeServer(), { remembered: false });
    await expect(box.queueAction('read', ['c1'], null, null)).rejects.toMatchObject({
      kind: 'not_signed_in',
    });
    expect(mailOutboxKeys(USER)).toEqual([]);
  });
});

describe('the erasure and the key change', () => {
  it('a sign-out while a send is in the air never writes it back', async () => {
    const server = fakeServer();
    let reject: (e: unknown) => void = () => {};
    server.send.mockImplementationOnce(() => new Promise((_, r) => (reject = r)));
    const { box } = outbox(server);
    const pending = box.send(message());
    await vi.waitFor(() => expect(server.send).toHaveBeenCalled());
    clearLocalDrafts();
    reject(new MailError('too_large', 'mail.MESSAGE_TOO_BIG'));
    await expect(pending).rejects.toMatchObject({ kind: 'too_large' });
    expect(mailOutboxKeys(USER)).toEqual([]);
  });

  it('goes with a closed mailbox (D8), at a chosen Canari sign-out, and with the account deletion', async () => {
    const server = fakeServer();
    server.send.mockRejectedValue(transport());
    const { box } = outbox(server);
    await box.send(message());
    expect(owedMailSendCountOnDevice()).toBe(1);
    expect(accountLocalStorageKeysIn(localStorage, USER)).toEqual(mailOutboxKeys(USER));
    eraseMailLocalData(USER);
    expect(mailOutboxKeys(USER)).toEqual([]);

    await box.send(message());
    await box.queueAction('read', ['c1'], null, null);
    // What the sign-out's confirmation counts: the sends, not the actions.
    expect(owedMailSendCountOnDevice()).toBe(1);
    expect(clearLocalDrafts()).toBe(2);
    expect(mailOutboxKeys(USER)).toEqual([]);
  });

  it('is kept by an end nobody chose, and counted for every account on the device', async () => {
    const server = fakeServer();
    server.send.mockRejectedValue(transport());
    const { box } = outbox(server);
    await box.send(message());
    await box.queueAction('read', ['c1'], null, null);
    // Another account's owed send on the same device: the chosen sign-out erases it too, so it counts.
    localStorage.setItem(`canari_mail_outbox:v1:user-2:${'7'.padStart(12, '0')}:send:x`, 'sealed');
    expect(owedMailSendCountOnDevice()).toBe(2);

    // An expiry: the copy goes, the outbox stays for the same account's next sign-in.
    expect(clearLocalDrafts({ keepOwedMail: true })).toBe(0);
    expect(mailOutboxKeys(USER)).toHaveLength(2);
    expect(owedMailSendCountOnDevice()).toBe(2);

    // A chosen sign-out: every account's goes.
    expect(clearLocalDrafts()).toBe(3);
    expect(owedMailSendCountOnDevice()).toBe(0);
  });

  it('a stale tab never deletes a parked entry another tab re-sealed since it counted it', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(transport());
    await outbox(server).box.send(message());
    const stale = outbox(server, { key: KEY_B }).box;
    await stale.refresh();
    expect(stale.unreadable).toBe(1);
    // Another tab, holding the key the entry was sealed under, re-seals it under a newer one.
    const KEY_C = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));
    await resealMailOutbox(USER, KEY_A, KEY_C, () => {});
    await stale.discardUnreadable();
    expect(mailOutboxKeys(USER)).toHaveLength(1);
    await outbox(server, { key: KEY_C }).box.drain();
    expect(server.delivered).toHaveLength(1);
  });

  it('is re-sealed under a new device key, and opens under it only', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(transport());
    await outbox(server).box.send(message());
    await resealMailOutbox(USER, KEY_A, KEY_B, () => {});
    const moved = outbox(server, { key: KEY_B }).box;
    await moved.drain();
    expect(server.delivered).toHaveLength(1);
  });

  it('a re-seal is one attempt per entry: one that fails leaves the next re-sealed, and is PARKED', async () => {
    const storage = new TightStorage();
    const server = fakeServer();
    server.send.mockRejectedValue(transport());
    const { box } = outbox(server, { storage });
    await box.send(message('premier'));
    await box.send(message('second'));
    const [first] = mailOutboxKeys(USER, storage);
    const write = storage.setItem.bind(storage);
    storage.setItem = (k: string, v: string) => {
      if (k === first) throw new Error('this entry cannot be written');
      write(k, v);
    };
    const logs: string[] = [];
    await resealMailOutbox(USER, KEY_A, KEY_B, (msg) => logs.push(msg), storage);
    expect(logs.some((l) => l.includes('could not be re-sealed'))).toBe(true);
    const moved = outbox(server, { key: KEY_B, storage }).box;
    await moved.refresh();
    expect(moved.items.map((i) => i.subject)).toEqual(['second']);
    // Still under the old key: parked, there for the reader, never removed by the re-seal.
    expect(moved.unreadable).toBe(1);
    expect(mailOutboxKeys(USER, storage)).toHaveLength(2);
  });
});

describe('the undo window of a send (a not-before time on the durable entry)', () => {
  const T0 = 1_000_000;
  const clock = (start = T0) => {
    const c = { t: start };
    return { c, now: () => c.t };
  };

  it('is written and NOT sent now: an undoable outcome, nothing at the server, nothing shown as owed', async () => {
    const server = fakeServer();
    const { c, now } = clock();
    const { box } = outbox(server, { now });
    const outcome = await box.send(message(), { undoWindowMs: 5000 });
    expect(outcome).toMatchObject({ kind: 'undoable', notBefore: c.t + 5000 });
    expect(server.send).not.toHaveBeenCalled();
    expect(mailOutboxKeys(USER)).toHaveLength(1);
    await box.refresh();
    expect(box.items).toEqual([]);
  });

  it('a drain INSIDE the window leaves it alone; the first after it sends it once, silently', async () => {
    const server = fakeServer();
    const { c, now } = clock();
    const { box } = outbox(server, { now });
    const events: OutboxEvent[] = [];
    box.onEvent((e) => events.push(e));
    await box.send(message(), { undoWindowMs: 5000 });
    c.t += 4999;
    await box.drain();
    expect(server.send).not.toHaveBeenCalled();
    c.t += 1;
    await box.drain();
    await box.drain();
    expect(server.delivered).toHaveLength(1);
    expect(mailOutboxKeys(USER)).toEqual([]);
    // Silent for the reader (no toast), yet the thread is told, once, at the real send.
    expect(events).toEqual([{ kind: 'send_answered', origin: null }]);
  });

  it('a reply tells its thread only when the send really leaves, never inside the undo window', async () => {
    const server = fakeServer();
    const { c, now } = clock();
    const { box } = outbox(server, { now });
    const events: OutboxEvent[] = [];
    box.onEvent((e) => events.push(e));
    const reply: OutgoingMessage = {
      ...message('Re: Gala'),
      origin: { kind: 'reply', messageId: '77', messageIdHeader: '<a@b>' },
    };
    await box.send(reply, { undoWindowMs: 5000 });
    c.t += 4999;
    await box.drain();
    expect(events).toEqual([]);
    c.t += 1;
    await box.drain();
    expect(events).toEqual([{ kind: 'send_answered', origin: '77' }]);
  });

  it('a KILL during the window still sends it exactly once at the next run, never doubled', async () => {
    const server = fakeServer();
    const { c, now } = clock();
    const sent = message();
    await outbox(server, { now }).box.send(sent, { undoWindowMs: 5000 });
    // Killed: a new page, the same device, the window long over.
    c.t += 60_000;
    await outbox(server, { now }).box.drain();
    await outbox(server, { now }).box.drain();
    expect(server.delivered).toHaveLength(1);
    expect(server.delivered[0].suid).toBe(sent.suid);
    expect(mailOutboxKeys(USER)).toEqual([]);
  });

  it('an entry that cannot be examined now is neither "too late" nor taken back: it stays queued', async () => {
    const server = fakeServer();
    const { box, state } = outbox(server);
    const outcome = await box.send(message(), { undoWindowMs: 5000 });
    if (outcome.kind !== 'undoable') throw new Error('expected undoable');
    state.key = null; // the device key is not held now
    expect(await box.cancelSend(outcome.slot)).toBe('unreadable');
    state.key = KEY_A;
    expect(mailOutboxKeys(USER)).toHaveLength(1); // still queued, untouched
  });

  it('a clock that jumped BACKWARDS never holds a send: it is due, and cannot be taken back', async () => {
    const server = fakeServer();
    const { c, now } = clock();
    const { box } = outbox(server, { now });
    const outcome = await box.send(message(), { undoWindowMs: 5000 });
    if (outcome.kind !== 'undoable') throw new Error('expected undoable');
    c.t -= 3_600_000;
    expect(await box.cancelSend(outcome.slot)).toBeNull();
    await box.drain();
    expect(server.delivered).toHaveLength(1);
    expect(mailOutboxKeys(USER)).toEqual([]);
  });

  it('"Annuler" inside the window removes it and returns the whole message; nothing ever leaves', async () => {
    const server = fakeServer();
    const { c, now } = clock();
    const { box } = outbox(server, { now });
    const sent: OutgoingMessage = {
      ...message(),
      attachments: [
        { uploadId: 'up-1', filename: 'a.pdf', contentType: 'application/pdf', size: 3 },
      ],
    };
    const outcome = await box.send(sent, { undoWindowMs: 5000 });
    if (outcome.kind !== 'undoable') throw new Error('expected undoable');
    c.t += 2000;
    expect(await box.cancelSend(outcome.slot)).toEqual(sent);
    expect(mailOutboxKeys(USER)).toEqual([]);
    c.t += 60_000;
    await box.drain();
    expect(server.send).not.toHaveBeenCalled();
  });

  it('a take-back leaves the mail as a DEVICE DRAFT, uploads included - a "kill" before the composer reopens loses nothing', async () => {
    const server = fakeServer();
    const { now } = clock();
    const { box } = outbox(server, { now });
    const sent: OutgoingMessage = {
      ...message(),
      attachments: [
        { uploadId: 'up-1', filename: 'a.pdf', contentType: 'application/pdf', size: 3 },
      ],
    };
    const outcome = await box.send(sent, { undoWindowMs: 5000 });
    if (outcome.kind !== 'undoable') throw new Error('expected undoable');
    await box.cancelSend(outcome.slot);
    // The "kill": nothing in memory survives. A new outbox and a new draft store read the disk only.
    const afterKill = mailDraftStoreFor(USER, () => KEY_A, BOX);
    const kept = await afterKill.load(takenBackSlot(sent));
    expect(kept?.subject).toBe(sent.subject);
    expect(kept?.text).toBe(sent.text);
    expect(kept?.attachments).toEqual(sent.attachments);
    expect(mailOutboxKeys(USER)).toEqual([]);
    await outbox(server, { now }).box.drain();
    expect(server.send).not.toHaveBeenCalled();
  });

  it('"Annuler" on a REACTION cancels it: no draft is kept, nothing ever leaves', async () => {
    const server = fakeServer();
    const { c, now } = clock();
    const { box } = outbox(server, { now });
    const reaction: OutgoingMessage = {
      ...message(),
      reaction: { emoji: '\u{1F44D}', mime: 'Subject: x\r\n\r\n' },
    };
    const outcome = await box.send(reaction, { undoWindowMs: 5000 });
    if (outcome.kind !== 'undoable') throw new Error('expected undoable');
    expect(await box.cancelSend(outcome.slot)).toEqual(reaction);
    expect(
      await mailDraftStoreFor(USER, () => KEY_A, BOX).load(takenBackSlot(reaction))
    ).toBeNull();
    expect(mailOutboxKeys(USER)).toEqual([]);
    c.t += 60_000;
    await box.drain();
    expect(server.send).not.toHaveBeenCalled();
  });

  it('a double tap on the same reaction sends one: the repeat is a duplicate, in flight or queued', async () => {
    const server = fakeServer();
    const { c, now } = clock();
    const { box } = outbox(server, { now });
    const reaction: OutgoingMessage = {
      ...message(),
      suid: 'reaction-0123456789abcdef',
      reaction: { emoji: '\u{1F44D}', mime: 'Subject: x\r\n\r\n' },
    };
    const [first, second] = await Promise.all([
      box.send(reaction, { undoWindowMs: 5000 }),
      box.send({ ...reaction }, { undoWindowMs: 5000 }),
    ]);
    expect([first.kind, second.kind].sort()).toEqual(['duplicate', 'undoable']);
    expect(await box.send({ ...reaction }, { undoWindowMs: 5000 })).toEqual({
      kind: 'duplicate',
      already: 'queued',
    });
    expect(mailOutboxKeys(USER)).toHaveLength(1);
    // Another emoji on the same mail is another send.
    const other = { ...reaction, suid: 'reaction-fedcba9876543210' };
    expect((await box.send(other, { undoWindowMs: 5000 })).kind).toBe('undoable');
    c.t += 5000;
    await box.drain();
    expect(server.delivered).toHaveLength(2);
  });

  describe('a reaction the mailbox answered is never sent twice (owner, 2026-12-16)', () => {
    const reaction = (suid = 'reaction-0123456789abcdef'): OutgoingMessage => ({
      ...message(),
      suid,
      reaction: { emoji: '\u{1F44D}', mime: 'Subject: x\r\n\r\n' },
    });

    it('once delivered it is known as sent, and the repeat is refused with nothing written or sent', async () => {
      const server = fakeServer();
      const { c, now } = clock();
      const { box } = outbox(server, { now });
      expect(box.reactionSent('reaction-0123456789abcdef')).toBe(false);
      await box.send(reaction(), { undoWindowMs: 5000 });
      expect(box.reactionSent('reaction-0123456789abcdef')).toBe(false);
      c.t += 5000;
      await box.drain();
      expect(server.delivered).toHaveLength(1);
      expect(box.reactionSent('reaction-0123456789abcdef')).toBe(true);
      expect(await box.send(reaction(), { undoWindowMs: 5000 })).toEqual({
        kind: 'duplicate',
        already: 'sent',
      });
      expect(mailOutboxKeys(USER)).toEqual([]);
      c.t += 60_000;
      await box.drain();
      expect(server.send).toHaveBeenCalledTimes(1);
      // Another emoji on the same mail is another reaction.
      expect(
        (await box.send(reaction('reaction-fedcba9876543210'), { undoWindowMs: 5000 })).kind
      ).toBe('undoable');
    });

    it('is still known after a restart and a reopened mail: the fact is on the device, not in a document', async () => {
      const server = fakeServer();
      const { c, now } = clock();
      const first = outbox(server, { now }).box;
      await first.send(reaction(), { undoWindowMs: 5000 });
      c.t += 5000;
      await first.drain();
      const reopened = outbox(server, { now }).box;
      expect(reopened.reactionSent('reaction-0123456789abcdef')).toBe(true);
      expect((await reopened.send(reaction(), { undoWindowMs: 5000 })).kind).toBe('duplicate');
      expect(server.send).toHaveBeenCalledTimes(1);
    });

    it('a send made directly (nothing can be queued) is recorded too', async () => {
      const server = fakeServer();
      const { box } = outbox(server, { remembered: false });
      expect((await box.send(reaction())).kind).toBe('sent');
      expect(box.reactionSent('reaction-0123456789abcdef')).toBe(true);
      expect((await box.send(reaction())).kind).toBe('duplicate');
      expect(server.send).toHaveBeenCalledTimes(1);
    });

    it('an owed reaction whose answer was recorded (a kill before its entry went) is dropped at the drain, never sent', async () => {
      const server = fakeServer();
      const { c, now } = clock();
      const { box } = outbox(server, { now });
      await box.send(reaction(), { undoWindowMs: 5000 });
      // Another document of the same device recorded the answer; this entry is the leftover.
      recordSentReaction(USER, 'reaction-0123456789abcdef');
      const later = outbox(server, { now }).box;
      c.t += 5000;
      await later.drain();
      expect(server.send).not.toHaveBeenCalled();
      expect(mailOutboxKeys(USER)).toEqual([]);
    });

    it('a reaction cancelled in its window, refused or uncertain is NOT recorded: it may be sent', async () => {
      const server = fakeServer();
      const { c, now } = clock();
      const { box } = outbox(server, { now });
      const first = await box.send(reaction(), { undoWindowMs: 5000 });
      if (first.kind !== 'undoable') throw new Error('expected undoable');
      await box.cancelSend(first.slot);
      expect(box.reactionSent('reaction-0123456789abcdef')).toBe(false);
      server.send.mockRejectedValueOnce(new MailError('too_large', 'refused'));
      await box.send(reaction('reaction-1111111111111111'), { undoWindowMs: 5000 });
      c.t += 5000;
      await box.drain();
      expect(box.reactionSent('reaction-1111111111111111')).toBe(false);
      expect((await box.send(reaction(), { undoWindowMs: 5000 })).kind).toBe('undoable');
    });

    it('the ledger is erased with the closed mailbox and holds hashes only', async () => {
      const server = fakeServer();
      const { box } = outbox(server, { remembered: false });
      await box.send(reaction());
      const key = ACCOUNT_KEY.mailSentReactions(USER);
      expect(localStorage.getItem(key)).toBe('["reaction-0123456789abcdef"]');
      eraseMailLocalData(USER);
      expect(localStorage.getItem(key)).toBeNull();
    });
  });

  it('a take-back whose draft cannot be written keeps the send queued: the mail is never in neither place', async () => {
    const server = fakeServer();
    const { c, now } = clock();
    const { box, state } = outbox(server, { now });
    const outcome = await box.send(message(), { undoWindowMs: 5000 });
    if (outcome.kind !== 'undoable') throw new Error('expected undoable');
    state.key = null; // no device key: the entry cannot be examined, let alone taken back
    expect(await box.cancelSend(outcome.slot)).toBe('unreadable');
    expect(mailOutboxKeys(USER)).toHaveLength(1);
    state.key = KEY_A;
    c.t += 5000;
    await box.drain();
    expect(server.delivered).toHaveLength(1);
  });

  it('"Annuler" after the window, or twice, is too late: null, and the mail is sent once', async () => {
    const server = fakeServer();
    const { c, now } = clock();
    const { box } = outbox(server, { now });
    const outcome = await box.send(message(), { undoWindowMs: 5000 });
    if (outcome.kind !== 'undoable') throw new Error('expected undoable');
    c.t += 5000;
    expect(await box.cancelSend(outcome.slot)).toBeNull();
    await box.drain();
    expect(await box.cancelSend(outcome.slot)).toBeNull();
    expect(server.delivered).toHaveLength(1);
  });

  it('a failure after the window is still told (held, not silent)', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(new MailError('server', 'http-400'));
    const { c, now } = clock();
    const { box } = outbox(server, { now });
    const events: OutboxEvent[] = [];
    box.onEvent((e) => events.push(e));
    await box.send(message(), { undoWindowMs: 5000 });
    c.t += 5000;
    await box.drain();
    expect(events.map((e) => e.kind)).toEqual(['send_held']);
  });
});

function usedOf(storage: Storage): number {
  let used = 0;
  for (let i = 0; i < storage.length; i++) used += storage.getItem(storage.key(i)!)!.length;
  return used;
}

describe('a reaction answered in another tab is seen at once (owner, 2026-12-17)', () => {
  it('reactionSent reads the storage, not only its own memory', () => {
    const server = fakeServer();
    const { box } = outbox(server);
    expect(box.reactionSent('reaction-aaaaaaaaaaaaaaaa')).toBe(false);
    recordSentReaction(USER, 'reaction-aaaaaaaaaaaaaaaa');
    expect(box.reactionSent('reaction-aaaaaaaaaaaaaaaa')).toBe(true);
  });
});
