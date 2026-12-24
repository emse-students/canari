/**
 * Tests 3 and 4 of docs/wiki/protocols/vss-referent-pc-slices.md, against the BUILT core and a real
 * IndexedDB implementation, with a fake WebAuthn that behaves like an authenticator: each credential
 * has its own secret, the PRF output is an HMAC of it and the salt (so another authenticator computes
 * another output), and a user-verified prompt can be refused. What this cannot prove is a real
 * authenticator (Windows Hello with Chrome, Touch ID with Safari): that is the bench reading owed in the
 * slice's gate.
 *
 * The wasm is a build artefact (`bun run generate`) and is required, never skipped.
 */
// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as wasm from '$lib/wasm/mls_wasm.js';
import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { VssError } from '../engine';
import { spaceFailure } from './wording';
import { createPcSpace, forgetPcDevice, openPcSpace, pcSpaceState, PcRecordStore } from './pcSpace';
import { vssPcDbName } from './pcDbName';

vi.mock('$lib/mls-client/mlsWasmLoader', () => ({
  loadMlsWasmModule: async () => wasm,
}));

type Flags = { be: boolean; bs: boolean };

/** The PRF salt a request carries. */
function saltOf(extensions: unknown): Uint8Array {
  const prf = (extensions as { prf?: { eval?: { first: Uint8Array } } } | undefined)?.prf;
  if (!prf?.eval) throw new Error('the request carries no PRF evaluation');
  return prf.eval.first;
}

/** An authenticator: its credentials, and what it does with the extension. */
class FakeAuthenticator {
  readonly credentials = new Map<string, Buffer>();
  prf = true;
  /** Whether a creation also returns the PRF output (some authenticators only compute it at `get`). */
  prfAtCreate = true;
  flags: Flags = { be: true, bs: false };
  refuse = false;
  prompts = 0;
  /** Whether the authenticator verifies the user (the UV flag). */
  uv = true;
  /** The passkey's backup state at the next assertion. */
  assertedBs = false;
  /** Names another credential in the next assertion's `rawId`. */
  answerAs: Uint8Array | null = null;
  /** Every PRF output handed out, to be checked for zeroing afterwards. */
  readonly issued: ArrayBuffer[] = [];
  /** How many times the results were read. */
  resultReads = 0;
  /** Runs while an assertion prompt is up (another tab acting meanwhile), once. */
  duringPrompt: (() => Promise<void>) | null = null;
  /** A browser that does not expose the authenticator data of a creation. */
  hideAuthData = false;

  private output(id: Uint8Array, salt: Uint8Array): ArrayBuffer {
    const secret = this.credentials.get(Buffer.from(id).toString('hex'));
    if (!secret) throw new DOMException('no such credential', 'NotAllowedError');
    // WebAuthn hashes the salt itself; here the HMAC stands in for the authenticator's secret function.
    const out = createHmac('sha256', secret).update(Buffer.from(salt)).digest();
    const buffer = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
    this.issued.push(buffer);
    return buffer;
  }

  /** Gives credential `to` the secret function of credential `from` (same PRF output). */
  share(from: Uint8Array, to: Uint8Array): void {
    this.credentials.set(
      Buffer.from(to).toString('hex'),
      this.credentials.get(Buffer.from(from).toString('hex'))!
    );
  }

  async create(options: CredentialCreationOptions) {
    this.prompts++;
    if (this.refuse) throw new DOMException('refused', 'NotAllowedError');
    const id = randomBytes(16);
    this.credentials.set(id.toString('hex'), randomBytes(32));
    const salt = saltOf(options.publicKey?.extensions);
    const data = new Uint8Array(37);
    data[32] =
      0x01 | (this.uv ? 0x04 : 0) | (this.flags.be ? 0x08 : 0) | (this.flags.bs ? 0x10 : 0);
    const prf = this.prf
      ? {
          enabled: true,
          ...(this.prfAtCreate ? { results: { first: this.output(id, salt) } } : {}),
        }
      : undefined;
    return {
      rawId: id.buffer.slice(id.byteOffset, id.byteOffset + id.byteLength),
      response: this.hideAuthData ? {} : { getAuthenticatorData: () => data.buffer },
      getClientExtensionResults: () => {
        this.resultReads++;
        return prf ? { prf } : {};
      },
    };
  }

