import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Source guards on the two decisions `sessionAuth` makes that no unit test can execute: which
 * logins may unlock without a server, and what a session stops before it erases itself.
 *
 * The behaviour itself is not executable in a unit test - `loginImpl` is a several-hundred-line
 * flow over a dozen module-level dependencies (MLS init, storage, push, outbox, WebSocket), and a
 * harness faking all of them would assert its own mocks. What matters here is smaller and exactly
 * the kind of thing a source guard pins well: WHICH paths are allowed to unlock without a server,
 * and that a server answer is never mistaken for a missing network. Both are security decisions
 * that a later edit could reverse while every other test stays green.
 *
 * The same argument covers the revocation teardown at the bottom of this file: `wipeRevokedDevice`
 * runs over the same dozen module-level dependencies, and what broke was an ORDER, which is what a
 * source guard pins best.
 *
 * See `sessionDeviceKey.test.ts` for the same technique on the Tauri command contract.
 */
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const sessionAuth = read('./sessionAuth.ts');

/** The body of an exported function, from its signature to the start of the next one. */
const bodyOf = (signature: string) => {
  const start = sessionAuth.indexOf(signature);
  expect(start).toBeGreaterThan(-1);
  const rest = sessionAuth.slice(start + 1);
  const end = rest.indexOf('\nexport ');
  return rest.slice(0, end === -1 ? undefined : end);
};

const loginImplBody = bodyOf('export async function loginImpl');
const tearDownBody = bodyOf('export function tearDownLiveSession');
const wipeRevokedDeviceBody = bodyOf('export async function wipeRevokedDevice');

describe('which logins may unlock offline', () => {
  it('allows exactly the two paths that already skip the server PIN check when online', () => {
    // This single line is the whole security argument. `isBiometric` is authenticated by the
    // platform keystore and `isVaultLogin` by the encrypted device-key vault, so neither asks the
    // server anything about the PIN even with a network - unlocking them offline therefore
    // verifies everything it verifies online.
    expect(loginImplBody).toMatch(/const offlineCapable = isBiometric \|\| isVaultLogin;/);
  });

  it('never lets the PIN path unlock offline', () => {
    // The PIN's at-rest key derives from a server-issued salt. Caching that salt to make the PIN
    // work offline is what would turn a 4-character secret into an offline-bruteforceable one, so
    // the salt must stay a live fetch and the PIN path must keep refusing without a network.
    const branchStart = loginImplBody.indexOf('if (offlineCapable) {');
    const branchEnd = loginImplBody.indexOf('// The PIN path genuinely cannot continue');
    // Without these two, the slice below would be empty and every `not.toContain` would pass
    // vacuously - the failure mode that makes a source guard worthless.
    expect(branchStart).toBeGreaterThan(-1);
    expect(branchEnd).toBeGreaterThan(branchStart);

    const offlineBranch = loginImplBody.slice(branchStart, branchEnd);
    expect(offlineBranch).not.toContain('pin-salt');
    expect(offlineBranch).not.toContain('deriveDeviceKeyB64');
    expect(offlineBranch).not.toContain('computePinVerifier');

    // And the salt is never persisted anywhere, on any path.
    expect(sessionAuth).not.toMatch(/localStorage\.setItem\([^)]*salt/i);
    expect(sessionAuth).not.toMatch(/sessionStorage\.setItem\([^)]*salt/i);
  });

  it('still refuses the PIN path with a retryable error rather than a session loss', () => {
    expect(loginImplBody).toContain('m.auth_server_unreachable()');
  });
});

