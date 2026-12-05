import { readMlsOpaque } from './mls-tls';
import { asciiLowercase, parseLeafIdentity } from './sanitize';

/** RFC 9420 `ProtocolVersion.mls10`. */
const MLS10 = 1;
/** RFC 9420 `WireFormat.mls_group_info`. */
const WIRE_FORMAT_GROUP_INFO = 4;
/** RFC 9420 `ExtensionType.ratchet_tree`. */
const EXTENSION_RATCHET_TREE = 2;
/** RFC 9420 `CredentialType.basic` - the only credential this estate mints. */
const CREDENTIAL_BASIC = 1;

/**
 * The BasicCredential identity of the leaf at `leafIndex` in the ratchet tree a stored external-join
 * base carries - or null when that leaf is blank, absent, not a basic credential, or the bytes do
 * not parse.
 *
 * The base is what `export_group_info` produces in `frontend/mls-core`: an `MLSMessage` whose body
 * is a `GroupInfo` (RFC 9420 section 12.4.3) exported WITH the `ratchet_tree` extension (section
 * 12.4.3.3), so the whole public tree is in the clear. Leaf `i` is node `2i` of that tree (section
 * 4.1); every field skipped here is a `<V>` vector or a fixed-width integer, so nothing beyond the
 * TLS presentation language is needed to walk it.
 *
 * WHY THE SERVER READS IT: an external commit may remove only the joiner's own prior leaf (RFC 9420
 * section 12.4.3.2). The commit names the removed leaf by INDEX; its identity is in the tree of the
 * base the joiner built on, which is this row. Nothing here verifies the GroupInfo's signature: the
 * row is what this server stored and served, and a member's client is where the rule is enforced
 * against the tree it holds (`refuse_foreign_external_remove` in `mls-core`).
 */
export function groupInfoLeafIdentity(groupInfoBase64: string, leafIndex: number): string | null {
  const tree = readRatchetTreeExtension(Buffer.from(groupInfoBase64, 'base64'));
  if (!tree) return null;
  let found: string | null = null;
  walkTreeLeaves(tree, (index, identity) => {
    if (index !== leafIndex) return false;
    found = identity;
    return true;
  });
  return found;
}

/**
 * Whether the ratchet tree a stored external-join base carries holds a leaf of `userId` - `true`,
 * `false`, or null when the base carries no tree or its bytes do not parse to the end.
 *
 * THE SERVER'S READING OF THE ADMISSION RULE'S ONE FACT (slice 4 of the admission fix-forward,
 * docs/wiki/protocols/admission-fix-forward.md): the entrant's `external_join_standing` and every
 * member's `judge_external_commit` read the same question off the same tree - does the user entering
 * by external commit already hold a leaf? The base this row stores at the commit's base epoch IS that
 * tree, so the ordering point can answer it before the epoch moves. Users are compared as `mls-core`'s
 * `canonical_user_of` compares them: the user half ASCII-lowercased ({@link asciiLowercase}), and a
 * legacy bare credential (no `:`) read as a user id. A `false` is said only once EVERY node was read,
 * so a tree that stops parsing half-way never reads as "no leaf"; a `true` may stop at the first leaf.
 * Nothing here verifies the GroupInfo's signature, as for {@link groupInfoLeafIdentity}.
 */
export function groupInfoHoldsUser(groupInfoBase64: string, userId: string): boolean | null {
  const tree = readRatchetTreeExtension(Buffer.from(groupInfoBase64, 'base64'));
  if (!tree) return null;
  const wanted = asciiLowercase(userId.trim());
  let holds = false;
  const complete = walkTreeLeaves(tree, (_index, identity) => {
    holds = identity !== null && leafUserOf(identity) === wanted;
    return holds;
  });
  return holds ? true : complete ? false : null;
}

/** The canonical user half of a leaf identity (`mls-core`'s `canonical_user_of`), or null. */
function leafUserOf(identity: string): string | null {
  if (identity.length > 0 && !identity.includes(':')) return asciiLowercase(identity);
  const leaf = parseLeafIdentity(identity);
  return leaf ? asciiLowercase(leaf.userId) : null;
}

/**
 * Walks every node of a `ratchet_tree` vector, handing each LEAF slot to `visit` with its leaf index
 * and its BasicCredential identity (null for a blank leaf); `visit` returns `true` to stop. Answers
 * `true` when the walk stopped or reached the end, `false` when the bytes stopped parsing first.
 * Leaf `i` is node `2i` (RFC 9420 section 4.1).
 */