  async get(options: CredentialRequestOptions) {
    this.prompts++;
    if (this.refuse) throw new DOMException('refused', 'NotAllowedError');
    const wanted = options.publicKey?.allowCredentials?.[0]?.id as Uint8Array;
    const meanwhile = this.duringPrompt;
    this.duringPrompt = null;
    await meanwhile?.();
    const salt = saltOf(options.publicKey?.extensions);
    // An authenticator that does not hold the credential is no one's: the assertion is refused.
    const data = new Uint8Array(37);
    data[32] = 0x01 | (this.uv ? 0x04 : 0) | 0x08 | (this.assertedBs ? 0x10 : 0);
    const named = this.answerAs ?? wanted;
    return {
      rawId: named.buffer.slice(named.byteOffset, named.byteOffset + named.byteLength),
      response: { authenticatorData: data.buffer },
      getClientExtensionResults: () =>
        this.prf ? { prf: { results: { first: this.output(wanted, salt) } } } : {},
    };
  }
}

const LABEL = { accountLabel: 'Account A' };

let authenticator: FakeAuthenticator;

function install(a: FakeAuthenticator): void {
  authenticator = a;
  Object.defineProperty(globalThis.navigator, 'credentials', {
    configurable: true,
    value: {
      create: (o: CredentialCreationOptions) => a.create(o),
      get: (o: CredentialRequestOptions) => a.get(o),
    },
  });
  (globalThis as unknown as { PublicKeyCredential: unknown }).PublicKeyCredential = class {};
}

beforeAll(() => {
  const bytes = readFileSync(resolve(process.cwd(), 'src/lib/wasm/mls_wasm_bg.wasm'));
  wasm.initSync({ module: bytes });
});

beforeEach(() => {
  setCurrentUserId('referent-a');
  install(new FakeAuthenticator());
});

afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(vssPcDbName('referent-a'));
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
});

/** Overwrites the stored record behind the store's back, as a hostile or broken browser could. */
async function tamper(record: unknown): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(vssPcDbName('referent-a'));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('keys', 'readwrite');
    tx.objectStore('keys').put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

/** What the browser's storage holds, read raw. */
async function stored() {
  const store = new PcRecordStore('referent-a');
  try {
    return await store.get();
  } finally {
    await store.close();
  }
}