describe('an account deleted from this device opens nothing (scenario B of #2023)', () => {
  it('is refused before the first store is opened and before any token is asked', () => {
    // The offline unlock of a deleted account racing its resumed wipe re-created `CanariDB_X` and
    // per-account keys after the wipe had removed them. The refusal must come before every line
    // that opens a store of the account - the landing preview's `getStorage`, the MLS state lookup -
    // and before `getToken`, whose failure is what turns a login into an offline unlock.
    const refusal = loginImplBody.indexOf('isDeletedAccountHere(id))');
    expect(refusal).toBeGreaterThan(-1);
    for (const opener of [
      'storageOpen = getStorage(',
      'loadMlsState(ctx.getUserId())',
      "accessToken = await untilSignedOut(getToken(), 'access-token');",
      'offlineSession = true;',
    ]) {
      const at = loginImplBody.indexOf(opener);
      expect(at).toBeGreaterThan(-1);
      expect(refusal).toBeLessThan(at);
    }
  });

  it('refuses with its own code and a localized message, inside the try its catch reports from', () => {
    const tryAt = loginImplBody.indexOf('  try {\n');
    const refusal = loginImplBody.indexOf('isDeletedAccountHere(id))');
    expect(tryAt).toBeGreaterThan(-1);
    expect(tryAt).toBeLessThan(refusal);
    expect(loginImplBody).toContain(
      "new LoginFailure('revoked_device_wipe_owed', m.auth_device_revoked_here())"
    );
    expect(loginImplBody).toContain(
      "new LoginFailure('account_deleted', m.auth_account_deleted_here())"
    );
    // Round 9 of the review of #2919: the reason is read for the id the guard matched.
    expect(loginImplBody).toContain('wipeReasonOf(wipedHere)');
  });
});

describe('a server answer is never read as a missing network', () => {
  it('returns on SessionExpiredError before the offline branch can run', () => {
    const catchStart = loginImplBody.indexOf(
      "accessToken = await untilSignedOut(getToken(), 'access-token');"
    );
    const catchEnd = loginImplBody.indexOf('// Collect the MLS state');
    expect(catchStart).toBeGreaterThan(-1);
    expect(catchEnd).toBeGreaterThan(catchStart);

    const catchBlock = loginImplBody.slice(catchStart, catchEnd);
    const expiredAt = catchBlock.indexOf('err instanceof SessionExpiredError');
    const offlineAt = catchBlock.indexOf('if (offlineCapable)');

    expect(expiredAt).toBeGreaterThan(-1);
    expect(offlineAt).toBeGreaterThan(-1);
    // A 401/403 means the server was reached and refused us - the one case that must never be
    // papered over as "no network". Order is the guarantee: the expired branch returns first.
    expect(expiredAt).toBeLessThan(offlineAt);
    expect(catchBlock.slice(expiredAt, offlineAt)).toContain('return;');
  });

  it('stops on a sign-out in progress without reading it as an expiry', () => {
    // `SignOutInProgressError` is not a verdict: answering it with `onSessionExpired` was a second
    // sign-out, and neither is any failure met after a sign-out began (its own revocation). Its
    // branch comes first and hands the stop, as a type, to the outer catch - without calling back.
    const catchStart = loginImplBody.indexOf(
      "accessToken = await untilSignedOut(getToken(), 'access-token');"
    );
    const catchBlock = loginImplBody.slice(
      catchStart,
      loginImplBody.indexOf('// Collect the MLS state')
    );
    const stopAt = catchBlock.indexOf(
      'if (err instanceof SignOutInProgressError || signedOutSinceStart()) {'
    );
    const expiredAt = catchBlock.indexOf('err instanceof SessionExpiredError');
    expect(stopAt).toBeGreaterThan(-1);
    expect(stopAt).toBeLessThan(expiredAt);
    const branch = catchBlock.slice(stopAt, expiredAt);
    expect(branch).toContain("throw new LoginStoppedBySignOutError('access-token');");
    expect(branch).not.toContain('onSessionExpired');
    expect(branch).not.toContain('onLoginFailed');
  });
});