function walkTreeLeaves(
  tree: Buffer,
  visit: (leafIndex: number, identity: string | null) => boolean
): boolean {
  let offset = 0;
  for (let node = 0; offset < tree.length; node++) {
    const present = tree[offset];
    offset += 1;
    if (present === 0) {
      if (node % 2 === 0 && visit(node / 2, null)) return true;
      continue;
    }
    if (present !== 1 || offset >= tree.length) return false;
    const nodeType = tree[offset];
    offset += 1;
    if (nodeType === 1) {
      const leaf = readLeafNode(tree, offset);
      if (!leaf) return false;
      if (visit(node / 2, leaf.identity)) return true;
      offset = leaf.next;
    } else if (nodeType === 2) {
      const next = skipParentNode(tree, offset);
      if (next === null) return false;
      offset = next;
    } else {
      return false;
    }
  }
  return true;
}

/** The `optional<Node> ratchet_tree<V>` vector's contents, or null when the base carries none. */
function readRatchetTreeExtension(bytes: Buffer): Buffer | null {
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== MLS10) return null;
  if (bytes.readUInt16BE(2) !== WIRE_FORMAT_GROUP_INFO) return null;
  // GroupContext: version, cipher_suite, group_id<V>, epoch (u64), then tree_hash<V>,
  // confirmed_transcript_hash<V> and extensions<V>.
  const groupId = readMlsOpaque(bytes, 4 + 4);
  if (!groupId) return null;
  let offset = groupId.next + 8;
  for (let i = 0; i < 3; i++) {
    const v = readMlsOpaque(bytes, offset);
    if (!v) return null;
    offset = v.next;
  }
  // GroupInfo.extensions<V>, where the ratchet tree travels.
  const extensions = readMlsOpaque(bytes, offset);
  if (!extensions) return null;
  let at = 0;
  const list = extensions.bytes;
  while (at < list.length) {
    if (list.length < at + 2) return null;
    const type = list.readUInt16BE(at);
    const data = readMlsOpaque(list, at + 2);
    if (!data) return null;
    if (type === EXTENSION_RATCHET_TREE) return readMlsOpaque(data.bytes, 0)?.bytes ?? null;
    at = data.next;
  }
  return null;
}

/**
 * A `LeafNode` (RFC 9420 section 7.2) from `offset`: its BasicCredential identity, and the offset
 * after it. Null for a credential that is not basic, an unknown source, or truncated bytes.
 */
function readLeafNode(bytes: Buffer, offset: number): { identity: string; next: number } | null {
  const encryptionKey = readMlsOpaque(bytes, offset);
  if (!encryptionKey) return null;
  const signatureKey = readMlsOpaque(bytes, encryptionKey.next);
  if (!signatureKey) return null;
  let at = signatureKey.next;
  if (bytes.length < at + 2 || bytes.readUInt16BE(at) !== CREDENTIAL_BASIC) return null;
  const identity = readMlsOpaque(bytes, at + 2);
  if (!identity) return null;
  at = identity.next;
  // Capabilities: versions, cipher_suites, extensions, proposals, credentials - five <V> vectors.
  for (let i = 0; i < 5; i++) {
    const v = readMlsOpaque(bytes, at);
    if (!v) return null;
    at = v.next;
  }
  // leaf_node_source: key_package (lifetime, two u64), update (nothing), commit (parent_hash<V>).
  if (at >= bytes.length) return null;
  const source = bytes[at];
  at += 1;
  if (source === 1) at += 16;
  else if (source === 3) {
    const parentHash = readMlsOpaque(bytes, at);
    if (!parentHash) return null;
    at = parentHash.next;
  } else if (source !== 2) return null;
  const extensions = readMlsOpaque(bytes, at);
  if (!extensions) return null;
  const signature = readMlsOpaque(bytes, extensions.next);
  if (!signature) return null;
  return { identity: identity.bytes.toString('utf8'), next: signature.next };
}

/** Skips a `ParentNode`: encryption_key<V>, parent_hash<V>, unmerged_leaves<V>. */
function skipParentNode(bytes: Buffer, offset: number): number | null {
  let at = offset;
  for (let i = 0; i < 3; i++) {
    const v = readMlsOpaque(bytes, at);
    if (!v) return null;
    at = v.next;
  }
  return at;
}
