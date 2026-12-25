/**
 * The two halves of an MLS credential identity, `userId:deviceId` - minted in exactly one place
 * (`mls-core/src/state.rs`) and parsed here, and only here.
 *
 * AN IDENTITY CARRIES AT MOST ONE COLON, and one with more is REFUSED: both halves read as `''`,
 * which names no user and no device, so no comparison can match it. The ids come from the server
 * and from credentials, and a second colon would let `a:b:c` read as user `a` with device `b:c`
 * here while another reader split it elsewhere. Rust refuses the same shape where it binds a
 * KeyPackage to its device (`device_trust::is_well_formed_identity`).
 */

/** Identities already reported as malformed this session, so each is said once. */
const reportedMalformed = new Set<string>();

/** Whether `identity` holds more than one colon - and says so, once per identity. */
function isMalformed(identity: string): boolean {
  if (identity.indexOf(':') === identity.lastIndexOf(':')) return false;
  if (!reportedMalformed.has(identity)) {
    reportedMalformed.add(identity);
    console.error(
      `[IDENTITY] refused a leaf identity with more than one ':' (${identity.length} chars) - it names nobody`
    );
  }
  return true;
}

/**
 * A user id in its canonical form: ASCII letters lowercased, nothing else touched - exactly Rust's
 * `to_ascii_lowercase`, so a non-ASCII id compares the same on both sides. Every comparison of a
 * user id against a leaf's user half goes through it.
 */