describe('the offline session never re-enters the destructive catch', () => {
  it('guards the post-init getToken instead of calling it unconditionally', () => {
    // This call sits inside the try whose catch runs resetMls() + clearDeviceKey(). Letting it
    // throw offline would destroy the session that just unlocked.
    expect(loginImplBody).toMatch(
      /const sessionToken = offlineSession \? '' : await untilSignedOut\(getToken\(\), 'auth-token-final'\);/
    );
    expect(loginImplBody).toContain('ctx.setIsOfflineSession(offlineSession);');
  });

  it('skips the connection, push registration and watchdogs while offline', () => {
    // The connection watchdog is the harmful one: left running it would burn the reconnect budget
    // against an absent network and leave the circuit OPEN, so regaining signal would land the
    // user on a "Retry" button instead of a working app.
    expect(loginImplBody).toContain(
      '[INIT] Offline session - gateway connection deferred until the network returns.'
    );
    expect(loginImplBody).toContain('[PUSH] Registration deferred - offline session.');

    const tailStart = loginImplBody.indexOf('if (!getIsTabLeader()) return;');
    expect(tailStart).toBeGreaterThan(-1);
    const tail = loginImplBody.slice(tailStart);
    const guardAt = tail.indexOf('if (offlineSession) return;');
    expect(guardAt).toBeGreaterThan(-1);
    expect(tail).toContain('startConnectionWatchdogImpl(ctx, cb)');
    expect(tail).toContain('startSyncWatchdogImpl(ctx, cb)');
    expect(tail).toContain('runGroupDiscoveryImpl(ctx, cb');
    expect(guardAt).toBeLessThan(tail.indexOf('startConnectionWatchdogImpl(ctx, cb)'));
    expect(guardAt).toBeLessThan(tail.indexOf('startSyncWatchdogImpl(ctx, cb)'));
    expect(guardAt).toBeLessThan(tail.indexOf('runGroupDiscoveryImpl(ctx, cb'));
  });

  it('holds the outbox until a token exists', () => {
    // The outbox flushes on its own `online` listener, which fires before the promotion has a
    // token; without this predicate every queued entry burns an attempt on that first tick.
    expect(sessionAuth).toContain('canFlush: () => !ctx.isOfflineSession() && !isIdentitySplit(),');
  });

  it('detaches the reconnect listener on logout', () => {
    // Now via the shared teardown, which is the point: the listener is detached for BOTH exits.
    const logout = sessionAuth.slice(sessionAuth.indexOf('export function endSessionImpl'));
    expect(logout).toContain("tearDownLiveSession(ctx, cb, 'logout');");
    expect(tearDownBody).toContain('unregisterOfflinePromotion();');
  });
});

/**
 * A failed unlock forgets WHO is signed in only when the failure is about that.
 *
 * The login catch used to run `clearUserLocally()` on every failure, so a cancelled fingerprint
 * (`keystore_empty`) left the PIN modal's "use biometrics" reading a null id and stopping before
 * any keystore read - measured on the Mi 9T, 2026-09-28 (check U step 5).
 */
describe('a failed unlock keeps the identity unless the session is dead', () => {
  const failureCatch = (() => {
    const at = loginImplBody.indexOf(
      'const shown = localizedMessage(_e, m.auth_pin_login_failed());'
    );
    expect(at).toBeGreaterThan(-1);
    const end = loginImplBody.indexOf('} finally {', at);
    expect(end).toBeGreaterThan(at);
    return loginImplBody.slice(at, end);
  })();

  it('stops on a sign-out in progress BEFORE forgetting the vault slot or calling back', () => {
    // The whole catch, from its first line: the branch must precede `clearDeviceKey`, which would
    // forget the "Rester connecte" slot a sign-out keeps, and every callback (a second sign-out, or
    // a PIN error over the sign-out).
    const at = loginImplBody.indexOf('} catch (_e: unknown) {');
    const catchBody = loginImplBody.slice(at, loginImplBody.indexOf('} finally {', at));
    const branch = catchBody.indexOf('_e instanceof SignOutInProgressError ||');
    const branchEnd = catchBody.indexOf('return;', branch);
    expect(branch).toBeGreaterThan(-1);
    expect(branchEnd).toBeGreaterThan(branch);
    expect(branch).toBeLessThan(catchBody.indexOf('clearDeviceKey('));
    const body = catchBody.slice(branch, branchEnd);
    expect(body).not.toContain('onSessionExpired');
    expect(body).not.toContain('onLoginFailed');
    expect(body).not.toContain('setLoginError');
  });

  it('forgets the identity inside the session-expired branch and nowhere else in the catch', () => {
    const expired = failureCatch.indexOf('if (_e instanceof SessionExpiredError) {');
    const branchEnd = failureCatch.indexOf('} else if (cb.onLoginFailed)', expired);
    expect(expired).toBeGreaterThan(-1);
    expect(branchEnd).toBeGreaterThan(expired);
    // Keeping the school mail's owed sends: the server ended the session, nobody chose it (D16).
    const clearCall = 'clearUserLocally({ keepOwedMail: true });';
    const first = failureCatch.indexOf(clearCall);
    expect(first).toBeGreaterThan(expired);
    expect(first).toBeLessThan(branchEnd);
    expect(failureCatch.indexOf(clearCall, first + 1)).toBe(-1);
  });
});

