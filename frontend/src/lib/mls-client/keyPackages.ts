import { ApiRefusalError } from '$lib/utils/apiRefusalError';

/** The generated client, so the slice below is derived from the real contract and never restated. */
type WasmClient = import('$lib/wasm/mls_wasm.js').WasmMlsClient;

/** The generated dated package, for the same reason - it is what the three minters now return. */
type WasmDated = import('$lib/wasm/mls_wasm.js').WasmDatedKeyPackage;

/**
 * The slice of the WASM client {@link mintKeyPackages} needs, PICKED from the generated client
 * rather than copied out of it.
 *
 * IT USED TO BE WRITTEN BY HAND, AND IT LIED. `existing_last_resort_key_package` was declared
 * `(nowSecs: number)` while the binding takes a `bigint`: wasm-bindgen marshals Rust's `u64`
 * through `BigInt.asUintN`, and `ToBigInt` throws a TypeError on ANY Number, integral or not. So
 * from the day #458 shipped, every web key-package publication threw `can't convert <secs> to
 * BigInt` - the worker and its main-thread fallback alike, because both mint HERE - and no web
 * client published a single key package for as long as that was live. Observed on prod 2026-09-11:
 * two devices of one account locked out of two conversations, `[KP] Publication failed` then
 * `welcome_request deferred (KP not published)` on a loop.
 *
 * NOTHING COULD SEE IT, and that is the part worth fixing. `mintKeyPackages` is type-checked
 * against this declaration and nothing else: both call sites hold the client as `any`
 * (`loadAndInitWasm` returns `Promise<any>`), so a hand-written copy was the only description of
 * the contract anywhere in the type system - and a copy of a generated contract is a claim that
 * compiles whether or not it is true. `Pick` makes the next divergence a compile error instead of a
 * runtime TypeError: `mls_wasm.d.ts` is regenerated from `mls-wasm` on every build, so the day a
 * signature moves, this stops compiling.
 */
export type KeyPackageMinter = Pick<
  WasmClient,
  'generate_last_resort_key_package' | 'generate_key_packages' | 'existing_last_resort_key_package'
>;

/**
 * A key package and the instant it stops being usable.
 *
 * **THE EXPIRY TRAVELS WITH THE BYTES BECAUSE NOTHING DOWNSTREAM CAN RECOVER IT.** `not_after`
 * lives inside the serialized package, and the only thing in this estate that parses an MLS
 * KeyPackage is the WASM crate: the delivery service stores an opaque base64 string, so it has
 * never been able to answer "is this package still usable" and has served elapsed ones. Measured on
 * production 2026-09-16, a peer's last-resort package was handed out 48 hours past its `not_after`,
 * the joiner refused it with `LifetimeError(Expired)`, and the invitation retried every launch for
 * ever because nothing on either side could see why.
 *
 * **AND A ROW'S AGE IS NOT EVIDENCE FOR IT.** The server's obvious shortcut - stamp
 * `createdAt + 84 days`, openmls's default lifetime - holds only for the one-time pool, whose rows
 * are inserted once and deleted as they are served. The static row is UPDATED in place and its
 * `createdAt` reset on every re-registration, while {@link mintKeyPackages} REPUBLISHES the
 * last-resort package it already holds rather than minting a new one. That row can therefore carry
 * today's date and a package that elapses in four days.
 */
export interface DatedKeyPackage {
  bytes: Uint8Array;
  /** Seconds since the UNIX epoch, read off the package's own MLS `Lifetime` at mint time. */
  notAfterSecs: number;
}

/**
 * Copies a minted package out of WASM memory and releases the binding immediately.
 *
 * `WasmDatedKeyPackage` is a wasm-bindgen class, so it owns a slot in the linear memory until it is
 * freed. A round mints up to fifty-one of them and reads each exactly once, so holding them is pure
 * debt - and the getters copy, so the plain object below outlives the free.
 */
const takeDated = (dated: WasmDated): DatedKeyPackage => {
  const out = { bytes: dated.public, notAfterSecs: dated.notAfterSecs };
  dated.free();
  return out;
};

/** A device's published key material: one reusable fallback plus the one-time pool. */
export interface MintedKeyPackages {
  fallback: DatedKeyPackage;
  poolPackages: DatedKeyPackage[];
}

