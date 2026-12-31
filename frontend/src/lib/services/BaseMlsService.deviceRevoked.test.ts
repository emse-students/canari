// @vitest-environment happy-dom
// Same import-cycle break as the other BaseMlsService specs (auth store -> composables ->
// mlsService -> subclasses -> BaseMlsService).
vi.mock('$lib/services/TauriMlsService', () => ({ TauriMlsService: class {} }));
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));

import { CheckpointTurns } from '$lib/mls-client/checkpointTurns';
import { BaseMlsService } from './BaseMlsService';
import { RowsOwedLedger } from '$lib/mls-client/rowsOwed';
import {
  MAX_REFUSED_ROTATION_RELOADS,
  REFUSED_ROTATION_RELOADS_KEY,
} from '$lib/mls-client/refusedRotationReloads';
import { createMlsStatePersister } from '$lib/mls-client/mlsStatePersister';
import { setMlsSessionLostHandler } from '$lib/mls-client/mlsSessionLoss';
import type { IMlsService } from '$lib/mls-client';
import { keyPackageWaitFields } from './BaseMlsService.keyPackageFixture';
import { DeviceRevokedByOwnerError, DeviceRevokedError } from '$lib/mls-client/mlsDeliveryApi';
import { MlsStateWriteRefusedError, type MlsStateWriteLatch } from '$lib/utils/hex';
import { dismissToast, toastStore } from '$lib/stores/toast.svelte';
import { m } from '$lib/paraglide/messages';
import { rotationFailureCount } from '$lib/mls-client/identityRotationFailures';
import { pageServiceEnvironment } from '$lib/mls-client/pageServiceEnvironment';
import { stageAckOwed } from '$lib/mls-client/ackOwedLedger';
import {
  STATE_LEDGER,
  hydrateStateLedgers,
  resetStateLedgersForTests,
  takeStagedStateLedgers,
} from '$lib/mls-client/stateLedgers';

/**
 * Guards the recovery from a server-side revocation.
 *
 * Deleting a device denylists its id for good, while `resolveDeviceId` deliberately hands the same
 * id back after a reinstall. The server used to accept that re-registration and then filter the
 * device out of its own list forever - registered, invisible and never invitable, with no error
 * anywhere. It now refuses, and the only cure is to become a new device.
 */
function makeCtx(overrides: Record<string, unknown> = {}) {
  return {
    environment: pageServiceEnvironment,
    userId: 'u',
    parkWhileHandedOff: async () => {},
    enterHandOffGate: async () => () => {},
    rotateDeviceIdentityBody: (BaseMlsService.prototype as unknown as Record<string, unknown>)
      .rotateDeviceIdentityBody,
    deviceId: 'd-revoked',
    delivery: { userId: 'u', deviceId: 'd-revoked' },
    generateDeviceId: vi.fn().mockReturnValue('d-fresh'),
    loadStateWithKey: vi.fn().mockResolvedValue(undefined),
    persistCheckpoint: vi.fn().mockResolvedValue(undefined),
    deleteDevice: vi.fn().mockResolvedValue(undefined),
    endDocumentAfterRefusedRotation: vi.fn(),
    // The burns owed to epochs ahead of the state: a rotation drops them with the ledger.
    owedSendBurns: new Map(),
    appliedAwaitingAck: new Map<string, number>(),
    ackOwedFromState: new Set<string>(),
    unprovenSendRatchets: new Set(),
    owedBurnInFlight: new Map(),
    sendRatchetsNotDurable: BaseMlsService.prototype['sendRatchetsNotDurable'],
    // Real rotation: the assertions below are about what it does.
    rotateDeviceIdentity: BaseMlsService.prototype['rotateDeviceIdentity'],
    loadFreshStateReplacingUnopened: BaseMlsService.prototype['loadFreshStateReplacingUnopened'],
    // The rotation's socket seams (`BaseMlsService.socketRotation.test.ts` owns them): no socket here.
    reopenGatewaySocketAfterRotation: vi.fn(),
    retireAbandonedIds: BaseMlsService.prototype['retireAbandonedIds'],
    deleteAbandonedDevice: BaseMlsService.prototype['deleteAbandonedDevice'],
    gatewaySocketSettled: BaseMlsService.prototype['gatewaySocketSettled'],
    isWsOpen: () => false,
    socketStepsPending: 0,
    ...keyPackageWaitFields(),
    ...overrides,
  };
}

