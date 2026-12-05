/// <reference types="jest" />

import { Logger } from '@nestjs/common';
import type { TokenMessage } from 'firebase-admin/messaging';
import { MailCheckPushService } from './mail-check-push.service';
import {
  MAIL_CHECK_COLLAPSE_ID,
  MAIL_CHECK_SEND_CHUNK,
  MAIL_CHECK_SLOTS_PER_ROUND,
  MAIL_CHECK_SLOT_SECONDS,
  buildMailCheckMessage,
  claimMailCheckSlot,
  mailCheckSlotOf,
  mailCheckSlotParts,
} from '../utils/mail-check';
import { PUSH_DELIVERY_RECORDER, PushDeliveryTally } from '../utils/push-delivery-records';

/** One device's FCM answer, by token: resolves (accepted) or rejects (that device refused). */
const fcmSend = jest.fn();
/** `sendEach` as the Admin SDK answers it: one response per message, in order. */
const fcmSendEach = jest.fn(async (messages: { token: string }[]) => ({
  responses: await Promise.all(
    messages.map((m) =>
      Promise.resolve()
        .then(() => fcmSend(m))
        .then(
          (messageId: unknown) => ({ success: true, messageId }),
          (error: unknown) => ({ success: false, error })
        )
    )
  ),
}));
let firebaseApps: unknown[] = [{}];
jest.mock('firebase-admin/app', () => ({ getApps: jest.fn(() => firebaseApps) }));
jest.mock('firebase-admin/messaging', () => ({
  getMessaging: jest.fn(() => ({ sendEach: fcmSendEach })),
}));

/** The slot index the specs claim, and the round it is in. */
const INDEX = 3;
const ROUND = 2950000;
/** The absolute slot number of slot `index` of round {@link ROUND}, as the claim returns it. */
const slotRow = (index: number) => [{ slot: String(ROUND * MAIL_CHECK_SLOTS_PER_ROUND + index) }];
/** Device ids that hash to {@link INDEX}, enough for the batch spec: the n-th phone is the n-th of them. */
const IN_SLOT: string[] = [];
for (let k = 0; IN_SLOT.length < MAIL_CHECK_SEND_CHUNK + 3; k++) {
  if (mailCheckSlotOf(`device-${k}`) === INDEX) IN_SLOT.push(`device-${k}`);
}

/** An FCM refusal as the Admin SDK throws it: the structured code is what decides. */
const fcmError = (code: string) => Object.assign(new Error('refused'), { code });

/**
 * THE iPHONE'S PERIODIC MAIL CHECK (owner, 2026-11-29; docs/wiki/mail-client-transport.md, "As built
 * - lot 4c"): one round per claim, one silent push per subscribed iPhone carrying only its type, a
 * refusal logged per device, a gone token's registration (and so its subscription) deleted.
 */