/**
 * The last-resort package this device ALREADY HOLDS, if one still has half its lifetime left.
 *
 * Exported because two callers need the same answer for two different reasons, and reading it
 * twice is how they would drift. {@link mintKeyPackages} asks in order to republish rather than
 * remint. A host that pays for state I/O asks BEFORE committing to it: a round where the pool is
 * full AND this returns a package mints nothing at all, and a round that mints nothing writes no
 * new private bundle, so it owes the disk nothing. Measured on production 2026-09-16, that round
 * is the ordinary one - `needed=0` on a boot that still spent a snapshot, a worker that decrypted
 * the whole 7 539 305-byte state, a reload that decrypted it again, and three encrypted
 * checkpoints (153 ms + 65 ms + 63 ms) to publish bytes the server already had.
 *
 * The clock is read HERE and passed in, never inside the WASM crate: `SystemTime::now()` panics
 * on wasm32 and took every web login down in v0.16.4.
 *
 * A BigInt AND NOT A NUMBER, because the binding takes a Rust `u64`. Handing that a Number does
 * not convert, it THROWS - which is the whole of the defect described on {@link KeyPackageMinter}.
 */
export function heldLastResortKeyPackage(client: KeyPackageMinter): DatedKeyPackage | undefined {
  const held = client.existing_last_resort_key_package(BigInt(Math.floor(Date.now() / 1000)));
  return held ? takeDated(held) : undefined;
}

/**
 * Mints the two kinds of KeyPackage a device publishes, and it is the ONLY place that decides
 * which is which.
 *
 * The distinction is not cosmetic. The delivery service pops a one-time prekey when the pool has
 * one and otherwise returns the device's static row - the same bytes, to every caller, until the
 * next connection replaces it. MLS deletes an ordinary KeyPackage's private bundle as soon as a
 * Welcome built on it is processed, so a static row that is not marked last-resort can open
 * exactly one group and then locks the device out of every other group that was served it. Four
 * call sites used to mint the fallback (the worker, its two recovery branches and the main-thread
 * path); a fifth would have been one more chance to mint the wrong kind.
 */
export function mintKeyPackages(client: KeyPackageMinter, needed: number): MintedKeyPackages {
  // REPUBLISHED IF HELD, MINTED ONLY IF NOT - and the old unconditional mint was the second half of
  // the key-package leak. The pool beside it has always been incremental (`needed = 50 - existing`,
  // so nothing is minted when the pool is full) while the fallback was reminted on EVERY
  // connection, each one writing a ~2 364-byte bundle nothing deletes for 84 days to replace a
  // package that was still perfectly good. Reuse is the entire meaning of the extension: it is why
  // the delivery service can serve one package to every peer that finds the pool empty. Measured on
  // a Mi 9T on 2026-09-09: 269 last-resort bundles, 9% of a 3051-bundle keystore.
  //
  // Rotation becomes a property of the package - the query returns nothing once no held package has
  // HALF its lifetime left, so every 42 days instead of every time the socket comes back, and before
  // the row the server serves could elapse while the device is away (2026-12-03). The read itself is
  // {@link heldLastResortKeyPackage}, shared with the callers that ask the same question earlier
  // in order to decide whether this round is worth paying for at all.
  const fallback =
    heldLastResortKeyPackage(client) ?? takeDated(client.generate_last_resort_key_package());
  const poolPackages = needed > 0 ? client.generate_key_packages(needed).map(takeDated) : [];
  return { fallback, poolPackages };
}

/**
 * What a paced mint needs from its host: a turn to give back between bounded steps, and whether the
 * work was abandoned meanwhile. Both are optional so a dedicated worker, which owns its thread,
 * runs the unpaced path unchanged.
 */
export interface MintPacing {
  /** Resolves on a LATER event-loop turn, so other ports and timers of the host run in between. */
  yieldTurn: () => Promise<void>;
  /** True once the host terminated the worker: the mint stops and nothing is posted. */
  cancelled: () => boolean;
}

/** How many one-time packages one step mints before the host gets a turn back. */
const KEY_PACKAGE_MINT_STEP = 5;

/**
 * {@link mintKeyPackages} in bounded steps, for a host whose thread is shared (the browser-wide MLS
 * worker, where a 50-package mint used to stall every tab waiting on its worker and a `terminate()`
 * could not stop it). A call into the WASM client is atomic and never split; the host's turn is
 * given back BETWEEN calls only. Returns `null` when the host cancelled mid-way: whatever was
 * minted is dropped, and the caller must not publish or persist it.
 */
