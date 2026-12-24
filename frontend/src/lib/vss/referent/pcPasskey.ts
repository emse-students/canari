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

/** The PRF output of a result, or a `pc-no-prf` refusal: an authenticator that ignores the extension. */
function prfOf(credential: PublicKeyCredential): Uint8Array | null {
  const prf = credential.getClientExtensionResults().prf;
  const first = prf?.results?.first;
  if (!first) return null;
  // A view over the buffer the browser gave: zero-filling it clears the original.
  return first instanceof ArrayBuffer
    ? new Uint8Array(first)
    : new Uint8Array(first.buffer, first.byteOffset, first.byteLength);
}

/**
 * Asks the authenticator for the PRF output of `credentialId` (a user-verified assertion). The caller
 * owns the bytes and zero-fills them once the core holds a copy.
 */
export async function assertPrf(credentialId: Uint8Array, salt: Uint8Array): Promise<Uint8Array> {
  Log.d('VSS', 'passkey assertion for the PC space');
  let assertion: Credential | null;
  try {
    assertion = await navigator.credentials.get({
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
  const prf = assertion ? prfOf(assertion as PublicKeyCredential) : null;
  if (!prf) {
    Log.w('VSS', 'the passkey answered without a PRF output - refused');
    throw new VssError('pc-no-prf');
  }
  return prf;
}

/**
 * Makes the passkey of this PC and reads its first PRF output. `salt` is the core's own
 * (`vss_pc_prf_salt`). The creation is refused when the extension is not enabled; some authenticators
 * only compute the output at an assertion, so one more follows when the creation gave none.
 */
export async function makePasskey(salt: Uint8Array): Promise<MadePasskey> {
  Log.d('VSS', 'passkey creation for the PC space');
  if (!webAuthnPresent()) {
    Log.w('VSS', 'no WebAuthn in this browser - the PC space is refused');
    throw new VssError('pc-no-prf');
  }
  let created: Credential | null;
  try {
    created = await navigator.credentials.create({
      publicKey: {
        rp: { name: 'Canari' },
        user: {
          id: random(16),
          name: m.vss_pc_passkey_name(),
          displayName: m.vss_pc_passkey_name(),
        },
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
  if (credential.getClientExtensionResults().prf?.enabled !== true) {
    Log.w('VSS', 'the authenticator does not offer PRF - the PC space is refused');
    throw new VssError('pc-no-prf');
  }
  const credentialId = new Uint8Array(credential.rawId.slice(0));
  const { backupEligible, backupState } = backupFlags(credential);
  const prf = prfOf(credential) ?? (await assertPrf(credentialId, salt));
  return { credentialId, prf, backupEligible, backupState };
}

/**
 * The backup flags of the creation's authenticator data: BE (may be synced) and BS (is). Both null when
 * the browser does not expose the data, said in the log: the sync sentence then stays unsaid, which is
 * the cautious direction only if the caller treats null as "unknown", never as "not synced".
 */
function backupFlags(credential: PublicKeyCredential): {
  backupEligible: boolean | null;
  backupState: boolean | null;
} {
  const response = credential.response as AuthenticatorAttestationResponse;
  const data =
    typeof response.getAuthenticatorData === 'function' ? response.getAuthenticatorData() : null;
  if (!data || data.byteLength <= FLAGS_AT) {
    Log.w('VSS', 'the authenticator data is not readable - backup flags unknown');
    return { backupEligible: null, backupState: null };
  }
  const flags = new Uint8Array(data)[FLAGS_AT];
  return { backupEligible: (flags & BE) !== 0, backupState: (flags & BS) !== 0 };
}