const generateKeyPackage = (ctx: unknown): Promise<Uint8Array> =>
  (
    BaseMlsService.prototype as unknown as {
      generateKeyPackage(k: string): Promise<Uint8Array>;
    }
  ).generateKeyPackage.call(ctx, 'key-b64');

describe('BaseMlsService.generateKeyPackage on a revoked device', () => {
  beforeEach(() => localStorage.clear());

  /**
   * AN OWNER'S REVOCATION IS NEVER A RE-ENROLMENT, whether the device learns it from the frame or
   * from this refusal. It goes to the revocation handler (confirm with the server, then sign out and
   * wipe) and the round fails - no id is minted, nothing moves, nothing is deleted.
   */
  it.each([
    ['stated by the server', true],
    ['not stated - an older server, read as the owner', false],
  ])(
    'an owner revocation (%s) never rotates, and hands the device to the wipe',
    async (_l, stated) => {
      const impl = vi.fn().mockRejectedValue(new DeviceRevokedByOwnerError('d-revoked', stated));
      const onRevoked = vi.fn();
      const ctx = makeCtx({
        generateKeyPackageImpl: impl,
        rotateDeviceIdentity: vi.fn(),
        deviceRevokedCallback: onRevoked,
        reportRevokedByOwner: BaseMlsService.prototype['reportRevokedByOwner'],
      });
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(generateKeyPackage(ctx)).rejects.toBeInstanceOf(DeviceRevokedByOwnerError);

      expect(ctx.rotateDeviceIdentity).not.toHaveBeenCalled();
      expect(onRevoked).toHaveBeenCalledTimes(1);
      expect(ctx.deviceId).toBe('d-revoked');
      expect(localStorage.getItem('mls_device_id_u')).toBeNull();
      expect(ctx.deleteDevice).not.toHaveBeenCalled();
      expect(impl).toHaveBeenCalledTimes(1);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('REVOKED BY ITS OWNER'));
      error.mockRestore();
    }
  );

  it('an owner revocation with no handler wired yet still never rotates, and says who wipes', async () => {
    const impl = vi.fn().mockRejectedValue(new DeviceRevokedByOwnerError('d-revoked', true));
    const ctx = makeCtx({
      generateKeyPackageImpl: impl,
      rotateDeviceIdentity: vi.fn(),
      deviceRevokedCallback: null,
      reportRevokedByOwner: BaseMlsService.prototype['reportRevokedByOwner'],
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(generateKeyPackage(ctx)).rejects.toBeInstanceOf(DeviceRevokedByOwnerError);

    expect(ctx.rotateDeviceIdentity).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('login revocation gate'));
    error.mockRestore();
  });

  it('re-enrols under a fresh id and publishes again', async () => {
    const published = new Uint8Array([9]);
    const impl = vi
      .fn()
      .mockRejectedValueOnce(new DeviceRevokedError('d-revoked'))
      .mockResolvedValueOnce(published);
    const ctx = makeCtx({ generateKeyPackageImpl: impl });

    await expect(generateKeyPackage(ctx)).resolves.toBe(published);

    expect(ctx.deviceId).toBe('d-fresh');
    expect(ctx.delivery.deviceId).toBe('d-fresh');
    // Persisted before anything else may fail: a new id in localStorage next to the old state is
    // what made the identity churn self-sustaining.
    expect(localStorage.getItem('mls_device_id_u')).toBe('d-fresh');
    // The rotation's write ends the document if it is refused - see the latch cases below.
    expect(ctx.persistCheckpoint).toHaveBeenCalledWith({ endsDocumentOnRefusal: true });
    expect(ctx.deleteDevice).toHaveBeenCalledWith('u', 'd-revoked', 'retired');
    expect(impl).toHaveBeenCalledTimes(2);
  });

  /**
   * THE ACK-OWED IDS BELONG TO THE ABANDONED DEVICE'S QUEUE: another device id never receives those
   * frames, so a rotation that carried them into the new identity's state would ack ids that are not
   * its own (a no-op at best, a wrong ack at worst). The seen marks describe frames the ACCOUNT has
   * read and are carried; the in-memory owed sets are dropped with the ledger.
   */
  it('a rotation does not carry ack-owed into the new identity state, and carries the seen marks', async () => {
    resetStateLedgersForTests();
    hydrateStateLedgers('u', {
      [STATE_LEDGER.ackOwed]: JSON.stringify(['q1', 'q2']),
      [STATE_LEDGER.seen('g')]: JSON.stringify(['fp-read']),
    });
    const impl = vi
      .fn()
      .mockRejectedValueOnce(new DeviceRevokedError('d-revoked'))
      .mockResolvedValueOnce(new Uint8Array([9]));
    const handed: Array<Record<string, string | null> | undefined> = [];
    const ctx = makeCtx({
      generateKeyPackageImpl: impl,
      appliedAwaitingAck: new Map([['q3', 1]]),
      ackOwedFromState: new Set(['q1', 'q2']),
      persistCheckpoint: vi.fn().mockImplementation(async () => {
        // What the rotation itself staged, BEFORE the checkpoint's own staging (a mutation that
        // carries the ledger shows here, since the production staging below would overwrite it).
        handed.push(takeStagedStateLedgers('u'));
        // Then what `stageCheckpointLedgers` adds in production: the owed sets, now empty, so a
        // value still in the view is REMOVED (`null`), never rewritten.
        stageAckOwed('u', [...ctx.ackOwedFromState, ...ctx.appliedAwaitingAck.keys()]);
        handed.push(takeStagedStateLedgers('u'));
      }),
    });

    await generateKeyPackage(ctx);

    expect(handed).toHaveLength(2);
    expect(handed[0]).not.toHaveProperty(STATE_LEDGER.ackOwed);
    expect(handed[0]).toHaveProperty(STATE_LEDGER.seen('g'));
    expect(handed[1]?.[STATE_LEDGER.ackOwed] ?? null).toBeNull();
    expect(ctx.appliedAwaitingAck.size).toBe(0);
    expect(ctx.ackOwedFromState.size).toBe(0);
    resetStateLedgersForTests();
  });

  it('retries exactly once - a second refusal is a server bug, not a rotation loop', async () => {
    const impl = vi.fn().mockRejectedValue(new DeviceRevokedError('d-revoked'));
    const ctx = makeCtx({ generateKeyPackageImpl: impl });

    await expect(generateKeyPackage(ctx)).rejects.toBeInstanceOf(DeviceRevokedError);
    expect(impl).toHaveBeenCalledTimes(2);
  });

  /**
   * THE ROUND'S CALLER LOGS AND CARRIES ON (`syncConnectionAfterWsOpen`), so a refused re-enrolment
   * that only rolled the ids back left the session RUNNING on a fresh, groupless client under the
   * revoked id: every later round rotated again, and once this tab's counter passed the other's the
   * fresh state was written next to the old stored id - the churn the rotation exists to prevent.
   * The document is ended instead, and nothing shared names the fresh identity.
   */
  it('ENDS the document, nothing shared moved, when the re-enrolment checkpoint is REFUSED', async () => {
    const impl = vi.fn().mockRejectedValue(new DeviceRevokedError('d-revoked'));
    const ctx = makeCtx({
      generateKeyPackageImpl: impl,
      persistCheckpoint: vi.fn().mockRejectedValue(new MlsStateWriteRefusedError('stale')),
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(generateKeyPackage(ctx)).rejects.toBeInstanceOf(MlsStateWriteRefusedError);
    error.mockRestore();
    expect(ctx.endDocumentAfterRefusedRotation).toHaveBeenCalledTimes(1);
    // The ids in memory agree with the client in memory until the reload replaces both.
    expect(ctx.deviceId).toBe('d-fresh');
    expect(localStorage.getItem('mls_device_id_u')).toBeNull();
    expect(ctx.deleteDevice).not.toHaveBeenCalled();
    expect(impl).toHaveBeenCalledTimes(1);
  });

  /**
   * ANY OTHER FAILED ROTATION LOSES THE SESSION, NAMED FOR WHAT IT IS. A checkpoint that failed (a full
   * disk) says nothing about the native slot - and web has none - so it is reported as a failed
   * rotation, never as an empty slot; the outcome is the same local one (the PIN gate).
   */
  it('does not end the document for a rotation that failed for any other reason - it reports a failed rotation', async () => {
    const lost = vi.fn();
    setMlsSessionLostHandler(lost);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const impl = vi.fn().mockRejectedValue(new DeviceRevokedError('d-revoked'));
      const ctx = makeCtx({
        generateKeyPackageImpl: impl,
        persistCheckpoint: vi.fn().mockRejectedValue(new Error('quota exceeded')),
      });

      await expect(generateKeyPackage(ctx)).rejects.toThrow('quota exceeded');
      expect(ctx.endDocumentAfterRefusedRotation).not.toHaveBeenCalled();
      expect(lost).toHaveBeenCalledWith('identity rotation failed');
    } finally {
      setMlsSessionLostHandler(null);
      error.mockRestore();
    }
  });

  it('counts a rotation that failed for any other reason, one more each time', async () => {
    setMlsSessionLostHandler(vi.fn());
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const expected of [1, 2]) {
        const ctx = makeCtx({
          generateKeyPackageImpl: vi.fn().mockRejectedValue(new DeviceRevokedError('d-revoked')),
          persistCheckpoint: vi.fn().mockRejectedValue(new Error('quota exceeded')),
        });
        await expect(generateKeyPackage(ctx)).rejects.toThrow('quota exceeded');
        expect(rotationFailureCount('u')).toBe(expected);
      }
    } finally {
      setMlsSessionLostHandler(null);
      error.mockRestore();
      warn.mockRestore();
    }
  });

  /**
   * A ROTATION WHOSE LOAD FOUND NO NATIVE SESSION LOSES THE SESSION, AND SAYS SO. The native side
   * answered `MLS_MANAGER_ABSENT` after the client's id had moved: the old identity is no longer
   * installed and the new one never was, so carrying on leaves a signed-in screen whose every MLS
   * command is refused. The loss is reported - the shell reopens the session at the PIN gate - and the
   * id on disk is still the old one, which is what that unlock reopens.
   */
  it('reports the empty native slot when the re-enrolment load says so, the stored id untouched', async () => {
    const lost = vi.fn();
    setMlsSessionLostHandler(lost);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const ctx = makeCtx({
        generateKeyPackageImpl: vi.fn().mockRejectedValue(new DeviceRevokedError('d-revoked')),
        loadStateWithKey: vi.fn().mockRejectedValue('MLS_MANAGER_ABSENT: install failed'),
      });

      await expect(generateKeyPackage(ctx)).rejects.toThrow('install failed');

      expect(lost).toHaveBeenCalledWith('identity rotation found no native session');
      expect(ctx.endDocumentAfterRefusedRotation).not.toHaveBeenCalled();
      expect(localStorage.getItem('mls_device_id_u')).toBeNull();
    } finally {
      setMlsSessionLostHandler(null);
      error.mockRestore();
    }
  });

  /**
   * THE LATCH MUST NOT DEPEND ON THE VERSION GUARD'S ANSWER. Modelled here as the guard decided
   * until 2026-12-05, by counter alone - the weakest guard the latch has had to hold against: a
   * capture is tagged with this document's next version, and stored only when it is above the
   * stored one. Refused at the SAME version, the very next capture is one above and lands; refused
   * one BEHIND, the next is refused and the one after lands - each time the fresh, groupless client
   * over the other document's good state, next to the old stored id.
   */
  describe.each([
    ['at the same version', 10, 10],
    ['one version behind', 10, 9],
  ] as const)('after a rotation refused %s', (_case, storedByOther, ourFirstVersion) => {
    const outcome = 'stale';
    function guardedCtx() {
      let next = ourFirstVersion;
      const written: number[] = [];
      /** A capture's off-thread seal, held on a promise per version when a test needs to. */
      const seals = new Map<number, Promise<void>>();
      // As `WebMlsService.writeCheckpoint` + `hex.ts` decide: capture, seal, then at the put the
      // latch, then the guard - whose refusal ends the document when the write says so.
      const writeCheckpoint = vi.fn(async (_key: string, latch: MlsStateWriteLatch) => {
        const v = next++;
        await seals.get(v);
        if (latch.isEnded()) throw new MlsStateWriteRefusedError('ended');
        if (v <= storedByOther) {
          latch.endOnRefusal?.();
          throw new MlsStateWriteRefusedError('stale');
        }
        written.push(v);
      });
      const changeDeviceKeyImpl = vi.fn().mockResolvedValue(undefined);
      // The real seams: the latch is checked where every write of a live client passes.
      const seams = {
        persistCheckpoint: BaseMlsService.prototype.persistCheckpoint,
        holdRowsForExport: BaseMlsService.prototype['holdRowsForExport'],
        checkpointBody: BaseMlsService.prototype['checkpointBody'],
        checkpointTurns: new CheckpointTurns(),
        rowsOwed: new RowsOwedLedger(),
        bulkIngestObservers: [],
        changeDeviceKey: BaseMlsService.prototype.changeDeviceKey,
      };
      const ctx = makeCtx({
        generateKeyPackageImpl: vi.fn().mockRejectedValue(new DeviceRevokedError('d-revoked')),
        writeCheckpoint,
        changeDeviceKeyImpl,
        currentDeviceKeyB64: 'key-b64',
        ...seams,
      }) as ReturnType<typeof makeCtx> & typeof seams;
      return { ctx, written, writeCheckpoint, changeDeviceKeyImpl, seals };
    }

    it('a flight PAST its start check when the rotation is refused is refused at its put', async () => {
      const { ctx, written, writeCheckpoint, seals } = guardedCtx();
      let releaseRotation!: () => void;
      let releaseFlight!: () => void;
      seals.set(ourFirstVersion, new Promise<void>((r) => (releaseRotation = r)));
      seals.set(ourFirstVersion + 1, new Promise<void>((r) => (releaseFlight = r)));
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const round = generateKeyPackage(ctx);
      // The rotation has captured the fresh client and is sealing it.
      await vi.waitFor(() => expect(writeCheckpoint).toHaveBeenCalledTimes(1));
      // A watchdog checkpoint starts now: the latch is still clear, so it captures (one version
      // above) and seals too.
      const flight = ctx.persistCheckpoint();
      await vi.waitFor(() => expect(writeCheckpoint).toHaveBeenCalledTimes(2));

      releaseRotation();
      await expect(round).rejects.toMatchObject({ outcome });
      releaseFlight();
      await expect(flight).rejects.toMatchObject({ outcome: 'ended' });

      expect(written).toEqual([]);
      error.mockRestore();
      warn.mockRestore();
    });

    it('no later checkpoint, persister flight or re-seal of this document is ever written', async () => {
      const { ctx, written, writeCheckpoint, changeDeviceKeyImpl } = guardedCtx();
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await expect(generateKeyPackage(ctx)).rejects.toMatchObject({ outcome });
      expect(ctx.endDocumentAfterRefusedRotation).toHaveBeenCalledTimes(1);

      // What runs between the reload and the unload: a watchdog's direct checkpoint, the
      // persister's flights (each failure re-raises its dirty flag, so it tries again), a re-seal.
      const persister = createMlsStatePersister({
        mlsService: ctx as unknown as IMlsService,
      });
      for (let i = 0; i < 3; i++) {
        await expect(ctx.persistCheckpoint()).rejects.toMatchObject({ outcome: 'ended' });
        persister.scheduleDeferred();
        await expect(persister.flushEncrypted()).rejects.toMatchObject({ outcome: 'ended' });
      }
      await expect(ctx.changeDeviceKey('new-key')).rejects.toMatchObject({ outcome: 'ended' });

      expect(written).toEqual([]);
      // Only the rotation's own capture ever reached the guard.
      expect(writeCheckpoint).toHaveBeenCalledTimes(1);
      expect(changeDeviceKeyImpl).not.toHaveBeenCalled();
      // ONE line for the event, the rotation's: every refused write after it is silent.
      expect(error).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('REFUSED'))).toEqual([]);
      error.mockRestore();
      warn.mockRestore();
    });
  });

  describe('the reload a refused rotation costs is bounded per tab', () => {
    beforeEach(() => {
      sessionStorage.clear();
      // `dismissToast` replaces the list, so iterating the current one is safe.
      for (const toast of toastStore.toasts) dismissToast(toast.id);
    });

    function endingCtx() {
      return {
        environment: pageServiceEnvironment,
        reloadDocument: vi.fn(),
        endDocumentAfterRefusedRotation:
          BaseMlsService.prototype['endDocumentAfterRefusedRotation'],
        tellMemberThisPageEnded: BaseMlsService.prototype['tellMemberThisPageEnded'],
      };
    }

    it(`reloads ${MAX_REFUSED_ROTATION_RELOADS} times in a row, then stops, says so, and TELLS the member`, () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      // Each call is one page: a reload keeps `sessionStorage`, so the count carries across them.
      let last = endingCtx();
      for (let page = 0; page < MAX_REFUSED_ROTATION_RELOADS + 1; page++) {
        last = endingCtx();
        last.endDocumentAfterRefusedRotation();
        expect(last.reloadDocument).toHaveBeenCalledTimes(
          page < MAX_REFUSED_ROTATION_RELOADS ? 1 : 0
        );
        expect(toastStore.toasts).toHaveLength(page < MAX_REFUSED_ROTATION_RELOADS ? 0 : 1);
      }
      expect(error).toHaveBeenCalledWith(expect.stringContaining('NOT reloaded again'));
      // The console is not where a member reads it: the remedy, on screen, with the reload as the
      // member's own gesture - and no close button, or a closed notice leaves a page that looks alive.
      const [toast] = toastStore.toasts;
      expect(toast.message).toBe(m.mls_page_ended_other_tab_writing());
      expect(toast.pinned).toBe(true);
      expect(toast.action?.label).toBe(m.common_reload_button());
      toast.action?.run();
      expect(last.reloadDocument).toHaveBeenCalledTimes(1);
      error.mockRestore();
      warn.mockRestore();
    });

    it('an ordinary published round resets the count, so two refusals hours apart are not "in a row"', async () => {
      sessionStorage.setItem(REFUSED_ROTATION_RELOADS_KEY, String(MAX_REFUSED_ROTATION_RELOADS));
      const ctx = makeCtx({
        generateKeyPackageImpl: vi.fn().mockResolvedValue(new Uint8Array([1])),
      });
      await generateKeyPackage(ctx);
      expect(sessionStorage.getItem(REFUSED_ROTATION_RELOADS_KEY)).toBeNull();
    });

    it('a published round ends a run of failed rotations too: "in a row" holds', async () => {
      localStorage.setItem('mls_rotation_failures_u', '2');
      const ctx = makeCtx({
        generateKeyPackageImpl: vi.fn().mockResolvedValue(new Uint8Array([1])),
      });
      await generateKeyPackage(ctx);
      expect(rotationFailureCount('u')).toBe(0);
    });

    it('a round that fails leaves the count where it is', async () => {
      sessionStorage.setItem(REFUSED_ROTATION_RELOADS_KEY, '1');
      const ctx = makeCtx({ generateKeyPackageImpl: vi.fn().mockRejectedValue(new Error('down')) });
      await expect(generateKeyPackage(ctx)).rejects.toThrow('down');
      expect(sessionStorage.getItem(REFUSED_ROTATION_RELOADS_KEY)).toBe('1');
    });

    it('a rotation that lands resets the count', async () => {
      sessionStorage.setItem(REFUSED_ROTATION_RELOADS_KEY, String(MAX_REFUSED_ROTATION_RELOADS));
      const ctx = makeCtx({
        generateKeyPackageImpl: vi
          .fn()
          .mockRejectedValueOnce(new DeviceRevokedError('d-revoked'))
          .mockResolvedValueOnce(new Uint8Array([1])),
      });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await generateKeyPackage(ctx);
      warn.mockRestore();
      expect(sessionStorage.getItem(REFUSED_ROTATION_RELOADS_KEY)).toBeNull();
    });
  });

  it('leaves any other failure alone, identity untouched', async () => {
    const impl = vi.fn().mockRejectedValue(new Error('network down'));
    const ctx = makeCtx({ generateKeyPackageImpl: impl });

    await expect(generateKeyPackage(ctx)).rejects.toThrow('network down');
    expect(ctx.deviceId).toBe('d-revoked');
    expect(ctx.generateDeviceId).not.toHaveBeenCalled();
    expect(ctx.deleteDevice).not.toHaveBeenCalled();
    expect(impl).toHaveBeenCalledTimes(1);
  });
});
