// @vitest-environment happy-dom
/**
 * A SALON ATTACHMENT SURVIVES A KILL: its file is kept in the outbox blob store and an entry naming it
 * is written to the salon unsent ledger BEFORE the first byte leaves; the entry goes when the author
 * cancels it (or, in `messaging.ts`, when the server answers or the member discards it), and stays
 * through a sign-out for the account's next session. A device that cannot keep the file says so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  keep: vi.fn(),
  drop: vi.fn(),
  end: vi.fn(),
  generation: { now: 1 },
}));

vi.mock('./salonAttachmentBlob', () => ({
  keepSalonAttachment: h.keep,
  dropSalonAttachment: h.drop,
  cancelKeptSalonFile: h.drop,
  endSalonAttachmentWrite: h.end,
  readSalonAttachment: vi.fn(),
}));
vi.mock('$lib/stores/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/auth')>()),
  signOutGeneration: () => h.generation.now,
}));

import { OutboxBlobWriteError } from '$lib/db/outboxBlob';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import {
  cancelSalonAttachment,
  abandonSalonTake,
  forgetSalonAttachments,
  keepSalonTakeAtTap,
  livingSalonAttachmentIds,
  startSalonAttachment,
  type SalonAttachmentDeps,
} from './salonAttachmentSend';
import { heldSalonAttachmentIds, takeOrphanedSalonTexts } from './salonUnsent';

const USER = 'member-1';
const KEY = 'channel_c1';
const file = { size: 3, name: 'a.png', type: 'image/png' } as unknown as File;
const media = { kind: 1, mimeType: 'image/png', size: 3, fileName: 'a.png' };

function deps(over: Partial<SalonAttachmentDeps> = {}): SalonAttachmentDeps {
  return {
    // The salon never opens here: the upload is held at the gate, which is where the kill lands.
    gate: () => new Promise(() => {}),
    upload: vi.fn(),
    release: vi.fn().mockResolvedValue(undefined),
    showContent: vi.fn(),
    deliver: vi.fn(),
    withdraw: vi.fn(),
    refused: vi.fn(),
    notKept: vi.fn(),
    isOffline: () => false,
    describe: () => 'refused',
    log: vi.fn(),
    ...over,
  };
}

const ledger = () =>
  JSON.parse(localStorage.getItem(ACCOUNT_KEY.salonUnsentFiles(USER)) ?? '[]') as Array<
    Record<string, unknown>
  >;

beforeEach(() => {
  localStorage.clear();
  h.keep.mockReset().mockResolvedValue('key-b64');
  h.drop.mockReset().mockResolvedValue(undefined);
  h.generation.now = 1;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  forgetSalonAttachments();
  vi.restoreAllMocks();
});

const start = (id: string, d: SalonAttachmentDeps, extra: object = {}) =>
  startSalonAttachment({
    generation: 1,
    messageId: id,
    conversationKey: KEY,
    sentAt: 77,
    file,
    media,
    replyTo: { id: 'q', senderId: 'u', preview: 'quote' },
    deps: d,
    userId: USER,
    ...extra,
  });

describe('a salon attachment kept for a restart', () => {
  it('writes the file, then a ledger entry naming it, before the upload starts', async () => {
    const d = deps();
    start('att-1', d);
    await vi.waitFor(() => expect(ledger()).toHaveLength(1));
    expect(h.keep).toHaveBeenCalledWith(USER, 'att-1', file, expect.any(Function));
    expect(ledger()[0]).toMatchObject({
      messageId: 'att-1',
      conversationKey: KEY,
      text: '',
      sentAt: 77,
      replyTo: { id: 'q', senderId: 'u', preview: 'quote' },
      attachment: { blobKeyB64: 'key-b64', media },
    });
    // The blob sweep must read it as owned, or it would delete the file the next start sends.
    expect(heldSalonAttachmentIds(USER)).toEqual(['att-1']);
    // The write window the sweep reads by state is closed once the entry is written.
    expect(h.end).toHaveBeenCalledWith(USER, 'att-1');
    // An older build reads the TEXT key only: it must never see this entry (it would send it as an empty text).
    expect(localStorage.getItem(ACCOUNT_KEY.salonUnsent(USER))).toBeNull();
    expect(d.upload).not.toHaveBeenCalled();
  });

  it('a kill leaves the entry: forgetting the page`s memory does not touch the ledger', async () => {
    start('att-2', deps());
    await vi.waitFor(() => expect(ledger()).toHaveLength(1));
    forgetSalonAttachments();
    expect(livingSalonAttachmentIds()).toEqual([]);
    expect(ledger()).toHaveLength(1);
    expect(h.drop).not.toHaveBeenCalled();
  });

  it('the author`s cancel removes the entry and the kept file', async () => {
    start('att-3', deps());
    await vi.waitFor(() => expect(ledger()).toHaveLength(1));
    cancelSalonAttachment('att-3');
    expect(ledger()).toEqual([]);
    await vi.waitFor(() => expect(h.drop).toHaveBeenCalledWith(USER, 'att-3'));
  });

  it('one a past page life left (alreadyKept) is not written again', async () => {
    start('att-4', deps(), { alreadyKept: true });
    await Promise.resolve();
    expect(h.keep).not.toHaveBeenCalled();
  });

  it('a device that cannot keep the file SAYS so, and the attachment goes on in memory', async () => {
    h.keep.mockRejectedValueOnce(
      new OutboxBlobWriteError('att-5', new DOMException('full', 'QuotaExceededError'))
    );
    const d = deps();
    start('att-5', d);
    await vi.waitFor(() => expect(d.notKept).toHaveBeenCalledWith(true));
    expect(ledger()).toEqual([]);
    expect(console.warn).toHaveBeenCalled();
    expect(livingSalonAttachmentIds()).toEqual(['att-5']);
  });
});

describe('the durable point of a take sent to a salon (RC-8 step 4)', () => {
  const input = (id: string) => ({
    userId: USER,
    messageId: id,
    conversationKey: KEY,
    sentAt: 5,
    file,
    media,
    log: vi.fn(),
  });

  it('a kill while the file is being written leaves no entry; once it resolves, the entry exists', async () => {
    let finish!: (key: string) => void;
    h.keep.mockReturnValue(new Promise<string>((r) => (finish = r)));
    const pending = keepSalonTakeAtTap(input('tap-1'));
    // Kill point 1: inside the blob write. Nothing names a file, so nothing can resume a missing one.
    await Promise.resolve();
    expect(ledger()).toEqual([]);
    finish('key-b64');
    expect(await pending).toBe('key-b64');
    // Kill point 2: after the tap's await returned, the entry is on disk and the window is closed.
    expect(ledger()).toHaveLength(1);
    expect(ledger()[0]).toMatchObject({
      messageId: 'tap-1',
      attachment: { blobKeyB64: 'key-b64' },
    });
    expect(h.end).toHaveBeenCalledWith(USER, 'tap-1');
  });

  it('a refused blob write resolves null and leaves neither entry nor window', async () => {
    h.keep.mockRejectedValue(
      new OutboxBlobWriteError('tap-2', new DOMException('full', 'QuotaExceededError'))
    );
    expect(await keepSalonTakeAtTap(input('tap-2'))).toBeNull();
    expect(ledger()).toEqual([]);
    expect(h.end).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalled();
  });

  it('a take kept at the tap is LIVE, so an orphan sweep before its start takes nothing (no double send)', async () => {
    const log = vi.fn();
    await keepSalonTakeAtTap({ ...input('tap-4'), log });
    // The real composition of liveSalonSendIds: the sweep asks the living attachment ids.
    expect(await takeOrphanedSalonTexts(USER, null, new Set(livingSalonAttachmentIds()))).toEqual(
      []
    );
    expect(ledger()).toHaveLength(1);
    // Registered: still live, still not an orphan, and the entry is untouched.
    start('tap-4', deps(), { alreadyKept: true });
    expect(await takeOrphanedSalonTexts(USER, null, new Set(livingSalonAttachmentIds()))).toEqual(
      []
    );
    expect(ledger()).toHaveLength(1);
    expect(h.keep).toHaveBeenCalledTimes(1);
  });

  it('an abandoned take leaves no entry and no file, and is no longer live', async () => {
    await keepSalonTakeAtTap(input('tap-5'));
    expect(ledger()).toHaveLength(1);
    await abandonSalonTake(USER, 'tap-5', 'echo failed', vi.fn());
    expect(ledger()).toEqual([]);
    expect(h.drop).toHaveBeenCalledWith(USER, 'tap-5');
    expect(livingSalonAttachmentIds()).toEqual([]);
  });

  it('an attachment handed over already kept is not kept a second time', async () => {
    const d = deps();
    start('tap-3', d, { alreadyKept: true });
    await Promise.resolve();
    expect(h.keep).not.toHaveBeenCalled();
    expect(livingSalonAttachmentIds()).toEqual(['tap-3']);
  });
});