/**
 * A wipe is not a wipe while something is still running that can put the state back.
 *
 * Measured on prod 2026-08-28: 1.25 s after a revoked device wiped itself, the SYNC_WATCHDOG ticked,
 * found ten conversations still in memory and an empty WASM, and drove `requestReAdd` for all ten -
 * re-marking every group not-ready and rebuilding the MLS database through `ensureMls()`, which
 * creates a client whenever it finds none. `logoutImpl` had always stopped all of that; the
 * revocation path had never run any of it. These pin the two halves that cannot drift again.
 */
describe('what a revoked device stops before it deletes anything', () => {
  it('stops the watchdog that re-created the state, and empties what it iterates', () => {
    // The timer AND its candidate set: the watchdog unions the live conversation map with the
    // not-ready registry, so clearing the timer alone would still leave a reactive path a source.
    expect(tearDownBody).toContain('clearInterval(ctx.timers.syncWatchdog);');
    expect(tearDownBody).toContain('cb.conversations.clear();');
  });

  it('never flushes MLS state on the way out of a revocation', () => {
    // The flush writes back exactly what the wipe exists to delete, so it is gated on the reason
    // rather than shared - and the persister is still uninstalled either way.
    // The final checkpoint is owed by a sign-out only; that `false` writes nothing and that only
    // the persister THIS session registered is removed are pinned by behaviour, in
    // `sessionStatePersisterEnd.test.ts`.
    expect(tearDownBody).toContain("endSessionStatePersister(reason === 'logout', cb.log)");
    expect(tearDownBody).not.toContain('flushActiveMlsStateEncrypted(');
  });
});

/**
 * The wipe's own first act is what let a login start and undo it.
 *
 * Measured on prod 2026-08-29: a `device_revoked` frame arrived, `wipeRevokedDevice` began, and 3 ms
 * later a login started - because `tearDownLiveSession` had set `isLoggedIn` false, and that is one
 * of the flags `loginImpl` reads to decide nobody owns the flow. The login's own revocation check
 * could not be answered (the wipe had already killed the session) so it read "not revoked", and it
 * reopened `CanariDB_<userId>` 24 ms before the delete. `deleteDatabase` does not fail on an open
 * connection, it BLOCKS: the store SURVIVED on a device its owner had declared lost.
 *
 * A latch over the WHOLE wipe, not a device id: between clearing `mls_device_id_<userId>` and
 * deleting the stores there is a window in which no identity exists to recognise. The ORDER is the
 * fix and the order is what these pin.
 */
describe('a login can never race the wipe that erases it', () => {
  it('raises the latch BEFORE the teardown that clears isLoggedIn', () => {
    const wipe = wipeRevokedDeviceBody;
    const latch = wipe.indexOf('ctx.setWipingRevokedDevice(true);');
    expect(latch).toBeGreaterThan(-1);
    // Strictly before the teardown - raising it afterwards leaves exactly the gap that was measured.
    expect(wipe.indexOf("tearDownLiveSession(ctx, cb, 'revoked');")).toBeGreaterThan(latch);
  });

  it('releases the latch in a finally, so a failed wipe cannot lock a real user out', () => {
    expect(wipeRevokedDeviceBody).toMatch(
      /finally\s*\{\s*ctx\.setWipingRevokedDevice\(false\);\s*\}/
    );
  });

  it('makes loginImpl refuse while the latch is up, and say which flag won', () => {
    // The guard is only worth having if it is read where a login decides to proceed, and only
    // debuggable if the log names it - the other three are named for exactly that reason.
    expect(loginImplBody).toContain('ctx.isWipingRevokedDevice()');
    expect(loginImplBody).toContain('wipingRevokedDevice=${ctx.isWipingRevokedDevice()}');
  });
});

