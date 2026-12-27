import {
  composeSubmission,
  encodeIntent,
  isDefinitiveCommitRefusal,
  refusesOnlyThisRequest,
  resubmissionVerdict,
  COMMIT_LOCK_HOLD_BUDGET_MS,
  commitLockHoldEndsAt,
  mayStartCommitRequest,
  type StagedRecord,
} from './commitSubmission';
import { DEADLINE_MS } from '$lib/utils/requestDeadline';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { SessionExpiredError } from '$lib/stores/auth';
import backgroundWelcomeIntent from './test/fixtures/background-welcome-intent.json';
import baseTrees from './test/fixtures/staged-base-trees.json';
import { inlineWelcomeOf, inlineWelcomeGate, INLINE_WELCOME_BODY_BUDGET } from './commitSubmission';
import { toBase64 } from '$lib/utils/hex';

describe('isDefinitiveCommitRefusal - did the gate answer, and refuse?', () => {
  it.each([
    ['a 400 (malformed)', new ApiRefusalError(400, null, 'x'), true],
    ['a 403 (committer not allowed)', new ApiRefusalError(403, null, 'x'), true],
    ['a 429 (rate limited)', new ApiRefusalError(429, null, 'x'), true],
    // The auth guard's 401 to the request AND to its resend with a renewed token (`renewOn401.ts`).
    ['a 401 proven against a renewed token', new SessionExpiredError(), true],
    // The advance may have committed before the failure that produced these.
    ['a 500', new ApiRefusalError(500, null, 'x'), false],
    ['a 502 from the edge', new ApiRefusalError(502, null, 'x'), false],
    ['a transport failure', new TransportFailureError('offline'), false],
    ['a programming error', new TypeError('x is undefined'), false],
  ] as const)('%s', (_n, error, definitive) => {
    expect(isDefinitiveCommitRefusal(error)).toBe(definitive);
  });
});

describe('refusesOnlyThisRequest - a 4xx a resubmission keeps as unknown', () => {
  it.each([
    ['a 401 (session expired)', new ApiRefusalError(401, null, 'x'), true],
    ['a 403 (auth guard)', new ApiRefusalError(403, null, 'x'), true],
    ['a 429 (rate limited)', new ApiRefusalError(429, null, 'x'), true],
    ['a 401 proven against a renewed token', new SessionExpiredError(), true],
    // These answer the bytes themselves, whichever request carried them.
    ['a 400 (malformed)', new ApiRefusalError(400, null, 'x'), false],
    ['a 410 (group gone)', new ApiRefusalError(410, null, 'x'), false],
    ['a transport failure', new TransportFailureError('offline'), false],
  ] as const)('%s', (_n, error, onlyThis) => {
    expect(refusesOnlyThisRequest(error)).toBe(onlyThis);
  });
});

describe('resubmissionVerdict', () => {
  it('reads an accept, first or duplicate, as accepted', () => {
    expect(resubmissionVerdict({ accepted: true })).toBe('accepted');
  });
  // The gate asks its commit log before EVERY epoch refusal, so our own commit - landed by a first
  // request this one overlapped - is answered `duplicate`, never `epoch_mismatch`, at any epoch.
  it.each([6, 7])('reads an epoch conflict as refused, the server at %i', (currentEpoch) => {
    expect(resubmissionVerdict({ accepted: false, reason: 'epoch_mismatch', currentEpoch })).toBe(
      'refused'
    );
  });
  it('reads `concurrent_commit` as UNKNOWN - the lock may be held by our own first request', () => {
    expect(resubmissionVerdict({ accepted: false, reason: 'concurrent_commit' })).toBe('unknown');
  });
});

describe('the MLS lock-hold budget', () => {
  it('is three write deadlines: a settlement, a first request and its resubmission', () => {
    expect(COMMIT_LOCK_HOLD_BUDGET_MS).toBe(3 * DEADLINE_MS.write);
  });
  it('lets a request start only while its whole write deadline fits', () => {
    const ends = commitLockHoldEndsAt(0);
    expect(mayStartCommitRequest(ends, 0)).toBe(true);
    expect(mayStartCommitRequest(ends, ends - DEADLINE_MS.write)).toBe(true);
    expect(mayStartCommitRequest(ends, ends - DEADLINE_MS.write + 1)).toBe(false);
  });
});