export function canonicalUserId(userId: string): string {
  return userId.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/**
 * THE ONE CANONICAL FORM OF A DEVICE IDENTITY, the TypeScript twin of Rust's
 * `device_trust::canonical_identity` (which keys the pins and binds every KeyPackage): the user half
 * through {@link canonicalUserId}, the device half exact. `null` for anything but one colon between
 * two non-empty halves - such an identity names no device, so it equals nothing.
 *
 * Every TypeScript comparison of two device identities uses it (or {@link sameDeviceIdentity} /
 * {@link treeHoldsDevice}): a spelling Rust takes for a pinned device must never read here as
 * another device, or the caller falls through to an Add Rust then refuses.
 */
export function canonicalIdentity(identity: string): string | null {
  if (isMalformed(identity)) return null;
  const colon = identity.indexOf(':');
  if (colon <= 0 || colon === identity.length - 1) return null;
  return `${canonicalUserId(identity.slice(0, colon))}:${identity.slice(colon + 1)}`;
}

/** Whether two identities name the same device under {@link canonicalIdentity}. */
export function sameDeviceIdentity(a: string, b: string): boolean {
  const ca = canonicalIdentity(a);
  return ca !== null && ca === canonicalIdentity(b);
}

/** Whether `leafIdentities` (a tree, `getGroupMemberIdentities`) holds the device `userId:deviceId`. */
export function treeHoldsDevice(
  leafIdentities: readonly string[],
  userId: string,
  deviceId: string
): boolean {
  const wanted = canonicalIdentity(`${userId}:${deviceId}`);
  return wanted !== null && leafIdentities.some((leaf) => canonicalIdentity(leaf) === wanted);
}

/**
 * Whether `leafIdentities` (a tree, `getGroupMemberIdentities`) holds ANY leaf of `userId` - the
 * question an automatic Add asks before it brings a device in: a device of a user already in the
 * tree is a member's device, one of a user absent from it is a new person, whom only a member's own
 * gesture admits. A legacy bare leaf names its user ({@link canonicalUserOf}), so it counts.
 */
export function treeHoldsUser(leafIdentities: readonly string[], userId: string): boolean {
  const wanted = canonicalUserId(userId);
  return wanted !== '' && leafIdentities.some((leaf) => canonicalUserOf(leaf) === wanted);
}

/**
 * The user a leaf identity names, canonical ({@link canonicalUserId}), or `null` when it names
 * nobody - the twin of Rust's `device_trust::canonical_user_of`.
 *
 * TWO SHAPES ARE READ: a device identity `user:device` ({@link canonicalIdentity}), and the LEGACY
 * BARE `user` credential builds before device identities wrote (no colon). A bare leaf names its user
 * and NO device: {@link canonicalIdentity} refuses it, so it never matches `user:device`. Kept until
 * no held tree carries a bare leaf (docs/wiki/legacy-compatibility.md).
 */
export function canonicalUserOf(identity: string): string | null {
  if (identity !== '' && !identity.includes(':')) return canonicalUserId(identity);
  const canonical = canonicalIdentity(identity);
  return canonical === null ? null : canonical.slice(0, canonical.indexOf(':'));
}

/** The user id of a leaf identity ({@link canonicalUserOf}); `''` for one that names nobody. */
export function userIdOfLeaf(identity: string): string {
  return canonicalUserOf(identity) ?? '';
}

/**
 * One half of a leaf identity the delivery service will answer about: the shape every route there
 * accepts for a user id or a device id (`libs/contracts/device-id.json`), untrimmed.
 */
export const ADDRESSABLE_HALF = /^[a-zA-Z0-9_.:@-]{1,128}$/;

/**
 * Whether the delivery service will answer about `identity` - exactly one colon between two halves
 * of {@link ADDRESSABLE_HALF}. The client twin of chat-delivery-service's `parseLeafIdentity`: both
 * run every case of `libs/contracts/leaf-identity.cases.json`.
 *
 * STRICTER THAN {@link canonicalIdentity}, which reads any one-colon identity - a credential in a
 * tree can carry a space, a non-ASCII letter or a 200-character half, and none of those is a device
 * the server ever registered. Checked BEFORE a leaf is sent, so a question is never built to be
 * refused (the server skips such an identity; it used to refuse the whole batch over one).
 */
export function isAddressableLeafIdentity(identity: string): boolean {
  const colon = identity.indexOf(':');
  if (colon === -1 || colon !== identity.lastIndexOf(':')) return false;
  return (
    ADDRESSABLE_HALF.test(identity.slice(0, colon)) &&
    ADDRESSABLE_HALF.test(identity.slice(colon + 1))
  );
}

/** The device id half of a leaf identity, or `''` when it carries none or is refused. */
export function deviceIdOfLeaf(identity: string): string {
  if (isMalformed(identity)) return '';
  const colon = identity.indexOf(':');
  return colon === -1 ? '' : identity.slice(colon + 1);
}

/**
 * Whether EVERY leaf of `leafIdentities` (a tree, `getGroupMemberIdentities`) belongs to `userId`, and
 * the tree is not empty: the one fact that makes a group "the account's own". A conversation with
 * oneself is decided from the MLS group's own members, never from a label the server attached.
 */
export function treeIsOnlyUser(leafIdentities: readonly string[], userId: string): boolean {
  const wanted = canonicalUserId(userId);
  return (
    wanted !== '' &&
    leafIdentities.length > 0 &&
    leafIdentities.every((leaf) => canonicalUserOf(leaf) === wanted)
  );
}

/** What a tree says of a would-be 1:1, from its leaves alone ({@link directTreeShape}). */
export type DirectTreeShape =
  /** This account holds a leaf and exactly ONE other user does: a DM with `peer`. */
  | { kind: 'confirmed'; peer: string }
  /** POSITIVE EVIDENCE of a group: two or more users other than this account hold a leaf. */
  | { kind: 'third-party' }
  /**
   * A 1:1 that is only MISSING a side, which proves nothing against it: no peer leaf (a revoked or
   * left peer device) or no leaf of this account (its own eviction), or a leaf that names nobody.
   * `lone` is the ONE other user the tree does name, when there is exactly one: a name that points
   * at somebody else cannot be a DM with that somebody.
   */
  | { kind: 'incomplete'; lone?: string };

/**
 * The shape of a would-be direct conversation, read from the MLS tree alone. ONLY `third-party`
 * says "this is a group": a tree that is merely missing the peer's leaves (a revoked device) or this
 * account's own (its eviction) is an `incomplete` 1:1, and a real DM must never be re-typed as a
 * group for it. A name or a label the server attached never reaches this; the leaves are the
 * group's own members, authenticated by MLS.
 */
export function directTreeShape(
  leafIdentities: readonly string[],
  userId: string
): DirectTreeShape {
  const me = canonicalUserId(userId);
  const others = new Set<string>();
  let holdsMe = false;
  let nameless = false;
  for (const leaf of leafIdentities) {
    const user = canonicalUserOf(leaf);
    if (user === null || user === '') nameless = true;
    else if (user === me) holdsMe = true;
    else others.add(user);
  }
  if (others.size >= 2) return { kind: 'third-party' };
  if (others.size === 1 && holdsMe && !nameless && me !== '') {
    return { kind: 'confirmed', peer: [...others][0] };
  }
  return others.size === 1 ? { kind: 'incomplete', lone: [...others][0] } : { kind: 'incomplete' };
}
