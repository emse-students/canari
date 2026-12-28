/**
 * A sealed community state record: its format, its sealing and the check of its author.
 *
 * A record is ONE message of a one-message Graine v2 session (a fresh seed and session id per
 * write): the header binds the record's kind and id (the reserved `channelId` text of
 * {@link stateScopeOf}), the session, the minter and the index, which IS the record's counter. The
 * sealed plaintext carries the content, the origin and the plaintext revision the record mirrors.
 *
 * Pure like `graineV2.ts`: every input is an argument. E1a reads and opens; the writer is E1b.
 *
 * Protocol: `docs/wiki/protocols/sealed-names.md` (slice E1).
 */

import {
  openWithGraineV2,
  sealWithGraineV2,
  type GraineSealedV2,
  type GraineSignatureEngine,
} from '$lib/crypto/graineV2';
import { normalizeNickname } from '$lib/utils/users/nicknameRules';
import { stateChannelIdOf, type StateScope } from './stateScope';

/** `authored`: a permission holder wrote it on purpose. `mirrored`: re-sealed from the server's plaintext. */
type StateRecordOrigin = 'authored' | 'mirrored';

/** What a record says, by kind. */
type StateContent =
  | { kind: 'community'; name: string; slug: string }
  | { kind: 'salon'; name: string }
  /** `labels` maps a role id to its `displayLabel`. */
  | { kind: 'roles'; labels: Record<string, string> }
  /** `nickname` null is a RESET: the member has no nickname, dated like a set by the record's counter. */
  | { kind: 'nickname'; nickname: string | null };

/** The sealed plaintext of a record. */
export interface StateRecordBody {
  content: StateContent;
  origin: StateRecordOrigin;
  /** The plaintext revision of its kind this record mirrors; also a clear column server-side. */
  basedOnPlainRev: number;
}

/** A record that does not parse to the shape its scope promises. */
export class StateRecordFormatError extends Error {
  constructor(what: string) {
    super(`[STATE] malformed state record: ${what}`);
    this.name = 'StateRecordFormatError';
  }
}

const COUNTER_MAX = 0xffffffff;

function requireCounter(counter: number): void {
  if (!Number.isInteger(counter) || counter < 1 || counter > COUNTER_MAX) {
    throw new StateRecordFormatError(
      `counter must be an integer in 1..${COUNTER_MAX}, got ${counter}`
    );
  }
}

/** The shape check, run on both seal and open, so a writer cannot produce what a reader refuses. */
export function checkStateBody(scope: StateScope, body: unknown): StateRecordBody {
  if (!body || typeof body !== 'object') throw new StateRecordFormatError('not an object');
  const b = body as Record<string, unknown>;
  if (b.origin !== 'authored' && b.origin !== 'mirrored') {
    throw new StateRecordFormatError(`unknown origin ${JSON.stringify(b.origin)}`);
  }
  const rev = b.basedOnPlainRev;
  if (typeof rev !== 'number' || !Number.isSafeInteger(rev) || rev < 0) {
    throw new StateRecordFormatError('basedOnPlainRev is not a non-negative integer');
  }
  const c = b.content as Record<string, unknown> | undefined;
  if (!c || typeof c !== 'object') throw new StateRecordFormatError('no content');
  if (c.kind !== scope.kind) {
    throw new StateRecordFormatError(
      `content is a ${String(c.kind)} record, the scope a ${scope.kind}`
    );
  }
  if (scope.kind === 'community') {
    if (typeof c.name !== 'string' || typeof c.slug !== 'string') {
      throw new StateRecordFormatError('a community record needs a name and a slug');
    }
  } else if (scope.kind === 'salon') {
    if (typeof c.name !== 'string') throw new StateRecordFormatError('a salon record needs a name');
  } else if (scope.kind === 'nickname') {
    // The same rule every other nickname path applies, on seal AND on open: a record is held to it
    // by every reader, as an MLS frame's nickname is (the server cannot refuse a malformed value it
    // cannot read). Only the NORMALIZED form is a valid body: a value the rule would change is a
    // value some writer did not run it on.
    const nick = c.nickname;
    if (nick !== null) {
      const normalized = typeof nick === 'string' ? normalizeNickname(nick) : null;
      if (!normalized || normalized.ok === false || normalized.value !== nick) {
        throw new StateRecordFormatError(
          'a nickname record needs null (a reset) or a normalized, non-empty nickname'
        );
      }
    }
  } else {
    const labels = c.labels as Record<string, unknown> | undefined;
    if (
      !labels ||
      typeof labels !== 'object' ||
      Array.isArray(labels) ||
      Object.values(labels).some((v) => typeof v !== 'string')
    ) {
      throw new StateRecordFormatError('a roles record needs a map of role id to label');
    }
  }
  return body as StateRecordBody;
}