describe('MailCheckPushService - the periodic silent mail-check push', () => {
  /** What the claim answers: a round, or nothing (another replica has it). */
  let claimRows: unknown[];
  let modeRows: unknown[];
  let destinations: unknown[];
  const manager = {
    query: jest.fn(async (sql: string) => {
      if (/mail_check_round/.test(sql)) return claimRows;
      if (/mail_mode/.test(sql)) return modeRows;
      if (/"mailCheck"/.test(sql)) return destinations;
      return [];
    }),
  };
  const pushTokenRepo = { manager, delete: jest.fn().mockResolvedValue({ affected: 1 }) };
  let service: MailCheckPushService;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;
  let record: jest.SpyInstance;

  const phone = (n: number) => ({
    id: `row-${n}`,
    userId: `user-${n}`,
    deviceId: IN_SLOT[n],
    token: `token-${n}`,
    platform: 'ios',
  });

  beforeEach(() => {
    jest.clearAllMocks();
    firebaseApps = [{}];
    claimRows = slotRow(INDEX);
    modeRows = [{ mail_mode: 'on' }];
    destinations = [phone(1), phone(2)];
    fcmSend.mockResolvedValue('ok');
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    record = jest.spyOn(PUSH_DELIVERY_RECORDER, 'record').mockImplementation(() => undefined);
    service = new MailCheckPushService(pushTokenRepo as never);
  });

  afterEach(() => jest.restoreAllMocks());

  it('a claimed round sends ONE silent push per subscribed iPhone, carrying only its type', async () => {
    const report = await service.tick();

    expect(report).toEqual({
      round: ROUND,
      slot: INDEX,
      subscribed: 2,
      sent: 2,
      failed: 0,
      pruned: 0,
    });
    expect(fcmSend).toHaveBeenCalledTimes(2);
    const message = fcmSendEach.mock.calls[0][0][0] as TokenMessage;
    expect(message.token).toBe('token-1');
    expect(message.data).toBeUndefined();
    expect(message.android).toBeUndefined();
    expect(message.apns.payload).toEqual({ aps: { 'content-available': 1 }, type: 'mail_check' });
    expect(message.apns.headers).toMatchObject({
      'apns-push-type': 'background',
      'apns-priority': '5',
      'apns-collapse-id': MAIL_CHECK_COLLAPSE_ID,
    });
    // The round's counts go to the daily record under their own kind.
    const tally = record.mock.calls[0][1] as PushDeliveryTally;
    expect(tally.kind).toBe('mail_check');
  });

  it('a round another replica claimed sends nothing - two replicas never send one round twice', async () => {
    claimRows = [];
    expect(await service.tick()).toBeNull();
    expect(fcmSend).not.toHaveBeenCalled();
    // Not even the subscribers were read.
    expect(manager.query.mock.calls.some(([sql]) => /"mailCheck"/.test(sql))).toBe(false);
  });

  it('with the mail switched off server-side, a claimed round wakes nobody', async () => {
    modeRows = [{ mail_mode: 'off' }];
    expect(await service.tick()).toBeNull();
    expect(fcmSend).not.toHaveBeenCalled();
  });

  it('an unknown mail_mode is never guessed: the round fails loudly and sends nothing', async () => {
    modeRows = [{ mail_mode: 'maybe' }];
    expect(await service.tick()).toBeNull();
    expect(fcmSend).not.toHaveBeenCalled();
    expect(error.mock.calls.flat().join(' ')).toMatch(/unknown value: maybe/);
  });

  it('with no Firebase, no round is claimed, and that is said once', async () => {
    firebaseApps = [];
    await service.tick();
    await service.tick();
    expect(manager.query).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a slot wakes only the iPhones whose device id hashes to it', async () => {
    const elsewhere = { ...phone(9), deviceId: 'device-elsewhere', token: 'token-elsewhere' };
    expect(mailCheckSlotOf(elsewhere.deviceId)).not.toBe(INDEX);
    destinations = [phone(1), elsewhere, phone(2)];
    const report = await service.tick();
    expect(report).toMatchObject({ slot: INDEX, subscribed: 2, sent: 2 });
    const tokens = fcmSendEach.mock.calls.flatMap(([m]) =>
      m.map((x: { token: string }) => x.token)
    );
    expect(tokens).toEqual(['token-1', 'token-2']);
  });

  it('the slots of one round wake every subscribed iPhone EXACTLY once, never all at once', async () => {
    destinations = Array.from({ length: 200 }, (_, n) => ({
      id: `row-${n}`,
      userId: `user-${n}`,
      deviceId: `any-device-${n}`,
      token: `token-${n}`,
      platform: 'ios',
    }));
    const woken: string[] = [];
    let largest = 0;
    for (let index = 0; index < MAIL_CHECK_SLOTS_PER_ROUND; index++) {
      claimRows = slotRow(index);
      fcmSendEach.mockClear();
      const report = await service.tick();
      expect(report).toMatchObject({ round: ROUND, slot: index });
      const sent = fcmSendEach.mock.calls.flatMap(([m]) =>
        m.map((x: { token: string }) => x.token)
      );
      woken.push(...sent);
      largest = Math.max(largest, sent.length);
    }
    expect([...woken].sort()).toEqual(
      destinations.map((d) => (d as { token: string }).token).sort()
    );
    // Spread, not one burst: no slot carries more than a third of the round.
    expect(largest).toBeLessThan(200 / 3);
  });

  it('our own misconfiguration is ONE error line per slot with its count, never one per device', async () => {
    fcmSend.mockRejectedValue(fcmError('messaging/authentication-error'));
    const report = await service.tick();
    expect(report).toMatchObject({ sent: 0, failed: 2, pruned: 0 });
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).toMatch(
      /slot=3 FCM refused OUR credentials for 2 device\(s\) code=messaging\/authentication-error/
    );
    expect(warn.mock.calls.map((c) => String(c[0])).some((l) => /FCM failed user=/.test(l))).toBe(
      false
    );
    expect(pushTokenRepo.delete).not.toHaveBeenCalled();
  });

  it('a refused device is logged PER DEVICE and costs the others nothing', async () => {
    fcmSend.mockRejectedValueOnce(fcmError('messaging/internal-error'));
    const report = await service.tick();

    expect(report).toMatchObject({ sent: 1, failed: 1, pruned: 0 });
    expect(fcmSend).toHaveBeenCalledTimes(2);
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(
      lines.some((l) => /FCM failed user=user-1 .*code=messaging\/internal-error/.test(l))
    ).toBe(true);
    // A failure that does not prove the token gone deletes nothing.
    expect(pushTokenRepo.delete).not.toHaveBeenCalled();
  });

  it('an Unregistered answer deletes the registration, and the subscription with it', async () => {
    fcmSend.mockRejectedValueOnce(fcmError('messaging/registration-token-not-registered'));
    const report = await service.tick();

    expect(report).toMatchObject({ sent: 1, failed: 1, pruned: 1 });
    // By id AND token: the row's id alone would also name a token registered since the read.
    expect(pushTokenRepo.delete).toHaveBeenCalledWith({ id: 'row-1', token: 'token-1' });
    expect(pushTokenRepo.delete).toHaveBeenCalledTimes(1);
  });

  it('an Unregistered answer for an OLD token never deletes the token the iPhone registered since', async () => {
    // The phone rotated its token during the round: same row id, new token. The delete names the
    // old token, so it matches no row - the new registration and its subscription stay.
    pushTokenRepo.delete.mockResolvedValueOnce({ affected: 0 });
    fcmSend.mockRejectedValueOnce(fcmError('messaging/registration-token-not-registered'));
    await service.tick();
    expect(pushTokenRepo.delete).toHaveBeenCalledWith({ id: 'row-1', token: 'token-1' });
    expect(pushTokenRepo.delete.mock.calls[0][0]).not.toEqual({ id: 'row-1' });
  });

  it('a round sends in batches of the FCM ceiling, and answers every token once', async () => {
    destinations = Array.from({ length: MAIL_CHECK_SEND_CHUNK + 3 }, (_, n) => phone(n));
    const report = await service.tick();

    expect(fcmSendEach).toHaveBeenCalledTimes(2);
    expect(fcmSendEach.mock.calls[0][0]).toHaveLength(MAIL_CHECK_SEND_CHUNK);
    expect(fcmSendEach.mock.calls[1][0]).toHaveLength(3);
    expect(report).toMatchObject({
      subscribed: MAIL_CHECK_SEND_CHUNK + 3,
      sent: MAIL_CHECK_SEND_CHUNK + 3,
    });
  });

  it('a batch the provider refuses whole counts every device failed and prunes none', async () => {
    fcmSendEach.mockRejectedValueOnce(fcmError('app/invalid-credential'));
    const report = await service.tick();
    expect(report).toMatchObject({ sent: 0, failed: 2, pruned: 0 });
    expect(pushTokenRepo.delete).not.toHaveBeenCalled();
    expect(warn.mock.calls.map((c) => String(c[0])).some((l) => /batch of 2 refused/.test(l))).toBe(
      true
    );
  });

  it('a tick while the previous round is still sending claims nothing', async () => {
    let release: () => void = () => undefined;
    fcmSend.mockImplementationOnce(() => new Promise((r) => (release = () => r('ok'))));
    const first = service.tick();
    await new Promise((r) => setImmediate(r));
    expect(await service.tick()).toBeNull();
    release();
    expect(await first).toMatchObject({ sent: 2 });
    const claims = manager.query.mock.calls.filter(([sql]) => /mail_check_round/.test(sql));
    expect(claims).toHaveLength(1);
  });
});

