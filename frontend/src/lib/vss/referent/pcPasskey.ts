/**
 * The WebAuthn side of a referent's PC: a passkey made for the space, and the 32 bytes its PRF extension
 * computes at every entry (docs/wiki/protocols/vss-referent-pc.md, "The device key on a PC").
 *
 * The passkey is a LOCAL wrapping device only: nothing verifies its attestation anywhere, so the
 * challenge is a formality and no server ever sees the credential. What it gives is `prf.results.first`,
 * which only the authenticator can compute; the core derives the wrapping key from it
 * (`VssPcKey`, never JavaScript). A browser or an authenticator without PRF is refused with ONE sentence,
 * and there is no weaker fallback.
 */
import { m } from '$lib/paraglide/messages';
import { Log } from '$lib/utils/Log';
import { VssError } from '../engine';

/** What a created passkey tells us: its id, the PRF output, and whether it may be synced. */
export interface MadePasskey {
  credentialId: Uint8Array;
  /** The PRF output of the creation. The caller zero-fills it as soon as the core copied it. */
  prf: Uint8Array;
  /** The authenticator data's BE flag (the credential may be backed up, e.g. synced), null if unreadable. */
  backupEligible: boolean | null;
  /** The BS flag (it is backed up right now), null if unreadable. */
  backupState: boolean | null;
}

/** The authenticator-data flags byte sits after the 32-byte rpIdHash. */
const FLAGS_AT = 32;
const BE = 0x08;
const BS = 0x10;
const UV = 0x04;

/** Fresh bytes for a challenge or a user handle. */
function random(length: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(length));
}

/** Whether this browser exposes WebAuthn at all: a cheap early answer for the entry screen. */
export function webAuthnPresent(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.credentials?.create === 'function' &&
    typeof navigator.credentials?.get === 'function' &&
    typeof PublicKeyCredential !== 'undefined'
  );
}

/**
 * Types a WebAuthn failure WHERE IT HAPPENS: a dismissed prompt is `pc-cancelled`, a browser or an
 * authenticator that cannot do this is `pc-no-prf`. Anything else is logged and rethrown as it came.
 */
function classified(e: unknown, what: string): never {
  const name = typeof e === 'object' && e !== null ? (e as { name?: unknown }).name : undefined;
  if (name === 'NotAllowedError' || name === 'AbortError') {
    Log.d('VSS', `passkey ${what} dismissed (${String(name)})`);
    throw new VssError('pc-cancelled');
  }
  if (name === 'NotSupportedError' || name === 'SecurityError') {
    Log.d('VSS', `passkey ${what} not possible here (${String(name)})`);
    throw new VssError('pc-no-prf');
  }
  Log.w('VSS', `passkey ${what} failed`, e);
  throw e;
}

/**
 * The bytes of a PRF result as a VIEW over the buffer the browser gave: zero-filling it clears the
 * original. Null when the authenticator computed none.
 */
function prfBytes(results: AuthenticationExtensionsClientOutputs): Uint8Array | null {
  const first = results.prf?.results?.first;
  if (!first) return null;
  return first instanceof ArrayBuffer
    ? new Uint8Array(first)
    : new Uint8Array(first.buffer, first.byteOffset, first.byteLength);
}

/** Whether two byte strings are equal (a credential id is not secret, so no constant time is needed). */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/**
 * The flags byte of an authenticator data, or null when the data is absent or too short. The data is
 * read as the assertion or the attestation carries it.
 */
function flagsOf(data: ArrayBuffer | null | undefined): number | null {
  if (!data || data.byteLength <= FLAGS_AT) return null;
  return new Uint8Array(data)[FLAGS_AT];
}

/** What an assertion gives: the PRF output and the passkey's backup state NOW. */
export interface Assertion {
  /** The caller zero-fills it as soon as the core copied it. */
  prf: Uint8Array;
  /** BS of this assertion, null when unreadable. */
  backupState: boolean | null;
}

/**
 * Asks the authenticator for the PRF output of `credentialId` (a user-verified assertion). The answer
 * is refused unless it names that very credential and carries the user-verified flag: the browser may
 * not substitute another passkey, nor skip the verification the design relies on. The caller owns the
 * bytes and zero-fills them once the core holds a copy.
 */