/**
 * What a revoked LIVE device is handed to when the wipe is done.
 *
 * The two login-path call sites throw a `LoginFailure`, which is right: a person is standing at
 * the gate and the modal is where the answer belongs. The push handler is the third site and it
 * used the same seam, which was wrong for a reason the callbacks make concrete - the background
 * service binds `onLoginFailed` to the saved-PIN handler, so a revocation REOPENED THE PIN PROMPT
 * on a device the line above had just returned to a fresh install. There was no PIN to enter, no
 * device id and no session; measured on prod 2026-08-29 the client simply sat on /chat with no
 * sidebar until the prompt drew a 401 of its own.
 *
 * `onSessionExpired` is the seam for an authentication loss, and the one the background service
 * wires unconditionally. These pin the choice, not the wording.
 */
describe('a revoked live device is logged out, not asked for its PIN', () => {
  /** The frame's answer, from the line that announces the revocation to the end of the function. */
  const liveRevocationTail = (() => {
    const frameBody = bodyOf('export async function answerDeviceRevokedFrame');
    const at = frameBody.indexOf('[SECURITY] This device was revoked by its owner');
    expect(at).toBeGreaterThan(-1);
    return frameBody.slice(at);
  })();

  it('is the handler the live session registers for the frame', () => {
    expect(loginImplBody).toContain('answerDeviceRevokedFrame(ctx, cb, mlsService)');
  });

  it('wipes first, then hands over to the session-expired seam', () => {
    const wipe = liveRevocationTail.indexOf('await wipeRevokedDevice(ctx, cb);');
    expect(wipe).toBeGreaterThan(-1);
    // The order is the point: handing over before the wipe would navigate away from the device
    // being erased, and nothing would finish erasing it.
    expect(
      liveRevocationTail.indexOf('cb.onSessionExpired?.({ alreadySignedOut: true });')
    ).toBeGreaterThan(wipe);
  });

  it('never reopens the PIN prompt for a device that no longer has one', () => {
    // THE CALL, NOT THE NAME - the comment above the fix names the seam it replaced, on purpose,
    // and a guard that cannot tell an explanation from a call site fails on its own documentation.
    expect(liveRevocationTail).not.toContain('cb.onLoginFailed?.(');
  });
});

/**
 * The revocation round trip runs BESIDE the local decrypt, and the answer still gates everything.
 *
 * Measured on production 2026-09-16: on the keystore and vault paths, 162 ms of a 1.3 s cold start
 * was spent waiting for `/api/mls/devices/.../revoked` with nothing else running - a network answer
 * in front of a decrypt that reads only local bytes, and no data dependency between the two. The
 * promise is now held across the decrypt instead.
 *
 * That is a security-relevant reordering and it is exactly the kind a later edit could undo while
 * every behavioural test stays green, so both halves are pinned here: the question is still ASKED
 * on those paths, and the ANSWER is still read before anything acts on the session. `Promise.all`
 * would satisfy neither - it would make the gate a coincidence of timing rather than an order.
 */