describe('the mail-check slot and message', () => {
  it('the claim is a compare-and-set on the database clock, never a replica clock', async () => {
    const query = jest.fn().mockResolvedValue([{ slot: '73' }]);
    expect(await claimMailCheckSlot({ query } as never)).toEqual({ slot: 73, round: 7, index: 3 });
    const [sql, params] = query.mock.calls[0];
    expect(sql).toMatch(/floor\(extract\(epoch FROM now\(\)\) \/ \$1\)/);
    expect(sql).toMatch(/WHERE mail_check_round\.slot < EXCLUDED\.slot/);
    expect(sql).toMatch(/RETURNING slot/);
    expect(params).toEqual([MAIL_CHECK_SLOT_SECONDS]);

    query.mockResolvedValueOnce([]);
    expect(await claimMailCheckSlot({ query } as never)).toBeNull();
  });

  it('every device id falls in exactly ONE slot of a round, the same at every call', () => {
    expect(MAIL_CHECK_SLOTS_PER_ROUND * MAIL_CHECK_SLOT_SECONDS).toBe(600);
    const counts = Array.from({ length: MAIL_CHECK_SLOTS_PER_ROUND }, () => 0);
    for (let k = 0; k < 1000; k++) {
      const id = `00000000-0000-4000-8000-${String(k).padStart(12, '0')}`;
      const slot = mailCheckSlotOf(id);
      expect(Number.isInteger(slot) && slot >= 0 && slot < MAIL_CHECK_SLOTS_PER_ROUND).toBe(true);
      expect(mailCheckSlotOf(id)).toBe(slot);
      counts[slot]++;
    }
    expect(counts.reduce((a, b) => a + b, 0)).toBe(1000);
    // Spread: every slot holds some, none holds a fifth (the uniform share is a tenth).
    for (const c of counts) expect(c > 0 && c < 200).toBe(true);
  });

  it('a slot number splits into its round and its index', () => {
    expect(mailCheckSlotParts(29_500_009)).toEqual({
      slot: 29_500_009,
      round: 2_950_000,
      index: 9,
    });
    expect(mailCheckSlotParts(29_500_010)).toEqual({
      slot: 29_500_010,
      round: 2_950_001,
      index: 0,
    });
  });

  it('a pending check expires when the next one is due', () => {
    const message = buildMailCheckMessage('t', 1_000_000.7) as {
      apns: { headers: Record<string, string> };
    };
    expect(message.apns.headers['apns-expiration']).toBe(String(1_000_000 + 600));
  });

  it('a mail check is counted, but never stamps lastPushSentAt (that column answers another question)', () => {
    const tally = new PushDeliveryTally('mail_check');
    tally.attempted({ id: 'a', platform: 'ios' });
    tally.accepted({ id: 'a', platform: 'ios' });
    expect(tally.acceptedTokenIds()).toEqual([]);
    expect(tally.rows().map((r) => r.outcome)).toEqual(['accepted', 'attempted']);

    const message = new PushDeliveryTally('message');
    message.accepted({ id: 'a', platform: 'ios' });
    expect(message.acceptedTokenIds()).toEqual(['a']);
  });
});
