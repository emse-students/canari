// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { accountLocalStorageKeysIn } from '$lib/utils/accountLocalKeys';
import { clearLocalDrafts } from '$lib/utils/localDraftErase';
import { emptyMessage } from './mailCompose';
import { MailError } from './mailErrors';
import { eraseMailLocalData } from './mailLocalData';
import {
  MailOutbox,
  mailOutboxKeys,
  resealMailOutbox,
  type OutboxEvent,
} from './mailOutbox.svelte';
import type { MailActionOp, OutgoingMessage } from './mailTypes';

vi.mock('./mailWatchCursor', () => ({
  eraseNativeMailPassword: async () => {},
  forgetNativeMailWatch: async () => {},
}));

/**
 * WHAT IS OWED TO THE MAILBOX SURVIVES A KILL AND IS SENT ONCE (decision 14; principle 2). A "kill" is a
 * new `MailOutbox` over the same storage, with nothing of the old one's memory: only the device remains.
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
  return {
    delivered,
    send: vi.fn(async (m: OutgoingMessage) => {
      const known = seen.get(m.suid);
      if (known) return known;
      delivered.push(m);
      const id = `sent-${delivered.length}`;
      seen.set(m.suid, id);
      return id;
    }),
    act: vi.fn(
      async (_t: string, _op: MailActionOp, _ids: readonly string[], _o?: unknown) => undefined
    ),
  };
}

type Server = ReturnType<typeof fakeServer>;

function outbox(
  server: Pick<Server, 'send' | 'act'>,
  opts: { ready?: boolean; remembered?: boolean; key?: string | null; mailbox?: string } = {}
) {
  const { ready = true, remembered = true, key = KEY_A, mailbox = BOX } = opts;
  const state = { ready, remembered, key };
  const box = new MailOutbox({
    userId: USER,
    deviceKey: () => state.key,
    api: server,
    queueMailbox: () => (state.ready && state.remembered ? mailbox : null),
    readyMailbox: () => (state.ready ? mailbox : null),
  });
  return { box, state };
}

const transport = () => new MailError('transport', 'socket-closed');

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('a send through the outbox', () => {
  it('is sent once when the network answers, and nothing stays owed', async () => {
    const server = fakeServer();
    const { box } = outbox(server);
    expect(await box.send(message())).toBe('sent');
    expect(server.delivered).toHaveLength(1);
    expect(mailOutboxKeys(USER)).toEqual([]);
    await box.drain();
    expect(server.send).toHaveBeenCalledOnce();
  });

  it('is kept SEALED while owed: no subject, body or address in storage', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(transport());
    const { box } = outbox(server);
    expect(await box.send(message())).toBe('queued');
    const keys = mailOutboxKeys(USER);
    expect(keys).toHaveLength(1);
    const raw = localStorage.getItem(keys[0])!;
    expect(raw).not.toContain('Gala');
    expect(raw).not.toContain('samedi');
    expect(raw).not.toContain('bde@');
    // Another key opens nothing (and removes what it cannot open: never retried forever).
    const other = outbox(server, { key: KEY_B }).box;
    await other.refresh();
    expect(other.items).toEqual([]);
  });

  it('survives a kill while offline, and the next session sends it exactly once', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(transport());
    const before = outbox(server);
    const sent = message();
    expect(await before.box.send(sent)).toBe('queued');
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
      server.delivered.push(m);
      reached = true;
      // The server records the suid it sent, as Zimbra does.
      server.send.mockImplementation(async (again: OutgoingMessage) =>
        again.suid === m.suid ? 'sent-1' : 'other'
      );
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

  it('two drains at once send it once', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(transport());
    const { box } = outbox(server);
    await box.send(message());
    await Promise.all([box.drain(), box.drain(), box.drain()]);
    expect(server.send).toHaveBeenCalledTimes(2); // the failed attempt, then ONE replay
    expect(server.delivered).toHaveLength(1);
  });

  it('a refusal is thrown to the press and nothing stays owed (the composer holds the message)', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(new MailError('too_large', 'mail.MESSAGE_TOO_BIG'));
    const { box } = outbox(server);
    await expect(box.send(message())).rejects.toMatchObject({ kind: 'too_large' });
    expect(mailOutboxKeys(USER)).toEqual([]);
  });

  it('a replay the server refuses is kept, shown, and NEVER sent again by itself', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(transport());
    const before = outbox(server);
    await before.box.send(message('Trop gros'));

    server.send.mockRejectedValueOnce(new MailError('quota_exceeded', 'mail.QUOTA_EXCEEDED'));
    const after = outbox(server);
    const events: OutboxEvent[] = [];
    after.box.onEvent((e) => events.push(e));
    await after.box.drain();
    expect(events).toEqual([{ kind: 'send_refused', failure: 'quota_exceeded' }]);
    expect(after.box.items).toEqual([
      expect.objectContaining({ kind: 'send', subject: 'Trop gros', refused: 'quota_exceeded' }),
    ]);
    await after.box.drain();
    expect(server.send).toHaveBeenCalledTimes(2);
    // Taken back or deleted by the reader: gone.
    const [item] = after.box.items;
    expect((await after.box.message(item.slot))?.subject).toBe('Trop gros');
    after.box.discard(item.slot);
    expect(mailOutboxKeys(USER)).toEqual([]);
  });

  it('is not queued when the password is not remembered: sent at once, nothing kept', async () => {
    const server = fakeServer();
    server.send.mockRejectedValueOnce(transport());
    const { box } = outbox(server, { remembered: false });
    await expect(box.send(message())).rejects.toMatchObject({ kind: 'transport' });
    expect(mailOutboxKeys(USER)).toEqual([]);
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

describe('a folder action owed', () => {
  it('is replayed once, in order, and an item the mailbox no longer holds owes nothing', async () => {
    const server = fakeServer();
    const { box } = outbox(server);
    expect(await box.queueAction('flag', ['c1'], null, 'inbox')).toBe(true);
    expect(await box.queueAction('move', ['c2'], '7', 'inbox')).toBe(true);
    server.act.mockRejectedValueOnce(new MailError('not_found', 'mail.NO_SUCH_CONV'));
    const events: OutboxEvent[] = [];
    box.onEvent((e) => events.push(e));
    await box.drain();
    expect(server.act.mock.calls.map((c) => c[1])).toEqual(['flag', 'move']);
    expect(server.act.mock.calls[1][3]).toEqual({ folderId: '7', listedRole: 'inbox' });
    expect(events).toEqual([{ kind: 'acts_applied', count: 1 }]);
    expect(mailOutboxKeys(USER)).toEqual([]);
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

  it('goes with a closed mailbox (D8), at every Canari sign-out, and with the account deletion', async () => {
    const server = fakeServer();
    server.send.mockRejectedValue(transport());
    const { box } = outbox(server);
    await box.send(message());
    expect(accountLocalStorageKeysIn(localStorage, USER)).toEqual(mailOutboxKeys(USER));
    eraseMailLocalData(USER);
    expect(mailOutboxKeys(USER)).toEqual([]);

    await box.send(message());
    expect(clearLocalDrafts()).toBe(1);
    expect(mailOutboxKeys(USER)).toEqual([]);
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
});