describe('the revocation answer is held across the decrypt, never dropped', () => {
  /** From the vault/keystore branch to the gate, which is where the whole change lives. */
  const heldRevocation = (() => {
    const at = loginImplBody.indexOf('revocationAnswer = mlsService.isDeviceRevoked(');
    expect(at).toBeGreaterThan(-1);
    const end = loginImplBody.indexOf("throw new LoginFailure('device_revoked'", at);
    expect(end).toBeGreaterThan(at);
    return loginImplBody.slice(at, end);
  })();

  it('still asks the server on the two paths that skip the PIN check', () => {
    // The question is the whole of the protection for a device revoked while it was offline: those
    // paths verify nothing else server-side, so dropping this call would silently restore the
    // defect it was written for.
    expect(heldRevocation).toContain('revocationAnswer = mlsService.isDeviceRevoked(');
  });

  it('overlaps it with the decrypt rather than awaiting it in place', () => {
    // The init/storage pair is what the round trip now runs beside; finding it INSIDE the slice
    // between the question and the gate is what "held across the decrypt" means.
    expect(heldRevocation).toContain('await Promise.allSettled([');
    expect(heldRevocation).toContain('mlsService.init(ctx.getUserId(), deviceKeyB64');
  });

  /**
   * WHERE THE ANSWER IS ACTUALLY READ, resolved ONCE for the three tests below.
   *
   * It used to be re-derived in each of them, from the literal
   * `if (revocationAnswer !== null && (await revocationAnswer))`, and that cost a test. When the
   * boot bench put a span around the gate, the condition moved into a `const` and the literal
   * vanished - so `indexOf` returned -1 in all three. Two of them said so. The third compared
   * `wipe > gate` with `gate === -1`, which is true of any position at all, and **passed while
   * asserting nothing**: `indexOf(needle, -1)` searches from the start.
   *
   * So the anchor is resolved here, where a single `toBeGreaterThan(-1)` guards every use of it. A
   * shared anchor cannot rot in one test and hold in another, and no test below can be satisfied by
   * a `-1` it never looked at.
   */
  const gate = (() => {
    const at = loginImplBody.indexOf(
      "revocationAnswer !== null && (await untilSignedOut(revocationAnswer, 'revocation-gate'));"
    );
    expect(at).toBeGreaterThan(-1);
    return at;
  })();

  it('gates on the answer before anything reads the init verdict', () => {
    const verdict = loginImplBody.indexOf("if (mlsInitSettled.status === 'rejected')");
    expect(verdict).toBeGreaterThan(-1);
    // A device that is both revoked and carrying an unopenable state must be wiped, not parked in
    // a PIN-recovery modal it can never complete.
    expect(gate).toBeLessThan(verdict);
  });

  it('gates before the session, the binding and the push registration', () => {
    // Everything a revoked device must not do on the server's behalf lives after the gate. These
    // are the three that talk to it.
    for (const after of [
      'ctx.setIsLoggedIn(true);',
      'bindCurrentSessionDevice(ctx.getMyDeviceId())',
      'startPushService(',
    ]) {
      expect(loginImplBody.indexOf(after)).toBeGreaterThan(gate);
    }
  });

  it('wipes on a true answer, exactly as the awaited version did', () => {
    const wipe = loginImplBody.indexOf('await wipeRevokedDevice(ctx, cb);', gate);
    expect(wipe).toBeGreaterThan(gate);
    expect(loginImplBody.indexOf("throw new LoginFailure('device_revoked'", wipe)).toBeGreaterThan(
      wipe
    );
  });
});

/**
 * The gateway handshake runs BESIDE the MLS state load, and nothing is processed before MLS is.
 *
 * Measured on production 2026-09-16: `MLS ready` printed at +1093 ms and `[WS] Connected to Chat
 * Gateway` at +1308, of which only 33 ms was serial work - the other 182 was a handshake waiting
 * behind a `load_or_create` it never reads. The two have no data dependency in either direction, so
 * the socket now starts as soon as `resolveDeviceId` has answered.
 *
 * WHAT MAKES THAT SAFE IS AN ORDER, AND AN ORDER IS EXACTLY WHAT A LATER EDIT CAN UNDO WITH EVERY
 * BEHAVIOURAL TEST STILL GREEN. A socket open before the MLS client exists can be handed a frame
 * with nowhere to go, and the gateway's accounting cannot tell "handed to a client" from "handled by
 * one" - so the loss would be silent on both ends. The queue is proven in
 * `BaseMlsService.inboundGate.test.ts`; what is pinned here is that the login still opens it, and
 * still opens it in the one place where both of its preconditions hold.
 */
