import type { Logger } from '@nestjs/common';

/**
 * The conversation-kind group-context extension type (`frontend/mls-core/src/conversation_kind.rs`,
 * `CONVERSATION_KIND_EXTENSION_TYPE`): private range, pinned there and mirrored here.
 */
export const CONVERSATION_KIND_EXTENSION_TYPE = 0xf1ca;

/** The environment key of the filter's switch: a literal row of `infrastructure/deploy/env-manifest.tsv`. */
export const KEY_PACKAGE_KIND_FILTER_ENV = 'KEY_PACKAGE_KIND_FILTER';

const BASIC_CREDENTIAL = 1;

/** A cursor over TLS-encoded bytes (RFC 9420 section 2.1). Throws `truncated` past the end. */
class Reader {
  pos = 0;

  constructor(private readonly bytes: Uint8Array) {}

  take(n: number): Uint8Array {
    if (n < 0 || this.pos + n > this.bytes.length) throw new Error('truncated');
    const out = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  u16(): number {
    const b = this.take(2);
    return (b[0] << 8) | b[1];
  }

  /** An MLS variable-length integer (RFC 9420 section 2.1.2), minimal form only. */
  varint(): number {
    const first = this.take(1)[0];
    const prefix = first >> 6;
    if (prefix === 0) return first;
    if (prefix === 1) {
      const v = ((first & 0x3f) << 8) | this.take(1)[0];
      if (v < 64) throw new Error('non-minimal varint');
      return v;
    }
    if (prefix === 2) {
      const rest = this.take(3);
      const v = (first & 0x3f) * 2 ** 24 + (rest[0] << 16) + (rest[1] << 8) + rest[2];
      if (v < 16384) throw new Error('non-minimal varint');
      return v;
    }
    throw new Error('unsupported varint');
  }

  /** An `opaque<V>` vector, as a sub-reader. */
  vector(): Reader {
    return new Reader(this.take(this.varint()));
  }

  get done(): boolean {
    return this.pos === this.bytes.length;
  }
}

/**
 * The extension types a serialised KeyPackage lists in its leaf capabilities.
 *
 * The ONE parser: the delivery service's filter and `tools/key-package-kind-census` both read it,
 * so the count the lead measures is the very judgement the server applies.
 *
 * @param bytes A TLS-serialised MLS KeyPackage.
 * @throws when the bytes are not a KeyPackage with a basic credential.
 */
export function leafExtensionTypes(bytes: Uint8Array): number[] {
  const r = new Reader(bytes);
  r.u16(); // protocol version
  r.u16(); // cipher suite
  r.vector(); // init key
  r.vector(); // encryption key
  r.vector(); // signature key
  const credentialType = r.u16();
  if (credentialType !== BASIC_CREDENTIAL) throw new Error(`credential type ${credentialType}`);
  r.vector(); // identity
  r.vector(); // versions
  r.vector(); // cipher suites
  const extensions = r.vector();
  const types: number[] = [];
  while (!extensions.done) types.push(extensions.u16());
  return types;
}

/** What a package's leaf capabilities say about the conversation-kind type. */
export type KeyPackageKindSupport = 'lists' | 'lacks' | 'unreadable';

/**
 * Classifies a base64 KeyPackage. `unreadable` is its own answer and is NEVER read as `lists`: a
 * package this parser cannot read is not one the filter may vouch for.
 */
export function classifyKeyPackageKind(base64: string): KeyPackageKindSupport {
  try {
    const bytes = Uint8Array.from(Buffer.from(base64.trim(), 'base64'));
    if (bytes.length === 0) return 'unreadable';
    return leafExtensionTypes(bytes).includes(CONVERSATION_KIND_EXTENSION_TYPE) ? 'lists' : 'lacks';
  } catch {
    return 'unreadable';
  }
}

/**
 * READS THE FILTER'S SWITCH, ONCE, AT BOOT (decision 2 of
 * `docs/wiki/backlog.d/dm-marker-signed-in-the-group-context.md`).
 *
 * OFF (unset or `false`) serves every package as before, so the filter is inert until a commit
 * turns the row of `env-manifest.tsv` to `true` - which happens only together with
 * `CONVERSATION_KIND_MARKER_OPEN` in the client, once the floor and the measured zero hold
 * (`docs/wiki/legacy-compatibility.md`). Anything other than `true`/`false` THROWS, so the service
 * does not boot: a switch that cannot be read is never read as open, and a typo is never read as
 * closed.
 */
export function readKeyPackageKindFilter(
  raw: string | undefined,
  logger: Pick<Logger, 'log'>
): boolean {
  const value = raw?.trim() ?? '';
  if (value !== '' && value !== 'true' && value !== 'false') {
    throw new Error(`${KEY_PACKAGE_KIND_FILTER_ENV} must be "true" or "false", got "${value}"`);
  }
  const on = value === 'true';
  logger.log(
    `[KP] ${KEY_PACKAGE_KIND_FILTER_ENV}=${on} - ` +
      (on
        ? 'a key package lacking the conversation-kind capability is not served'
        : 'every key package is served whatever its capabilities')
  );
  return on;
}

/**
 * Whether a package may be served under the filter. With the filter OFF every package may (the
 * parser is not even run); ON, only one that LISTS the type: `lacks` and `unreadable` are both kept
 * back, and the caller logs which.
 */
export function mayServeKeyPackage(
  base64: string,
  filterOn: boolean
): KeyPackageKindSupport | 'serve' {
  if (!filterOn) return 'serve';
  const support = classifyKeyPackageKind(base64);
  return support === 'lists' ? 'serve' : support;
}
