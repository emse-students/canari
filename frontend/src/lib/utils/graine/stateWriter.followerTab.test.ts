// @vitest-environment happy-dom
const host = vi.hoisted(() => ({ handsOver: true, runsHere: false }));
const handOver = vi.hoisted(() => vi.fn());
vi.mock('$lib/mls-client/mlsGestureHost', () => ({
  mlsGestureHost: () => ({
    kind: 'in-page',
    runsHere: () => host.runsHere,
    handsOver: () => host.handsOver,
    handOver,
  }),
}));
const sealed = vi.hoisted(() => ({ opens: true }));
vi.mock('$lib/mls-client/frameFromAnyTab', () => ({
  sealForHandover: async (bytes: Uint8Array) => ({
    iv: 'iv',
    cipherText: new TextDecoder().decode(bytes),
  }),
  openHandedOver: async (s: { cipherText: string }) =>
    sealed.opens ? new TextEncoder().encode(s.cipherText) : null,
}));
const requireGraineRuntime = vi.hoisted(() => vi.fn());
vi.mock('./runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./runtime')>()),
  requireGraineRuntime,
}));

import { stateWriteExecutors, writeStateRecord, type StateWriteRequest } from './stateWriter';

/**
 * A FOLLOWER TAB'S SEALED-STATE WRITE REACHES THE LEADER (sealed-names E1b): it rides the durable
 * delegation records, never a second channel, and ends as the leader's own write ended.
 */
const request: StateWriteRequest = {
  workspaceId: 'w1',
  scope: { kind: 'community', workspaceId: 'w1' },
  content: { kind: 'community', name: 'BDE', slug: 'bde' },
  basedOnPlainRev: 4,
};

beforeEach(() => {
  host.handsOver = true;
  host.runsHere = false;
  sealed.opens = true;
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  requireGraineRuntime.mockReturnValue({
    userId: 'carol',
    mlsService: {},
    storage: {},
    deviceKey: () => 'k',
  });
});

describe('a sealed-state write asked in a follower tab', () => {
  it('is handed to the leader, sealed, and ends as the leader says', async () => {
    handOver.mockResolvedValue({ status: 'done', value: { outcome: 'confirmed' } });
    expect(await writeStateRecord(request)).toBe('confirmed');
    expect(handOver).toHaveBeenCalledTimes(1);
    const op = handOver.mock.calls[0][0];
    expect(op.kind).toBe('write-state-record');
    expect(JSON.parse(op.request.cipherText)).toEqual(request);
  });

  it('ends not-leader, logged, when the leader took nothing', async () => {
    handOver.mockResolvedValue({ status: 'refused', reason: 'leader-unavailable' });
    expect(await writeStateRecord(request)).toBe('not-leader');
    expect(console.warn).toHaveBeenCalled();
  });

  it('is not handed over by a tab that cannot hand over (promoted in place)', async () => {
    host.handsOver = false;
    expect(await writeStateRecord(request)).toBe('not-leader');
    expect(handOver).not.toHaveBeenCalled();
  });
});

describe('the leader half', () => {
  it('refuses to guess when the device key changed since the follower sealed it', async () => {
    sealed.opens = false;
    const answer = await stateWriteExecutors['write-state-record'](
      { kind: 'write-state-record', request: { iv: 'iv', cipherText: JSON.stringify(request) } },
      undefined
    );
    expect(answer).toEqual({ unopened: 'device-key-changed' });
  });

  it('writes the opened request on its own state', async () => {
    host.handsOver = false;
    host.runsHere = false;
    // A leader whose copy cannot lead: the write ends not-leader, proving it ran the writer.
    const answer = await stateWriteExecutors['write-state-record'](
      { kind: 'write-state-record', request: { iv: 'iv', cipherText: JSON.stringify(request) } },
      undefined
    );
    expect(answer).toEqual({ outcome: 'not-leader' });
  });
});