describe('composeSubmission - the one spelling of a request, from the record its stage wrote', () => {
  const record = (intent: Uint8Array, addedIndices: number[] = []): StagedRecord => ({
    intent,
    baseEpoch: 5,
    commit: new Uint8Array([1]),
    groupInfo: new Uint8Array([2]),
    welcome: new Uint8Array([3]),
    addedIndices,
  });

  it('carries every field, and admits only the key packages the stage included', () => {
    const intent = encodeIntent({
      groupId: 'g-1',
      self: 'u-a:d-a',
      excludeDeviceIds: ['u-a:d-a', 'u-b:d-b1', 'u-b:d-b2'],
      keyPackageDevices: ['d-b1', 'd-b2'],
    });
    expect(composeSubmission(record(intent, [1]))).toEqual({
      groupId: 'g-1',
      baseEpoch: 5,
      commit: 'AQ==',
      groupInfo: 'Ag==',
      excludeDeviceIds: ['u-a:d-a', 'u-b:d-b1', 'u-b:d-b2'],
      admits: [{ userId: 'u-b', deviceId: 'd-b2' }],
      welcome: 'Aw==',
    });
  });

  it('is the same bytes every time it is asked - a resubmission equals the first request', () => {
    const r = record(encodeIntent({ groupId: 'g-1', self: 'u-a:d-a', removes: [{ userId: 'z' }] }));
    expect(JSON.stringify(composeSubmission(r))).toBe(JSON.stringify(composeSubmission(r)));
  });

  it('settles an Add the BACKGROUND staged: its Welcome is owed to the device it admits', () => {
    // The intent the Android background Welcome writes beside its staged Add
    // (`settle_background_welcome`'s tests pin the same file on the Rust side). A settle that merges
    // it must name carol in `admits`, or nobody is left to send her the Welcome.
    const intent = new TextEncoder().encode(JSON.stringify(backgroundWelcomeIntent));
    expect(composeSubmission(record(intent, [0]))).toEqual({
      groupId: 'g-fixture',
      baseEpoch: 5,
      commit: 'AQ==',
      groupInfo: 'Ag==',
      excludeDeviceIds: ['carol:dev-c'],
      admits: [{ userId: 'carol', deviceId: 'dev-c' }],
      welcome: 'Aw==',
    });
  });

  it("sends an invitation's seat generation with the Add it admits, and never without one", () => {
    // The gate orders a Decline against it (ADM-3); a commit that admits nobody has nothing to order.
    const intent = encodeIntent({
      groupId: 'g-1',
      self: 'u-a:d-a',
      excludeDeviceIds: ['u-a:d-a', 'u-b:d-b1'],
      keyPackageDevices: ['d-b1'],
      invitation: { users: ['u-b'], rostered: [], seatGeneration: 7 },
    });
    expect(composeSubmission(record(intent, [0]))?.invitationSeatGeneration).toBe(7);
    expect(composeSubmission(record(intent, []))?.invitationSeatGeneration).toBeUndefined();
  });

  it('drops a seat generation that is not a non-negative integer', () => {
    const bytes = (seatGeneration: unknown) =>
      new TextEncoder().encode(
        JSON.stringify({
          groupId: 'g-1',
          self: 'u-a:d-a',
          excludeDeviceIds: ['u-a:d-a', 'u-b:d-b1'],
          keyPackageDevices: ['d-b1'],
          invitation: { users: ['u-b'], seatGeneration },
        })
      );
    for (const bad of [-1, 1.5, '3', null]) {
      expect(composeSubmission(record(bytes(bad), [0]))?.invitationSeatGeneration).toBeUndefined();
    }
  });

  it('reads an intent that does not decode as null - unreadable, never absent', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(composeSubmission(record(new TextEncoder().encode('[1]')))).toBeNull();
    expect(composeSubmission(record(new Uint8Array([0xff])))).toBeNull();
    error.mockRestore();
  });
});

