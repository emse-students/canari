/**
 * How a PIN verifier is held at rest (docs/wiki/services/chat-delivery-security-and-link-preview.md,
 * "The PIN verifier at rest").
 *
 * The client sends PBKDF2(PIN). A row stores Argon2id(that value, per-row salt) with a server-side
 * PEPPER as Argon2's secret input, so testing a guess needs the environment as well as the database.
 *
 * `verifierScheme` says which form a row holds: {@link PIN_SCHEME_RAW} (the client's verifier as
 * received) or {@link PIN_SCHEME_ARGON2}. BOTH ARE ALWAYS READ. Which one is WRITTEN is the switch
 * {@link PIN_WRITE_HASHED_ENV}, off by default: a build from before reads a hashed row as a wrong
 * PIN, so hashed writes start only once every replica carries this read path and no rollback below
 * it is planned. With the switch on, a raw row is upgraded by its next successful check, never by a
 * clock.
 *
 * ROTATING OR LOSING THE PEPPER MAKES EVERY UPGRADED PIN ANSWER `mismatch`: a member's only way back
 * is then a PIN reset, which loses their history. There is no rotation path.
 */
import * as crypto from 'crypto';
import { hashRaw } from '@node-rs/argon2';
import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';

/** The environment variable holding the pepper. */
export const PIN_PEPPER_ENV = 'PIN_VERIFIER_PEPPER';

/** `1` writes hashed rows and upgrades raw ones; anything else writes raw. */
export const PIN_WRITE_HASHED_ENV = 'PIN_VERIFIER_WRITE_HASHED';

/** The shortest pepper accepted (`openssl rand -hex 32` gives 64 characters). */
export const PIN_PEPPER_MIN_LENGTH = 32;

/** The row holds the client's verifier as received (64 hex), or a marker that is not a hash. */
export const PIN_SCHEME_RAW = 'raw';

/** The row holds `<salt hex>$<tag hex>`, Argon2id with {@link PIN_ARGON2_PARAMS} and the pepper. */
export const PIN_SCHEME_ARGON2 = 'argon2id-v1';

/**
 * OWASP's Argon2id minimum (19 MiB, 2 passes, 1 lane). Argon2id is the library's default algorithm.
 * Changing any of these needs a new scheme name: rows of this one would stop matching.
 */
export const PIN_ARGON2_PARAMS = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

const HASHED_FORM = /^([0-9a-f]{32})\$([0-9a-f]{64})$/;

/** The stored form of one row. */
export interface StoredPinVerifier {
  verifier: string;
  verifierScheme: string;
}

/** Hashes and compares PIN verifiers under the server's pepper. */
@Injectable()
export class PinVerifierHasher {
  private readonly logger = new Logger(PinVerifierHasher.name);
  private readonly pepper: Buffer;

  /** Whether writes are hashed ({@link PIN_WRITE_HASHED_ENV}); reading never depends on it. */
  readonly writesHashed: boolean;

  /** Throws when the pepper is absent or short: the application does not start without it. */
  constructor() {
    // The trim and the deploy's length check (`min_length` in infrastructure/deploy/render-env.sh,
    // which measures the value UNTRIMMED) must stay consistent: a value padded with whitespace
    // passes there and can be refused here. The trimmed bytes are the key, so changing the trim
    // changes the pepper of every hashed row.
    const value = process.env[PIN_PEPPER_ENV]?.trim() ?? '';
    if (value.length < PIN_PEPPER_MIN_LENGTH) {
      const what = value ? `only ${value.length} characters` : 'not set';
      this.logger.error(
        `[PIN_PEPPER] ${PIN_PEPPER_ENV} is ${what} - refusing to start: PIN verifiers cannot be hashed or checked without a pepper of at least ${PIN_PEPPER_MIN_LENGTH} characters (openssl rand -hex 32; infrastructure/MIGRATION.md)`
      );
      throw new Error(`${PIN_PEPPER_ENV} is ${what}`);
    }
    this.pepper = Buffer.from(value, 'utf8');
    const flag = process.env[PIN_WRITE_HASHED_ENV];
    this.writesHashed = flag?.trim() === '1';
    this.logger.log(
      this.writesHashed
        ? `[PIN_VERIFIER] mode: hashed writes (${PIN_SCHEME_ARGON2}), raw rows upgraded on a successful check`
        : `[PIN_VERIFIER] mode: raw writes, both forms read (${PIN_WRITE_HASHED_ENV} is ${flag === undefined ? 'unset' : JSON.stringify(flag)}, not 1)`
    );
  }

  /** What a write stores for a 64-hex verifier, in the form the switch asks for. */
  async toStored(verifierHex: string): Promise<StoredPinVerifier> {
    return this.writesHashed
      ? { verifier: await this.hash(verifierHex), verifierScheme: PIN_SCHEME_ARGON2 }
      : { verifier: verifierHex, verifierScheme: PIN_SCHEME_RAW };
  }

  /** The {@link PIN_SCHEME_ARGON2} form of a 64-hex verifier, under a fresh salt. */
  async hash(verifierHex: string): Promise<string> {
    const salt = crypto.randomBytes(16);
    const tag = await this.derive(verifierHex, salt);
    return `${salt.toString('hex')}$${tag.toString('hex')}`;
  }

  /**
   * Whether `verifierHex` is the PIN the row holds, compared in constant time. A row in a form this
   * build cannot read is a 500, never `false`: "wrong PIN" would send its owner to a PIN reset.
   */
  async matches(row: StoredPinVerifier, verifierHex: string): Promise<boolean> {
    if (row.verifierScheme === PIN_SCHEME_RAW) {
      return constantTimeEqual(Buffer.from(row.verifier, 'hex'), Buffer.from(verifierHex, 'hex'));
    }
    const parts = row.verifierScheme === PIN_SCHEME_ARGON2 ? HASHED_FORM.exec(row.verifier) : null;
    if (!parts) {
      this.logger.error(
        `[PIN_VERIFIER] unreadable stored verifier (scheme ${JSON.stringify(row.verifierScheme)}, length ${row.verifier.length}) - nothing compared`
      );
      throw new InternalServerErrorException('stored verifier unreadable');
    }
    const tag = await this.derive(verifierHex, Buffer.from(parts[1], 'hex'));
    return constantTimeEqual(Buffer.from(parts[2], 'hex'), tag);
  }

  private derive(verifierHex: string, salt: Buffer): Promise<Buffer> {
    return hashRaw(Buffer.from(verifierHex, 'hex'), {
      ...PIN_ARGON2_PARAMS,
      salt,
      secret: this.pepper,
    });
  }
}

/** `timingSafeEqual` behind a length check (it throws on unequal lengths). */
function constantTimeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