describe('the gateway handshake is held across the MLS state load', () => {
  it('starts the handshake before the state load rather than after it', () => {
    const start = loginImplBody.indexOf('const startedHandshake = offlineSession');
    const load = loginImplBody.indexOf('const [mlsInitSettled, storageSettled] = await Promise');
    expect(start).toBeGreaterThan(-1);
    expect(load).toBeGreaterThan(start);
  });

  it('starts it only once a device id exists, which is all the socket needs', () => {
    // `connect` sends a device id and a token and reads no MLS state. `resolveDeviceId` is what
    // answers on both login branches, and starting in front of it would be a socket with no name.
    const start = loginImplBody.indexOf('const startedHandshake = offlineSession');
    expect(start).toBeGreaterThan(-1);
    // Searched BACKWARDS from the start, because `loginImpl` resolves the device id again further
    // down for reasons of its own - what this asserts is that one of them precedes the socket.
    const resolve = loginImplBody.lastIndexOf(
      'await mlsService.resolveDeviceId(ctx.getUserId())',
      start
    );
    expect(resolve).toBeGreaterThan(-1);
  });

  it('opens no socket at all on an offline session', () => {
    // There is no token to carry and no server to reach; the attempt would cost a timeout and log
    // `[WS] Gateway connection failed` for a device that never had a gateway.
    expect(loginImplBody).toContain('const startedHandshake = offlineSession\n      ? null');
  });

  it('adopts the started handshake instead of opening a second socket', () => {
    expect(loginImplBody).toMatch(
      /await openGatewayConnection\(\s*makeConnectionDeps\(ctx, cb\),\s*startedHandshake,/
    );
  });

  it('opens the inbound gate after the pipeline that drains it is registered', () => {
    // A held payload frame reaches `messageCallback` or it reaches a `DROPPED` warning, and
    // `setupMessageHandler` is what registers it. Declaring ready in front of that would replay
    // every held frame into nothing.
    const pipeline = loginImplBody.indexOf('setupMessageHandler({');
    const ready = loginImplBody.indexOf('await mlsService.markInboundReady();');
    expect(pipeline).toBeGreaterThan(-1);
    expect(ready).toBeGreaterThan(pipeline);
  });

  it('opens it before the connection is adopted, and awaits the drain', () => {
    // AWAITED, because a Welcome and the Commit behind it admit exactly one order - and before the
    // adoption, because everything `openGatewayConnection` does after the socket opens (the pending
    // pull most of all) assumes a client that can read what it fetches.
    const ready = loginImplBody.indexOf('await mlsService.markInboundReady();');
    const adopt = loginImplBody.indexOf('await openGatewayConnection(');
    expect(ready).toBeGreaterThan(-1);
    expect(adopt).toBeGreaterThan(ready);
  });
});

/**
 * AND NOTHING INBOUND IS HANDLED BEFORE THE RESTORE HAS SEEDED THE CONVERSATION ROWS.
 *
 * Measured on the Mi 9T (`1.6.5-alpha.1`, 2026-11-05): the pull ran ahead of the restore, so six
 * frames of DMs this device held were refused `absent-conversation` and fetched again at every cold
 * start. The hold itself is proven in `BaseMlsService.bootDrainAfterSeeding.test.ts`; what is pinned
 * here is the login's half of the order - each line below, moved, reintroduces either the race or a
 * login that waits on its own restore.
 */
describe('the boot drain waits for the rows the restore seeds', () => {
  it('arms the hold before the socket can deliver a frame', () => {
    const hold = loginImplBody.indexOf('mlsService.holdInboundUntilRowsSeeded();');
    const start = loginImplBody.indexOf('const startedHandshake = offlineSession');
    expect(hold).toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(hold);
  });

  it('hands the boot catch-up back started instead of awaiting it ahead of the restore', () => {
    // Awaited inside the connection, the pull would wait for the seeding and the seeding for the
    // restore that runs after the connection returns - a login that never ends.
    expect(loginImplBody).toContain('(caughtUp) => (bootCatchUp = caughtUp)');
  });

  it('ends the hold once the restore returned or threw, and only then awaits the catch-up', () => {
    const restore = loginImplBody.indexOf('await cb.loadAndRestoreConversations();');
    const end = loginImplBody.indexOf('mlsService.endRowSeedingHold();');
    const catchUp = loginImplBody.indexOf('if (bootCatchUp) await bootCatchUp;');
    expect(restore).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(restore);
    expect(loginImplBody.slice(restore, end)).toContain('} finally {');
    expect(catchUp).toBeGreaterThan(end);
  });
});