export async function assertPrf(credentialId: Uint8Array, salt: Uint8Array): Promise<Assertion> {
  Log.d('VSS', 'passkey assertion for the PC space');
  let answered: Credential | null;
  try {
    answered = await navigator.credentials.get({
      publicKey: {
        challenge: random(32),
        allowCredentials: [{ type: 'public-key', id: credentialId as BufferSource }],
        userVerification: 'required',
        extensions: { prf: { eval: { first: salt as BufferSource } } },
      },
    });
  } catch (e) {
    return classified(e, 'assertion');
  }
  const assertion = answered as PublicKeyCredential | null;
  if (!assertion) {
    Log.w('VSS', 'the passkey assertion answered nothing - treated as dismissed');
    throw new VssError('pc-cancelled');
  }
  // The one read of the results: the view is zeroed on every refusal below.
  const prf = prfBytes(assertion.getClientExtensionResults());
  const refuse = (code: 'pc-no-prf' | 'pc-wrong-passkey' | 'pc-unverified', why: string): never => {
    Log.w('VSS', `the passkey assertion is refused: ${why}`);
    prf?.fill(0);
    throw new VssError(code);
  };
  if (!sameBytes(new Uint8Array(assertion.rawId), credentialId)) {
    return refuse('pc-wrong-passkey', 'it names another credential');
  }
  const flags = flagsOf((assertion.response as AuthenticatorAssertionResponse).authenticatorData);
  if (flags === null || (flags & UV) === 0) return refuse('pc-unverified', 'no user verification');
  if (!prf) return refuse('pc-no-prf', 'no PRF output');
  return { prf, backupState: (flags & BS) !== 0 };
}

/**
 * Makes the passkey of this PC and reads its first PRF output. `salt` is the core's own
 * (`vss_pc_prf_input`). The creation is refused when the extension is not enabled; some authenticators
 * only compute the output at an assertion, so one more follows when the creation gave none.
 * `accountLabel` is what the operating system's passkey list shows, so two accounts of one PC can be
 * told apart.
 */
export async function makePasskey(salt: Uint8Array, accountLabel: string): Promise<MadePasskey> {
  Log.d('VSS', 'passkey creation for the PC space');
  if (!webAuthnPresent()) {
    Log.w('VSS', 'no WebAuthn in this browser - the PC space is refused');
    throw new VssError('pc-no-prf');
  }
  const label = m.vss_pc_passkey_name({ account: accountLabel });
  let created: Credential | null;
  try {
    created = await navigator.credentials.create({
      publicKey: {
        rp: { name: 'Canari' },
        user: { id: random(16), name: label, displayName: label },
        challenge: random(32),
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
        extensions: { prf: { eval: { first: salt as BufferSource } } },
      },
    });
  } catch (e) {
    return classified(e, 'creation');
  }
  const credential = created as PublicKeyCredential | null;
  if (!credential) {
    Log.w('VSS', 'the passkey creation answered nothing - treated as dismissed');
    throw new VssError('pc-cancelled');
  }
  // The one read of the results.
  const results = credential.getClientExtensionResults();
  const made = prfBytes(results);
  if (results.prf?.enabled !== true) {
    made?.fill(0);
    Log.w('VSS', 'the authenticator does not offer PRF - the PC space is refused');
    throw new VssError('pc-no-prf');
  }
  const flags = flagsOf(
    (credential.response as AuthenticatorAttestationResponse).getAuthenticatorData?.()
  );
  // An unreadable authenticator data is refused like a missing flag: no fallback (the assertion path
  // refuses the same case), so the user verification the design relies on is always checked.
  if (flags === null || (flags & UV) === 0) {
    made?.fill(0);
    Log.w('VSS', 'the new passkey did not verify the user, or says nothing of it - refused');
    throw new VssError('pc-unverified');
  }
  const credentialId = new Uint8Array(credential.rawId.slice(0));
  const prf = made ?? (await assertPrf(credentialId, salt)).prf;
  return {
    credentialId,
    prf,
    backupEligible: (flags & BE) !== 0,
    backupState: (flags & BS) !== 0,
  };
}