export async function mintKeyPackagesInSteps(
  client: KeyPackageMinter,
  needed: number,
  pacing: MintPacing,
  step: number = KEY_PACKAGE_MINT_STEP
): Promise<MintedKeyPackages | null> {
  const fallback =
    heldLastResortKeyPackage(client) ?? takeDated(client.generate_last_resort_key_package());
  const poolPackages: DatedKeyPackage[] = [];
  while (poolPackages.length < needed) {
    await pacing.yieldTurn();
    if (pacing.cancelled()) return null;
    const batch = Math.min(step, needed - poolPackages.length);
    const minted = client.generate_key_packages(batch);
    // A client that answers FEWER than asked is tolerated (the loop asks again for the rest); one that
    // answers NONE would spin for ever on a shared thread, so it ends the mint, loudly.
    if (minted.length === 0) {
      throw new Error(`generate_key_packages(${batch}) returned no package: the mint cannot end`);
    }
    for (const dated of minted) poolPackages.push(takeDated(dated));
  }
  if (pacing.cancelled()) return null;
  return { fallback, poolPackages };
}

/**
 * The statuses a refused pool publication may carry and still prove NOTHING WAS STORED. On this
 * route every layer that can give one sits IN FRONT of the single transactional save: the handler's
 * own checks, the guards, the pipe and the body parser before it, and nginx's `auth_request`,
 * `client_max_body_size` and `limit_req` before `proxy_pass` (no interceptor or exception filter
 * answers after the save, `proxy_intercept_errors` is off, and a POST is not retried upstream). An
 * ALLOWLIST: a 5xx, a 408 or no answer at all may follow a save that landed.
 */
const STATUSES_BEFORE_ANY_WRITE = new Set([400, 401, 403, 413, 429]);

/**
 * Whether a failed one-time pool publication is PROVEN to have stored nothing, so its private halves
 * are dead and may be forgotten: it was refused with one of {@link STATUSES_BEFORE_ANY_WRITE}.
 * `origin: 'gateway'` only says the answer was JSON, so nginx's own error pages count, which is
 * sound for the reason above; a non-JSON page is left as unproven. Anything else keeps the pool,
 * because a peer may be handed a package that did land.
 *
 * @param e What the publication threw.
 */
export function poolRefusedUnstored(e: unknown): boolean {
  return (
    e instanceof ApiRefusalError &&
    e.origin === 'gateway' &&
    STATUSES_BEFORE_ANY_WRITE.has(e.status)
  );
}

/**
 * A stable identity for a key package's BYTES, used to recognise one this process published.
 *
 * NOT a hash: the bytes are already a unique public artefact (they carry a fresh init key), there
 * is no secret in them, and nothing here is a security decision - the question is only "are these
 * the same bytes I sent". A length-prefixed latin-1 string is exact, allocation-cheap, and cannot
 * collide the way a truncated digest could.
 *
 * The length prefix is what keeps it honest: without it, two different packages could in principle
 * agree on a shared prefix and differ only in length, and a Set keyed on the body alone would call
 * them the same. Cheap insurance on a comparison whose whole job is to be exact.
 */
export function fingerprintKeyPackage(bytes: Uint8Array): string {
  let body = '';
  for (let i = 0; i < bytes.length; i++) body += String.fromCharCode(bytes[i]);
  return `${bytes.length}:${body}`;
}

/**
 * A key package round that could NOT make its new private halves durable, so it published nothing.
 *
 * TYPED AT THE THROW (both platforms' rounds), because the connection that started the round must
 * not call it a deferral: "deferred to next connection" is true of a 502 and false of a state that
 * cannot be written, which refuses every connection identically. `cause` is the write's own error.
 * What the round minted was taken back from the live client (`takenBack` bundles on the web, the
 * native mint undoes its own), so no later round can publish a package whose private half is not on
 * disk; the next round mints again from the server's pool count.
 */
export class KeyPackageRoundNotWrittenError extends Error {
  override readonly name = 'KeyPackageRoundNotWrittenError';
  constructor(
    override readonly cause: unknown,
    readonly takenBack?: number
  ) {
    super(
      `the state holding the new key packages could not be written (${String(cause).slice(0, 160)})${takenBack === undefined ? '' : ` - ${takenBack} minted bundle(s) taken back`}`
    );
  }
}