/** Everything a seal needs: the fresh session's material and who writes. */
export interface SealStateInput {
  scope: StateScope;
  counter: number;
  body: StateRecordBody;
  seed: Uint8Array;
  sessionId: string;
  minterUserId: string;
  sessionSecret: Uint8Array;
  engine: GraineSignatureEngine;
}

/** Seals a record as message `counter` of its fresh one-message session. */
export async function sealStateRecord(input: SealStateInput): Promise<GraineSealedV2> {
  requireCounter(input.counter);
  checkStateBody(input.scope, input.body);
  console.debug(
    `[STATE] sealing a ${input.scope.kind} record at counter ${input.counter} (session ${input.sessionId.slice(0, 8)})`
  );
  return sealWithGraineV2(
    input.seed,
    {
      channelId: stateChannelIdOf(input.scope),
      sessionId: input.sessionId,
      minterUserId: input.minterUserId,
      index: input.counter,
    },
    new TextEncoder().encode(JSON.stringify(input.body)),
    input.sessionSecret,
    input.engine
  );
}

/** Everything an open needs: the record's place and the session's held, endorsed material. */
export interface OpenStateInput {
  scope: StateScope;
  counter: number;
  sessionId: string;
  /** The session's minter as the STORED session records it (endorsed), never the row's word. */
  minterUserId: string;
  seed: Uint8Array;
  signingPublicKey: Uint8Array;
  sealed: GraineSealedV2;
  engine: GraineSignatureEngine;
}

/**
 * Opens a record. The signature and the additional data bind the kind and id, the session, the
 * minter and the counter, so a blob moved to another record, kind, community, counter or author
 * fails here with a typed error (a `GraineSignatureError` or a failed decryption), never a wrong
 * content.
 *
 * @throws {StateRecordFormatError} when the plaintext is not the shape its scope promises.
 */
export async function openStateRecord(input: OpenStateInput): Promise<StateRecordBody> {
  requireCounter(input.counter);
  console.debug(
    `[STATE] opening a ${input.scope.kind} record at counter ${input.counter} (session ${input.sessionId.slice(0, 8)})`
  );
  const plain = await openWithGraineV2(
    input.seed,
    {
      channelId: stateChannelIdOf(input.scope),
      sessionId: input.sessionId,
      minterUserId: input.minterUserId,
      index: input.counter,
    },
    input.sealed,
    input.signingPublicKey,
    input.engine
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new StateRecordFormatError('plaintext is not JSON');
  }
  return checkStateBody(input.scope, parsed);
}

/**
 * Whether a record's row names the same author the stored session's ENDORSEMENT does: the row's
 * `minter_user_id` against the session's endorsed `senderId`. It takes no role as input (the
 * permission is enforced at the PUT, never at read time: a valid record must not be refused the day
 * its author is demoted or leaves), only who minted the session.
 */
export function stateRecordAuthorMatches(
  rowMinterUserId: string,
  endorsedSenderId: string
): boolean {
  return (
    rowMinterUserId.length > 0 && rowMinterUserId.toLowerCase() === endorsedSenderId.toLowerCase()
  );
}
