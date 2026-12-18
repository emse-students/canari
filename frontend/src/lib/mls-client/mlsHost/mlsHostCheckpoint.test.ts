/**
 * THE WORKER'S DURABILITY WIRING (`mlsHostCheckpoint.ts`), on the REAL persister registry and lead holds:
 * a final checkpoint that has no persister to ask is an error, never a logged success; the persister of
 * a destroyed service is forgotten, so a re-elected worker's second service never checkpoints through it;
 * the worker entry wires all three.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { resetLeadHoldsForTests, takeLeadHold } from '../leadHolds';
import {
  activeMlsStatePersister,
  registerMlsStatePersister,
  unregisterMlsStatePersister,
} from '../mlsStatePersisterRegistry';
import type { MlsStatePersister } from '../mlsStatePersister';
import {
  MlsHostNoPersisterError,
  flushWorkerCheckpoint,
  forgetWorkerPersister,
  settleWorkerLeadHolds,
} from './mlsHostCheckpoint';
import { createMlsHostServiceRunner } from './mlsHostService';

const fakePersister = (flush: () => Promise<void>) =>
  ({ flushEncrypted: flush }) as unknown as MlsStatePersister;

afterEach(() => {
  unregisterMlsStatePersister();
  resetLeadHoldsForTests();
});

describe('the final checkpoint of the worker', () => {
  it('is refused, typed, when no persister is registered - and the runner accuses it at error instead of logging a success', async () => {
    await expect(flushWorkerCheckpoint()).rejects.toBeInstanceOf(MlsHostNoPersisterError);
    const logs: string[] = [];
    const runner = createMlsHostServiceRunner({
      create: async () =>
        ({
          pauseSocket: () => undefined,
          destroy: () => undefined,
          exportSecret: async () => 1,
        }) as unknown as IMlsService,
      log: (l) => logs.push(l),
      flushCheckpoint: flushWorkerCheckpoint,
    });
    await runner.run({ member: 'exportSecret', args: [] }, {});
    await runner.close('handed-over');
    expect(logs.some((l) => l.includes('ERROR') && l.includes('checkpoint flush failed'))).toBe(
      true
    );
    expect(logs.some((l) => l.includes('checkpoint flushed'))).toBe(false);
  });

  it('flushes the registered persister', async () => {
    const flush = vi.fn(async () => undefined);
    registerMlsStatePersister(fakePersister(flush));
    await flushWorkerCheckpoint();
    expect(flush).toHaveBeenCalledTimes(1);
  });
});

describe('the persister of a destroyed service', () => {
  it('is forgotten at the destroy, so a re-elected worker never checkpoints through it', async () => {
    const flushFirst = vi.fn(async () => undefined);
    registerMlsStatePersister(fakePersister(flushFirst));
    const runner = createMlsHostServiceRunner({
      create: async () =>
        ({
          pauseSocket: () => undefined,
          destroy: () => undefined,
          exportSecret: async () => 1,
        }) as unknown as IMlsService,
      log: () => undefined,
      flushCheckpoint: flushWorkerCheckpoint,
      afterDestroy: forgetWorkerPersister,
    });
    await runner.run({ member: 'exportSecret', args: [] }, {});
    await runner.close('handed-over');
    expect(flushFirst).toHaveBeenCalledTimes(1);
    expect(activeMlsStatePersister()).toBeNull();
    runner.reopen();
    await expect(flushWorkerCheckpoint()).rejects.toBeInstanceOf(MlsHostNoPersisterError);
    expect(flushFirst).toHaveBeenCalledTimes(1);
  });
});

describe('the commits a service started itself', () => {
  it('are waited for: settleWorkerLeadHolds resolves only when the last lead hold is released', async () => {
    const release = takeLeadHold('replanOwedInvitations');
    let settled = false;
    const waiting = settleWorkerLeadHolds().then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    release();
    await waiting;
    expect(settled).toBe(true);
  });
});

describe('the worker entry', () => {
  it('wires the flusher, the persister reset and the commit barrier into its runner', () => {
    const source = readFileSync(
      join(import.meta.dirname, '../../workers/mlsHost.sharedworker.ts'),
      'utf8'
    );
    expect(source).toMatch(/flushCheckpoint:\s*flushWorkerCheckpoint/);
    expect(source).toMatch(/afterDestroy:\s*forgetWorkerPersister/);
    expect(source).toMatch(/settleLeadHolds:\s*settleWorkerLeadHolds/);
  });
});