describe('the Welcome that travels with its commit', () => {
  const unhex = (h: string): Uint8Array =>
    Uint8Array.from(h.match(/../g)!.map((b) => Number.parseInt(b, 16)));
  // A REAL staged base (OpenMLS's own, `mls-core/tests/staged_base_carries_the_welcome_tree.rs`).
  const real = (label: 'add-1' | 'add-2' | 'replace') => ({
    base: unhex(baseTrees[label].base),
    tree: toBase64(unhex(baseTrees[label].tree)),
    baseEpoch: baseTrees[label].epoch - 1,
  });
  // The staged base of each fixture is the one of its epoch, so the record is staged on epoch - 1.
  const record = (
    intent: Uint8Array,
    groupInfo: Uint8Array,
    addedIndices = [0],
    baseEpoch = 1
  ): StagedRecord => ({
    intent,
    baseEpoch,
    commit: new Uint8Array([1]),
    groupInfo,
    welcome: new Uint8Array([3]),
    addedIndices,
  });
  const oneDevice = encodeIntent({
    groupId: 'g-1',
    self: 'u-a:d-a',
    excludeDeviceIds: ['u-a:d-a', 'u-b:d-b1'],
    keyPackageDevices: ['d-b1'],
  });
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    inlineWelcomeGate.on = true;
  });
  afterEach(() => {
    warn.mockRestore();
    inlineWelcomeGate.on = false;
  });

  it('is the Welcome and the staged base tree of the ONE device a commit admits', () => {
    const { base, tree, baseEpoch } = real('add-2');
    const submission = composeSubmission(record(oneDevice, base, [0], baseEpoch));
    expect(submission?.inlineWelcome).toEqual({
      userId: 'u-b',
      deviceId: 'd-b1',
      payload: 'Aw==',
      ratchetTree: tree,
    });
    // Still carried the old way too: the owed obligation settles through the Welcome's own send.
    expect(submission?.welcome).toBe('Aw==');
    expect(warn).not.toHaveBeenCalled();
  });

  it('is the same bytes for a resubmission as for the first request', () => {
    const one = real('add-1');
    const r = record(oneDevice, one.base, [0], one.baseEpoch);
    expect(JSON.stringify(composeSubmission(r))).toBe(JSON.stringify(composeSubmission(r)));
  });

  it("is one device's too when a replace admits it (no key package list)", () => {
    const replaceIntent = encodeIntent({
      groupId: 'g-1',
      self: 'u-a:d-a',
      excludeDeviceIds: ['u-a:d-a', 'u-b:d-b1'],
    });
    const { base, tree, baseEpoch } = real('replace');
    expect(
      composeSubmission(record(replaceIntent, base, [0], baseEpoch))?.inlineWelcome?.ratchetTree
    ).toBe(tree);
  });

  it('is absent for a bulk Add: one Welcome for several devices stays its own request', () => {
    const bulk = encodeIntent({
      groupId: 'g-1',
      self: 'u-a:d-a',
      excludeDeviceIds: ['u-a:d-a', 'u-b:d-b1', 'u-c:d-c1'],
      keyPackageDevices: ['d-b1', 'd-c1'],
    });
    const submission = composeSubmission(record(bulk, real('add-2').base, [0, 1], 1));
    expect(submission?.admits).toHaveLength(2);
    expect(submission?.inlineWelcome).toBeUndefined();
  });

  it('is absent when the stage made no Welcome, or admitted nobody', () => {
    const { base, baseEpoch } = real('add-1');
    expect(
      composeSubmission({ ...record(oneDevice, base, [0], baseEpoch), welcome: undefined })
        ?.inlineWelcome
    ).toBeUndefined();
    const removal = encodeIntent({ groupId: 'g-1', self: 'u-a:d-a' });
    expect(composeSubmission(record(removal, base, [], baseEpoch))?.inlineWelcome).toBeUndefined();
  });

  it('is absent, said once, when the base cannot be read: the Welcome goes in its own request', () => {
    expect(
      composeSubmission(record(oneDevice, new Uint8Array([2])))?.inlineWelcome
    ).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('no inline Welcome');
  });

  it('is absent, said once, when it would not fit the request body', () => {
    const { base, baseEpoch } = real('add-1');
    const huge = {
      ...record(oneDevice, base, [0], baseEpoch),
      commit: new Uint8Array(INLINE_WELCOME_BODY_BUDGET),
    };
    expect(inlineWelcomeOf([{ userId: 'u-b', deviceId: 'd-b1' }], huge)).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('request of its own');
  });

  it('is absent when the base is the one of another epoch than the commit creates', () => {
    const { base, baseEpoch } = real('add-1');
    expect(
      composeSubmission(record(oneDevice, base, [0], baseEpoch + 1))?.inlineWelcome
    ).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('could not be read');
    // The reason travels as the error object, never spliced into the line.
    expect(String((warn.mock.calls[0][1] as Error).message)).toContain('expected');
  });

  it('is absent whenever the switch is off, whatever the record holds', () => {
    inlineWelcomeGate.on = false;
    const { base, baseEpoch } = real('add-1');
    expect(
      composeSubmission(record(oneDevice, base, [0], baseEpoch))?.inlineWelcome
    ).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });
});
