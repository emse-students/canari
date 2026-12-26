/// <reference types="jest" />

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { UserThrottlerGuard } from '../guards/user-throttler.guard';
import { ClientIpThrottlerGuard } from '../guards/client-ip-throttler.guard';
import { PushSecretGuard } from '../guards/push-secret.guard';
import { PushSecretThrottlerGuard } from '../guards/push-secret-throttler.guard';
import { PushController } from './push.controller';
import { PushToken } from '../entities/push-token.entity';
import { QueuedMessage } from '../entities/queued-message.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { GroupMember } from '../entities/group-member.entity';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { MessagingService } from '../services/messaging.service';

/**
 * THIS ROUTE HAD NO TEST, WHICH IS HOW IT SPENT A MONTH RETURNING 400 BEFORE THE WELCOME.
 *
 * `push.controller.commits.spec.ts` covers `mls/push/commits`, a different endpoint on the same
 * controller, and its existence was mistaken for coverage of the background re-add. The assertion
 * that matters here is the first one: the commit reaches `validateCommit` as `proto`. Every other
 * case exists so that a future change cannot restore the broadcast-without-validation branch that
 * was deleted with this fix.
 */
describe('PushController - sendWelcomeAndCommitPush (background re-add)', () => {
  let controller: PushController;

  // sha256('sekret') - the stored secret is the hash, the header carries the plaintext.
  const STORED_SECRET = 'bb757689c39373a6cac9ef6ba55616c6249d7500ca4d443f1130c4766453a412';
  const AUTH = 'PushSecret sekret';

  const pushTokenRepo = { findOne: jest.fn(), update: jest.fn() };
  const groupMemberRepo = { findOne: jest.fn() };
  const validateCommit = jest.fn();
  const answerIfAlreadyAccepted = jest.fn();
  const sendWelcome = jest.fn();
  const sendMessage = jest.fn();
  const renotify = jest.fn();
  const redisEval = jest.fn();
  const markers = new Map<string, Set<string>>();
  let lockReleased = 1;
  const renotifyAfterPhoneRefusal = jest.fn();
  const assertCallerActsOnGroup = jest.fn();
  const messagingService = {
    renotifyAfterPhoneRefusal,
    assertCallerActsOnGroup,
    validateCommit,
    answerIfAlreadyAccepted,
    sendWelcome,
    sendMessage,
    renotifyCurrentMembersOfStaleAdd: renotify,
  } as unknown as MessagingService;

  const emptyRepo = () => ({ findOne: jest.fn(), find: jest.fn(), save: jest.fn() });

  const body = {
    userId: 'u1',
    deviceId: 'd1',
    groupId: 'g1',
    targetUserId: 'u2',
    targetDeviceId: 'd2',
    welcomePayload: 'V0VMQ09NRQ==',
    ratchetTreePayload: 'VFJFRQ==',
    commitPayload: 'Q09NTUlU',
    baseEpoch: 7,
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    pushTokenRepo.findOne.mockResolvedValue({ pushSecret: STORED_SECRET });
    groupMemberRepo.findOne.mockResolvedValue({ groupId: 'g1', userId: 'u2' });
    validateCommit.mockResolvedValue({ accepted: true, newEpoch: 8, currentEpoch: 7 });
    answerIfAlreadyAccepted.mockResolvedValue(null);
    sendWelcome.mockResolvedValue(undefined);
    sendMessage.mockResolvedValue(undefined);
    renotify.mockResolvedValue({ woken: 0, reason: 'woken' });
    // A tiny stateful double: the marker is a key written by `set` and taken (once) by its Lua; every
    // other script (the add-lock release) answers 1 unless a test says it did not take effect.
    markers.clear();
    lockReleased = 1;
    redisEval.mockImplementation(
      async (script: string, _n: number, key: string, ...rest: unknown[]) => {
        if (script.includes("redis.call('scard', KEYS[1])")) {
          // The add script: bounded, atomic SADD + EXPIRE (its contract, re-implemented here).
          const member = rest[0] as string;
          const max = Number(rest[1]);
          const set = markers.get(key) ?? new Set<string>();
          if (!set.has(member) && set.size >= max) return -1;
          set.add(member);
          markers.set(key, set);
          return set.size;
        }
        if (script.includes("redis.call('smembers', KEYS[1])")) {
          const v = [...(markers.get(key) ?? [])];
          markers.delete(key);
          return v;
        }
        return lockReleased;
      }
    );
    renotifyAfterPhoneRefusal.mockResolvedValue({ woken: 1, reason: 'woken' });
    assertCallerActsOnGroup.mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      controllers: [PushController],
      providers: [
        { provide: getRepositoryToken(PushToken), useValue: pushTokenRepo },
        { provide: getRepositoryToken(QueuedMessage), useValue: emptyRepo() },
        { provide: getRepositoryToken(KeyPackage), useValue: emptyRepo() },
        { provide: getRepositoryToken(GroupMember), useValue: groupMemberRepo },
        {
          provide: 'REDIS_CLIENT',
          useValue: { eval: redisEval },
        },
        { provide: MessagingService, useValue: messagingService },
      ],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(UserThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(ClientIpThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(PushSecretGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(PushSecretThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(HeaderAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get(PushController);
  });

  it('hands the commit to validateCommit as `proto`, WITH the Welcome it stores in the advance', async () => {
    const res = await controller.sendWelcomeAndCommitPush(AUTH, body);

    // THE REGRESSION THIS FILE EXISTS FOR: without `proto`, validateCommit throws a 400 and the
    // Welcome below never happens. Asserted by value, not by presence - the proto is the very
    // commit the gate records AND fans out, so the log holds what every member replays.
    // The committer is the device the PushSecret authenticated, held to the foreground gate.
    expect(validateCommit).toHaveBeenCalledWith(
      {
        groupId: 'g1',
        deviceId: 'd1',
        senderId: 'u1',
        baseEpoch: 7,
        proto: 'Q09NTUlU',
        // The re-added device is recorded with the advance, before its Welcome.
        admits: [{ userId: 'u2', deviceId: 'd2' }],
        // AND ITS WELCOME, stored in the transaction that moves the epoch: an accepted commit
        // always has its Welcome, so there is no second call left to fail after the advance.
        welcome: { userId: 'u2', deviceId: 'd2', payload: 'V0VMQ09NRQ==', ratchetTree: 'VFJFRQ==' },
      },
      'u1',
      // A PUSH IS NO MEMBER'S GESTURE: the gate refuses an ask under the seat lock.
      { mayAnswerAsk: false }
    );
    expect(sendWelcome).not.toHaveBeenCalled();
    // A TYPED ANSWER: the phone installs its staged state on `accepted` and on nothing else.
    expect(res).toEqual({ status: 'accepted', newEpoch: 8 });
  });

  it('publishes the base of the epoch the commit creates WITH the commit, as the foreground does', async () => {
    // COMM-22: the committer is the only device that can export the external-join base for the
    // epoch it creates. Without it the published base stays one epoch behind, and every external
    // join is refused as stale until a member republishes it.
    await controller.sendWelcomeAndCommitPush(AUTH, { ...body, groupInfo: 'R0lORk8=' });

    expect(validateCommit).toHaveBeenCalledWith(
      expect.objectContaining({ proto: 'Q09NTUlU', baseEpoch: 7, groupInfo: 'R0lORk8=' }),
      'u1',
      { mayAnswerAsk: false }
    );
  });

  it('answers a Welcome target the gate refuses with 409 and its typed reason, sending nothing', async () => {
    // Decided BEFORE the epoch moves now, so it is a refusal like any other: the phone discards
    // what it staged and the group never holds a newcomer without a Welcome.
    validateCommit.mockResolvedValue({
      accepted: false,
      reason: 'welcome_target_not_member',
      currentEpoch: 7,
    });

    const refusal = await refusalOf(controller.sendWelcomeAndCommitPush(AUTH, body));

    expect(refusal).toEqual({
      status: 409,
      body: { status: 'rejected', reason: 'welcome_target_not_member', currentEpoch: 7 },
    });
    expect(sendWelcome).not.toHaveBeenCalled();
  });

  it('leaves the fan-out to the gate, so every member receives the commit ONCE', async () => {
    // `validateCommit` fans the accepted commit out itself, under its lock. The route broadcast it
    // a second time, so every member received the same commit twice.
    await controller.sendWelcomeAndCommitPush(AUTH, body);

    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('sends neither Welcome nor broadcast when the gate refuses the committer', async () => {
    validateCommit.mockRejectedValue(
      new ForbiddenException({
        error: 'committer_not_member',
        message: 'this commit is not accepted',
      })
    );

    await expect(controller.sendWelcomeAndCommitPush(AUTH, body)).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(sendWelcome).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('refuses a body with no baseEpoch, and neither validates nor sends anything', async () => {
    // The deleted branch used to treat this as "broadcast without validating", which advanced the
    // real MLS epoch while the commit log gained no row - a hole no later call can refill.
    const legacy = { ...body } as Partial<typeof body>;
    delete legacy.baseEpoch;

    await expect(
      controller.sendWelcomeAndCommitPush(AUTH, legacy as typeof body)
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(validateCommit).not.toHaveBeenCalled();
    expect(sendWelcome).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('refuses a non-finite baseEpoch the same way', async () => {
    await expect(
      controller.sendWelcomeAndCommitPush(AUTH, { ...body, baseEpoch: Number.NaN })
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(validateCommit).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  /** The refusal the route throws, read the way the phone reads it: a status and a body. */
  async function refusalOf(call: Promise<unknown>): Promise<{ status: number; body: unknown }> {
    const thrown = await call.then(
      () => {
        throw new Error('expected a refusal, got an answer');
      },
      (e: unknown) => e
    );
    expect(thrown).toBeInstanceOf(ConflictException);
    const e = thrown as ConflictException;
    return { status: e.getStatus(), body: e.getResponse() };
  }

  it('answers a stale base with 409 and a typed epoch_mismatch, sending nothing', async () => {
    // THE DEFECT: this answered HTTP 201, and the phone, which reads the status code, logged
    // "Welcome sent" for a Welcome that was never sent.
    validateCommit.mockResolvedValue({
      accepted: false,
      reason: 'epoch_mismatch',
      currentEpoch: 9,
    });

    const refusal = await refusalOf(controller.sendWelcomeAndCommitPush(AUTH, body));

    expect(refusal).toEqual({
      status: 409,
      body: { status: 'rejected', reason: 'epoch_mismatch', currentEpoch: 9 },
    });
    expect(sendWelcome).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  describe('a stale refusal wakes the current devices on the refuser add-lock RELEASE, not before', () => {
    const release = () =>
      controller.releaseAddLockPush(AUTH, {
        userId: 'u1',
        deviceId: 'd1',
        groupId: 'g1',
        token: 'tok',
      });
    const refuse = async (reason: string) => {
      validateCommit.mockResolvedValue({ accepted: false, reason, currentEpoch: 9 });
      await refusalOf(controller.sendWelcomeAndCommitPush(AUTH, body));
    };
    const flush = () => new Promise((r) => setImmediate(r));

    it.each(['epoch_mismatch', 'queued_frame_would_strand'])(
      'a %s 409 wakes nobody; the release then wakes exactly once',
      async (reason) => {
        await refuse(reason);
        await flush();
        expect(renotifyAfterPhoneRefusal).not.toHaveBeenCalled();
        expect(renotify).not.toHaveBeenCalled();

        await expect(release()).resolves.toEqual({ released: true });
        await flush();
        await release();
        await flush();

        // The second release finds no marker: taken atomically, once.
        expect(renotifyAfterPhoneRefusal).toHaveBeenCalledTimes(1);
        expect(renotifyAfterPhoneRefusal).toHaveBeenCalledWith(
          'g1',
          { userId: 'u1', deviceId: 'd1' },
          { userId: 'u2', deviceId: 'd2' },
          expect.any(String)
        );
      }
    );

    it('a 409 with no release wakes nobody', async () => {
      await refuse('epoch_mismatch');
      await flush();

      expect(markers.size).toBe(1);
      expect(renotifyAfterPhoneRefusal).not.toHaveBeenCalled();
    });

    it('a release with no marker wakes nobody', async () => {
      await release();
      await flush();

      expect(renotifyAfterPhoneRefusal).not.toHaveBeenCalled();
    });

    it('a release that did not take effect leaves the marker and wakes nobody', async () => {
      await refuse('epoch_mismatch');
      lockReleased = 0;

      await expect(release()).resolves.toEqual({ released: false });
      await flush();

      expect(markers.size).toBe(1);
      expect(renotifyAfterPhoneRefusal).not.toHaveBeenCalled();
    });

    it('a release then the new phone report both ask the service with the same arguments', async () => {
      await refuse('epoch_mismatch');
      await release();
      await flush();
      await controller.reportAdmissionRefusedPush(AUTH, {
        userId: 'u1',
        deviceId: 'd1',
        groupId: 'g1',
        requesterUserId: 'u2',
        requesterDeviceId: 'd2',
        refusal: 'epoch_mismatch',
      });
      await flush();

      // Both doors name the SAME (group, refuser, requester). That the service then wakes ONCE (its
      // once-per-epoch claim) is proved in messaging.stale-add-renotify.spec, not here.
      expect(renotifyAfterPhoneRefusal).toHaveBeenCalledTimes(2);
      const [first, second] = renotifyAfterPhoneRefusal.mock.calls as unknown[][];
      expect(first.slice(0, 3)).toEqual(second.slice(0, 3));
    });

    it('two refusals for two requesters before one release keep both: the release wakes for each', async () => {
      await refuse('epoch_mismatch');
      await refusalOf(
        controller.sendWelcomeAndCommitPush(AUTH, {
          ...body,
          targetUserId: 'u3',
          targetDeviceId: 'd3',
        })
      );
      await release();
      await flush();

      expect(renotifyAfterPhoneRefusal).toHaveBeenCalledTimes(2);
      const asked = (renotifyAfterPhoneRefusal.mock.calls as unknown[][]).map((c) => c[2]);
      expect(asked).toEqual([
        { userId: 'u2', deviceId: 'd2' },
        { userId: 'u3', deviceId: 'd3' },
      ]);
    });

    it('still records the marker when the refusal carries no epoch (it stores none)', async () => {
      validateCommit.mockResolvedValue({ accepted: false, reason: 'epoch_mismatch' });
      await refusalOf(controller.sendWelcomeAndCommitPush(AUTH, body));
      await release();
      await flush();

      expect(renotifyAfterPhoneRefusal).toHaveBeenCalledTimes(1);
    });

    it('bounds the marker at 8 requesters: a ninth is dropped, the first 8 are woken', async () => {
      for (let i = 0; i < 9; i++) {
        validateCommit.mockResolvedValue({
          accepted: false,
          reason: 'epoch_mismatch',
          currentEpoch: 9,
        });
        await refusalOf(
          controller.sendWelcomeAndCommitPush(AUTH, {
            ...body,
            targetUserId: `t${i}`,
            targetDeviceId: `td${i}`,
          })
        );
      }
      await release();
      await flush();

      expect(renotifyAfterPhoneRefusal).toHaveBeenCalledTimes(8);
    });
  });

  it('answers a commit racing another with 409 and a typed concurrent_commit', async () => {
    validateCommit.mockResolvedValue({
      accepted: false,
      reason: 'concurrent_commit',
      currentEpoch: 7,
    });

    const refusal = await refusalOf(controller.sendWelcomeAndCommitPush(AUTH, body));

    expect(refusal).toEqual({
      status: 409,
      body: { status: 'rejected', reason: 'concurrent_commit', currentEpoch: 7 },
    });
    expect(sendWelcome).not.toHaveBeenCalled();
  });

  it('answers a target who is not a member with 409 and a typed not_a_member, validating nothing', async () => {
    groupMemberRepo.findOne.mockResolvedValue(null);

    const refusal = await refusalOf(controller.sendWelcomeAndCommitPush(AUTH, body));

    expect(refusal).toEqual({ status: 409, body: { status: 'rejected', reason: 'not_a_member' } });
    // The commit log was asked for THESE bytes from THIS device at THIS base, and held none.
    expect(answerIfAlreadyAccepted).toHaveBeenCalledWith(
      'g1',
      7,
      'Q09NTUlU',
      'd1',
      expect.stringMatching(/^bg-wlc-/)
    );
    expect(validateCommit).not.toHaveBeenCalled();
    expect(sendWelcome).not.toHaveBeenCalled();
  });

  it('answers a RETRY of an accepted commit as accepted, though the target was removed in between', async () => {
    // The first POST landed (the Add, the Welcome), its answer was lost, the target was removed,
    // and the connection retried the same bytes: `not_a_member` here would make the phone clear a
    // stage the group holds.
    groupMemberRepo.findOne.mockResolvedValue(null);
    answerIfAlreadyAccepted.mockResolvedValue({ accepted: true, newEpoch: 8, duplicate: true });

    const res = await controller.sendWelcomeAndCommitPush(AUTH, body);

    expect(res).toEqual({ status: 'accepted', newEpoch: 8 });
    // Nothing is validated, advanced or fanned out again: the first acceptance did all of it.
    expect(validateCommit).not.toHaveBeenCalled();
    expect(sendWelcome).not.toHaveBeenCalled();
  });

  it("answers a target whose seat is a link's ask with 409 and a typed awaiting_admission, validating nothing", async () => {
    // A removed member's leaf outlived the removal and they rejoined by link: a push must not be
    // the member's Accept the gate would read it as.
    groupMemberRepo.findOne.mockResolvedValue({
      groupId: 'g1',
      userId: 'u2',
      awaitingAdmission: true,
    });

    const refusal = await refusalOf(controller.sendWelcomeAndCommitPush(AUTH, body));

    expect(refusal).toEqual({
      status: 409,
      body: { status: 'rejected', reason: 'awaiting_admission' },
    });
    expect(validateCommit).not.toHaveBeenCalled();
    expect(sendWelcome).not.toHaveBeenCalled();
  });

  it('answers a RETRY of an accepted commit as accepted, though the target was removed and re-invited by link in between', async () => {
    // The first POST landed, its answer was lost, the target was removed and asked back by link
    // (the seat now awaits admission): `awaiting_admission` here would make the phone clear a stage
    // the group holds, exactly as `not_a_member` would.
    groupMemberRepo.findOne.mockResolvedValue({
      groupId: 'g1',
      userId: 'u2',
      awaitingAdmission: true,
    });
    answerIfAlreadyAccepted.mockResolvedValue({ accepted: true, newEpoch: 8, duplicate: true });

    const res = await controller.sendWelcomeAndCommitPush(AUTH, body);

    expect(res).toEqual({ status: 'accepted', newEpoch: 8 });
    expect(answerIfAlreadyAccepted).toHaveBeenCalledWith(
      body.groupId,
      body.baseEpoch,
      body.commitPayload,
      body.deviceId,
      expect.any(String)
    );
    expect(validateCommit).not.toHaveBeenCalled();
    expect(sendWelcome).not.toHaveBeenCalled();
  });

  it('asks the commit log nothing for a seat that may be added, and lets the gate decide', async () => {
    await controller.sendWelcomeAndCommitPush(AUTH, body);
    expect(answerIfAlreadyAccepted).not.toHaveBeenCalled();
    expect(validateCommit).toHaveBeenCalled();
  });

  it("answers the gate's own awaiting_admission (a link ask written after the route's read) as a typed 409", async () => {
    validateCommit.mockResolvedValue({
      accepted: false,
      currentEpoch: 7,
      reason: 'awaiting_admission',
    });

    const refusal = await refusalOf(controller.sendWelcomeAndCommitPush(AUTH, body));

    expect(refusal).toEqual({
      status: 409,
      body: { status: 'rejected', reason: 'awaiting_admission', currentEpoch: 7 },
    });
    expect(sendWelcome).not.toHaveBeenCalled();
  });

  it("answers the gate's queued_frame_would_strand as a typed 409, sending no Welcome", async () => {
    validateCommit.mockResolvedValue({
      accepted: false,
      currentEpoch: 7,
      reason: 'queued_frame_would_strand',
    });

    const refusal = await refusalOf(controller.sendWelcomeAndCommitPush(AUTH, body));

    expect(refusal).toEqual({
      status: 409,
      body: { status: 'rejected', reason: 'queued_frame_would_strand', currentEpoch: 7 },
    });
    expect(sendWelcome).not.toHaveBeenCalled();
  });

  describe('mls/push/admission-refused (the phone refused before sending a commit)', () => {
    const report = {
      userId: 'u1',
      deviceId: 'd1',
      groupId: 'g1',
      requesterUserId: 'u2',
      requesterDeviceId: 'd2',
      refusal: 'catch-up-too-far',
    };

    it.each([
      'catch-up-too-far',
      'queued-frame-would-strand',
      'epoch_mismatch',
      'queued_frame_would_strand',
    ])(
      'wakes the current devices for %s, naming the refusing device and the requester',
      async (refusal) => {
        const res = await controller.reportAdmissionRefusedPush(AUTH, { ...report, refusal });

        expect(res).toEqual({ status: 'reported' });
        await new Promise((r) => setImmediate(r));
        expect(assertCallerActsOnGroup).toHaveBeenCalledWith(expect.any(String), 'g1', 'u1');
        expect(renotifyAfterPhoneRefusal).toHaveBeenCalledWith(
          'g1',
          { userId: 'u1', deviceId: 'd1' },
          { userId: 'u2', deviceId: 'd2' },
          expect.any(String)
        );
      }
    );

    it('answers at once while the wake is still pending', async () => {
      renotifyAfterPhoneRefusal.mockReturnValue(new Promise(() => {}));

      await expect(controller.reportAdmissionRefusedPush(AUTH, report)).resolves.toEqual({
        status: 'reported',
      });
    });

    it('refuses a refusal kind off the allowlist and wakes nobody', async () => {
      await expect(
        controller.reportAdmissionRefusedPush(AUTH, { ...report, refusal: 'newcomer' })
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(renotifyAfterPhoneRefusal).not.toHaveBeenCalled();
    });

    it('wakes nobody for a caller who is not a member of the group', async () => {
      assertCallerActsOnGroup.mockRejectedValue(new ForbiddenException('no'));
      await expect(controller.reportAdmissionRefusedPush(AUTH, report)).rejects.toBeInstanceOf(
        ForbiddenException
      );
      expect(renotifyAfterPhoneRefusal).not.toHaveBeenCalled();
    });

    it('refuses a wrong PushSecret and reaches nothing', async () => {
      await expect(
        controller.reportAdmissionRefusedPush('PushSecret wrong-one', report)
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(renotifyAfterPhoneRefusal).not.toHaveBeenCalled();
    });
  });

  it('refuses a wrong PushSecret and reaches nothing', async () => {
    await expect(
      controller.sendWelcomeAndCommitPush('PushSecret wrong-one', body)
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(validateCommit).not.toHaveBeenCalled();
    expect(sendWelcome).not.toHaveBeenCalled();
  });

  it('refuses an empty commitPayload rather than validating an empty proto', async () => {
    await expect(
      controller.sendWelcomeAndCommitPush(AUTH, { ...body, commitPayload: '' })
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(validateCommit).not.toHaveBeenCalled();
  });
});