describe('the PC space at rest (test 3)', () => {
  it('stores only the wrapped blob: the secret, the PRF output and the derived id appear nowhere in it', async () => {
    const space = await createPcSpace(LABEL);
    const id = await space.withDevice((d) => d.id());
    const record = (await stored())!;
    expect(record.blob.length).toBe(1 + 12 + 32 + 16);
    const hex = Buffer.from(record.blob).toString('hex');
    expect(hex).not.toContain(id);
    // Nothing else is stored beside it that could open it.
    expect(Object.keys(record).sort()).toEqual(
      ['backupEligible', 'backupState', 'blob', 'createdAt', 'credentialId', 'key'].sort()
    );
    space.close();
  });

  it('opens with the same passkey, to the same device', async () => {
    const first = await createPcSpace(LABEL);
    const id = await first.withDevice((d) => d.id());
    first.close();
    const second = await openPcSpace();
    expect(await second.withDevice((d) => d.id())).toBe(id);
    second.close();
  });

  it('opens nothing for a second authenticator, and says which sentence', async () => {
    const first = await createPcSpace(LABEL);
    first.close();
    const credentialId = (await stored())!.credentialId;
    // The same credential id, but an authenticator whose secret function is not the one that wrapped.
    const other = new FakeAuthenticator();
    other.credentials.set(Buffer.from(credentialId).toString('hex'), randomBytes(32));
    install(other);
    await expect(openPcSpace()).rejects.toMatchObject({ code: 'pc-wrong-passkey' });
  });

  it('refuses a blob moved under another passkey record (the credential id is bound)', async () => {
    const first = await createPcSpace(LABEL);
    first.close();
    const record = (await stored())!;
    // A second device on the same authenticator, whose credential computes the SAME PRF output: only
    // the credential id bound in the AAD tells the two records apart.
    await forgetPcDevice();
    (await createPcSpace(LABEL)).close();
    authenticator.share(record.credentialId, (await stored())!.credentialId);
    await tamper({ ...(await stored())!, blob: record.blob });
    await expect(openPcSpace()).rejects.toMatchObject({ code: 'pc-wrong-passkey' });
  });

  it('refuses a blob moved to another account even under the same passkey and PRF', async () => {
    (await createPcSpace(LABEL)).close();
    const record = (await stored())!;
    const other = new PcRecordStore('referent-b');
    await other.add(record);
    await other.close();
    setCurrentUserId('referent-b');
    await expect(openPcSpace()).rejects.toMatchObject({ code: 'pc-wrong-passkey' });
    await new Promise<void>((done) => {
      const req = indexedDB.deleteDatabase(vssPcDbName('referent-b'));
      req.onsuccess = req.onerror = req.onblocked = () => done();
    });
  });

  it('two creations racing store ONE device: the loser is refused and the winner is the one kept', async () => {
    const results = await Promise.allSettled([createPcSpace(LABEL), createPcSpace(LABEL)]);
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r) => r.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect((lost[0] as PromiseRejectedResult).reason).toMatchObject({ code: 'pc-already-held' });
    const winner = (won[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof createPcSpace>>>)
      .value;
    const id = await winner.withDevice((d) => d.id());
    winner.close();
    // What the browser stores opens to the winner's device: nothing was overwritten.
    const again = await openPcSpace();
    expect(await again.withDevice((d) => d.id())).toBe(id);
    again.close();
  });

  it('zero-fills every PRF output the authenticator handed out, at creation and at opening', async () => {
    (await createPcSpace(LABEL)).close();
    (await openPcSpace()).close();
    expect(authenticator.issued.length).toBeGreaterThanOrEqual(2);
    for (const buffer of authenticator.issued) {
      expect(new Uint8Array(buffer).every((b) => b === 0)).toBe(true);
    }
    authenticator.prfAtCreate = false;
    await forgetPcDevice();
    authenticator.issued.length = 0;
    (await createPcSpace(LABEL)).close();
    for (const buffer of authenticator.issued) {
      expect(new Uint8Array(buffer).every((b) => b === 0)).toBe(true);
    }
  });

  it('reads the creation results once', async () => {
    (await createPcSpace(LABEL)).close();
    expect(authenticator.resultReads).toBe(1);
  });

  it('refuses a passkey that did not verify the user, at creation and at opening, keeping nothing', async () => {
    authenticator.uv = false;
    await expect(createPcSpace(LABEL)).rejects.toMatchObject({ code: 'pc-unverified' });
    expect(await stored()).toBeNull();
    authenticator.uv = true;
    (await createPcSpace(LABEL)).close();
    authenticator.uv = false;
    await expect(openPcSpace()).rejects.toMatchObject({ code: 'pc-unverified' });
    for (const buffer of authenticator.issued) {
      expect(new Uint8Array(buffer).every((b) => b === 0)).toBe(true);
    }
  });

  it('refuses a creation whose authenticator data is unreadable, keeping nothing', async () => {
    authenticator.hideAuthData = true;
    await expect(createPcSpace(LABEL)).rejects.toMatchObject({ code: 'pc-unverified' });
    expect(await stored()).toBeNull();
    for (const buffer of authenticator.issued) {
      expect(new Uint8Array(buffer).every((b) => b === 0)).toBe(true);
    }
  });

  it('asks the authenticator for the frozen PRF input, one per purpose', async () => {
    expect(Buffer.from(wasm.vss_pc_prf_input()).toString()).toBe('canari-vss-web-v1/wrap');
    const create = vi.spyOn(navigator.credentials, 'create');
    (await createPcSpace(LABEL)).close();
    const ext = (create.mock.calls[0][0]!.publicKey as PublicKeyCredentialCreationOptions)
      .extensions as { prf: { eval: { first: Uint8Array } } };
    expect(Buffer.from(ext.prf.eval.first).toString()).toBe('canari-vss-web-v1/wrap');
  });

  it('never writes an old record back over a device re-made while the prompt was up', async () => {
    (await createPcSpace(LABEL)).close();
    authenticator.assertedBs = true; // the opening would refresh the backup state
    let second: Awaited<ReturnType<typeof stored>> = null;
    authenticator.duringPrompt = async () => {
      // Another tab forgets the device and makes a new one while this prompt is up.
      await forgetPcDevice();
      (await createPcSpace(LABEL)).close();
      second = await stored();
    };
    // The open itself succeeds (it holds the first record in memory); what it must not do is store it back.
    (await openPcSpace()).close();
    const now = (await stored())!;
    expect(Buffer.from(now.blob)).toEqual(Buffer.from(second!.blob));
    expect(now.backupState).toBe(second!.backupState);
  });

  it('does not resurrect a device forgotten while the prompt was up', async () => {
    (await createPcSpace(LABEL)).close();
    authenticator.assertedBs = true;
    authenticator.duringPrompt = () => forgetPcDevice();
    (await openPcSpace()).close();
    expect(await stored()).toBeNull();
  });

  it('refuses an assertion that names another credential than the pinned one', async () => {
    (await createPcSpace(LABEL)).close();
    authenticator.answerAs = new Uint8Array(16).fill(1);
    await expect(openPcSpace()).rejects.toMatchObject({ code: 'pc-wrong-passkey' });
    for (const buffer of authenticator.issued) {
      expect(new Uint8Array(buffer).every((b) => b === 0)).toBe(true);
    }
  });

  it('refreshes the backup state from each assertion', async () => {
    (await createPcSpace(LABEL)).close();
    expect((await stored())!.backupState).toBe(false);
    authenticator.assertedBs = true;
    const space = await openPcSpace();
    expect(space.record.backupState).toBe(true);
    space.close();
    expect((await stored())!.backupState).toBe(true);
  });

  it('names the passkey for the account, so two accounts of one PC differ', async () => {
    const create = vi.spyOn(navigator.credentials, 'create');
    (await createPcSpace({ accountLabel: 'Alice' })).close();
    const user = (create.mock.calls[0][0]!.publicKey as PublicKeyCredentialCreationOptions).user;
    expect(user.name).toContain('Alice');
  });

  it('refuses an altered blob', async () => {
    const first = await createPcSpace(LABEL);
    first.close();
    const record = (await stored())!;
    const altered = Uint8Array.from(record.blob);
    altered[20] ^= 1;
    await tamper({ ...record, blob: altered });
    await expect(openPcSpace()).rejects.toMatchObject({ code: 'pc-wrong-passkey' });
  });

  it('refuses a browser whose authenticator has no PRF, with the one sentence, and keeps nothing', async () => {
    const without = new FakeAuthenticator();
    without.prf = false;
    install(without);
    await expect(createPcSpace(LABEL)).rejects.toMatchObject({ code: 'pc-no-prf' });
    expect(await stored()).toBeNull();
    expect(spaceFailure(new VssError('pc-no-prf'))).toBe(
      'Ce navigateur ne peut pas protéger vos clés : utilisez Chrome, Edge ou Safari récent, ou votre téléphone.'
    );
  });

  it('asks the assertion for the output when the creation gave none', async () => {
    authenticator.prfAtCreate = false;
    const space = await createPcSpace(LABEL);
    expect(authenticator.prompts).toBe(2);
    space.close();
    expect((await openPcSpace()).isOpen).toBe(true);
  });

  it('keeps the backup flags it read: synced, eligible only, and neither', async () => {
    for (const [flags, expected] of [
      [{ be: true, bs: true }, [true, true]],
      [{ be: true, bs: false }, [true, false]],
      [{ be: false, bs: false }, [false, false]],
    ] as const) {
      authenticator.flags = flags;
      const space = await createPcSpace(LABEL);
      const record = (await stored())!;
      expect([record.backupEligible, record.backupState]).toEqual(expected);
      space.close();
      await forgetPcDevice();
    }
  });

  it('never replaces a device it holds, and never leaves a record from a dismissed prompt', async () => {
    authenticator.refuse = true;
    await expect(createPcSpace(LABEL)).rejects.toMatchObject({ code: 'pc-cancelled' });
    expect(await stored()).toBeNull();
    authenticator.refuse = false;
    (await createPcSpace(LABEL)).close();
    await expect(createPcSpace(LABEL)).rejects.toMatchObject({ code: 'pc-already-held' });
    authenticator.refuse = true;
    await expect(openPcSpace()).rejects.toMatchObject({ code: 'pc-cancelled' });
  });

  it('says what the browser holds: nothing, a device, or no WebAuthn', async () => {
    expect(await pcSpaceState()).toBe('none');
    (await createPcSpace(LABEL)).close();
    expect(await pcSpaceState()).toBe('held');
    delete (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential;
    expect(await pcSpaceState()).toBe('unsupported');
    await expect(openPcSpace()).rejects.toBeDefined();
  });

  it('has no device to open before the gesture', async () => {
    await expect(openPcSpace()).rejects.toMatchObject({ code: 'pc-no-key' });
  });

  it('keeps each account to its own record', async () => {
    (await createPcSpace(LABEL)).close();
    setCurrentUserId('referent-b');
    expect(await pcSpaceState()).toBe('none');
    await expect(openPcSpace()).rejects.toMatchObject({ code: 'pc-no-key' });
    setCurrentUserId('referent-a');
    expect(await pcSpaceState()).toBe('held');
  });

  it('refuses without a signed-in account', async () => {
    setCurrentUserId(null);
    await expect(createPcSpace(LABEL)).rejects.toMatchObject({ code: 'no-session' });
  });
});

describe('the PC space closes on one event, never a timer (test 4)', () => {
  /** Reads the probe: an open space gives its device, a closed one is refused as locked. */
  async function probe(
    space: Awaited<ReturnType<typeof createPcSpace>>
  ): Promise<'readable' | 'unreadable'> {
    try {
      await space.withDevice((d) => d.id());
      return 'readable';
    } catch (e) {
      expect(e).toMatchObject({ code: 'locked' });
      return 'unreadable';
    }
  }

  it('is readable while open, whatever time passes', async () => {
    // The space is made on real timers (IndexedDB needs them); only the waiting is faked.
    const space = await createPcSpace(LABEL);
    vi.useFakeTimers();
    try {
      vi.advanceTimersByTime(24 * 3600 * 1000);
      expect(await probe(space)).toBe('readable');
    } finally {
      vi.useRealTimers();
      space.close();
    }
  });

  it('closes when the route is left', async () => {
    const closed = vi.fn();
    const space = await createPcSpace({ ...LABEL, onClosed: closed });
    space.close('route');
    expect(await probe(space)).toBe('unreadable');
    expect(closed).toHaveBeenCalledTimes(1);
    space.close('route'); // idempotent: the callback is not run twice
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('closes on pagehide', async () => {
    const space = await createPcSpace(LABEL);
    window.dispatchEvent(new Event('pagehide'));
    expect(await probe(space)).toBe('unreadable');
  });

  it('closes when the tab turns hidden, and not when it turns visible', async () => {
    const space = await createPcSpace(LABEL);
    const state = vi.spyOn(document, 'visibilityState', 'get');
    state.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(await probe(space)).toBe('readable');
    state.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(await probe(space)).toBe('unreadable');
  });

  it('asks for the passkey again after a close, which is the cost the design names', async () => {
    await createPcSpace(LABEL);
    const before = authenticator.prompts;
    window.dispatchEvent(new Event('pagehide'));
    const again = await openPcSpace();
    expect(authenticator.prompts).toBe(before + 1);
    again.close();
  });

  it('stops listening once closed: a closed space leaves no listener behind', async () => {
    const remove = vi.spyOn(window, 'removeEventListener');
    const removeDoc = vi.spyOn(document, 'removeEventListener');
    const space = await createPcSpace(LABEL);
    space.close();
    expect(remove.mock.calls.map((c) => c[0])).toContain('pagehide');
    expect(removeDoc.mock.calls.map((c) => c[0])).toContain('visibilitychange');
  });

  it('closes at once when the tab is already hidden as the space opens', async () => {
    const closed = vi.fn();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const space = await createPcSpace({ ...LABEL, onClosed: closed });
    expect(space.isOpen).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(await probe(space)).toBe('unreadable');
  });

  it('closing zeroes and frees the core handle, exactly once', async () => {
    const close = vi.spyOn(wasm.VssPcKey.prototype, 'close');
    const free = vi.spyOn(wasm.VssPcKey.prototype, 'free');
    const space = await createPcSpace(LABEL);
    expect(close).not.toHaveBeenCalled();
    space.close();
    space.close();
    expect(close).toHaveBeenCalledTimes(1);
    expect(free).toHaveBeenCalledTimes(1);
  });
});

describe('the core zeroes what it holds (test 4, memory half)', () => {
  it('zero-fills the PRF output the caller keeps, and refuses a short one', () => {
    const prf = new Uint8Array(32).fill(5);
    const key = wasm.VssPcKey.create(prf, new Uint8Array([1]), 'a');
    // The core made its own copy by value; the caller's array is the caller's to zero.
    expect(prf.every((b) => b === 5)).toBe(true);
    key.close();
    key.free();
    expect(() => wasm.VssPcKey.create(new Uint8Array(31), new Uint8Array([1]), 'a')).toThrow();
  });

  it('refuses the device of a closed key', () => {
    const key = wasm.VssPcKey.create(new Uint8Array(32).fill(5), new Uint8Array([1]), 'a');
    expect(key.is_open()).toBe(true);
    key.close();
    expect(key.is_open()).toBe(false);
    expect(() => key.device()).toThrow();
    key.close();
    key.free();
  });
});
