import { readMlsOpaque } from './mls-tls';

/**
 * The conversation-kind extension type a Canari KeyPackage lists in its leaf capabilities
 * (`frontend/mls-core/src/conversation_kind.rs`, `CONVERSATION_KIND_EXTENSION_TYPE`; private range).
 */
export const CONVERSATION_KIND_EXTENSION_TYPE = 0xf1ca;

/**
 * THE SERVER'S SWITCH for the conversation-kind filter (decision 2 of the design,
 * `docs/wiki/backlog.d/dm-marker-signed-in-the-group-context.md`), OFF BY DEFAULT: `1` in
 * `KEY_PACKAGE_KIND_FILTER` opens it, nothing else. While open, a claim never hands out a KeyPackage
 * whose leaf does not list {@link CONVERSATION_KIND_EXTENSION_TYPE} (the OLD format), because a
 * marked group cannot admit one. Nothing is deleted: the row stays and expires on its own.
 *
 * **WHAT OPENING IT COSTS TODAY** (review of #5608, 2027-01-01): `getUserDevices` (the claim behind
 * every DM and group creation) drops a device with no servable package, so a device that has not
 * reconnected since its build lists the type is unreachable until it does; and opening it
 * republishes nothing (the client's remint runs on connect either way). The `it.failing` test in
 * `devices.controller.kind-filter.spec.ts` names that cost. Read
 * `tools/read-only-sql/key-package-kind-served.sql` before flipping.
 */
export function keyPackageKindFilterEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.KEY_PACKAGE_KIND_FILTER === '1';
}

/** What a serialized KeyPackage says about the marker type. `unreadable` is never "lacks". */
export type KeyPackageKindVerdict = 'lists' | 'lacks' | 'unreadable';

/** RFC 9420 `CredentialType.basic`, the only credential this estate mints. */
const CREDENTIAL_BASIC = 1;

/**
 * The extension types a serialized KeyPackage lists in its LEAF capabilities, or null when the bytes
 * are not an MLS 1.0 KeyPackage with a basic credential that this reader can walk.
 *
 * RFC 9420 section 10 then 7.2: `version || cipher_suite || init_key<V> || leaf_node`, and a leaf
 * begins `encryption_key<V> || signature_key<V> || credential || capabilities` where capabilities
 * are `versions<V> || cipher_suites<V> || extensions<V> || ...`. The TS twin of
 * `tools/key-package-kind-census/census.mjs` (`leafExtensionTypes`), which counts the same fact on
 * the served rows. Nothing here verifies the package's signature: the server records what a device
 * published, as `readKeyPackageLeaf` does.
 */
export function readLeafExtensionTypes(keyPackageBase64: string): number[] | null {
  const bytes = Buffer.from(keyPackageBase64, 'base64');
  if (bytes.length < 4) return null;
  let at = 4; // protocol version (u16) and cipher suite (u16)
  const initKey = readMlsOpaque(bytes, at);
  if (!initKey) return null;
  at = initKey.next;
  const encryptionKey = readMlsOpaque(bytes, at);
  if (!encryptionKey) return null;
  const signatureKey = readMlsOpaque(bytes, encryptionKey.next);
  if (!signatureKey) return null;
  at = signatureKey.next;
  if (bytes.length < at + 2 || bytes.readUInt16BE(at) !== CREDENTIAL_BASIC) return null;
  const identity = readMlsOpaque(bytes, at + 2);
  if (!identity) return null;
  const versions = readMlsOpaque(bytes, identity.next);
  if (!versions) return null;
  const suites = readMlsOpaque(bytes, versions.next);
  if (!suites) return null;
  const extensions = readMlsOpaque(bytes, suites.next);
  if (!extensions || extensions.bytes.length % 2 !== 0) return null;
  const types: number[] = [];
  for (let i = 0; i < extensions.bytes.length; i += 2) types.push(extensions.bytes.readUInt16BE(i));
  return types;
}

/** Whether a serialized KeyPackage lists the conversation-kind type in its leaf capabilities. */
export function keyPackageKindVerdict(keyPackageBase64: string): KeyPackageKindVerdict {
  const types = readLeafExtensionTypes(keyPackageBase64);
  if (types === null) return 'unreadable';
  return types.includes(CONVERSATION_KIND_EXTENSION_TYPE) ? 'lists' : 'lacks';
}

/**
 * Whether the claim may hand `keyPackageBase64` out under the filter. Only a package that is READ
 * and LACKS the type is held back: an unreadable one is served (the filter's question is not "is it
 * well formed" - the adder's own validation types that refusal), and the caller logs it.
 */
export function kindFilterServes(keyPackageBase64: string, filterOpen: boolean): boolean {
  if (!filterOpen) return true;
  return keyPackageKindVerdict(keyPackageBase64) !== 'lacks';
}
