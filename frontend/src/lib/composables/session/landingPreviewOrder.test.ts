import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * F1 - THE ORDER THAT MAKES THE LOCAL PREVIEW SAFE, PINNED IN THE SOURCE.
 *
 * Every property below is an ORDER between statements of `loginImpl` or of the landing effect, and
 * none of them is visible to a behavioural test: the preview and the token race on a real device
 * and never in a mock. Same technique and reasoning as `startupOrder.test.ts`.
 */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const auth = read('src/lib/composables/session/sessionAuth.ts');
const landing = read('src/lib/components/layout/ChatBackgroundService.svelte');
const page = read('src/lib/components/MainChatPage.svelte');

const loginBody = auth.slice(auth.indexOf('export async function loginImpl('));

function at(haystack: string, needle: string): number {
  const i = haystack.indexOf(needle);
  expect(i, `missing: ${needle}`).toBeGreaterThan(-1);
  return i;
}

describe('loginImpl and the landing preview', () => {
  it('starts the vault preview BEFORE the token is awaited (the decision of 2026-10-12)', () => {
    const vault = at(loginBody, 'if (isVaultLogin && !vaultOwnerUnproven) {');
    const start = at(loginBody, 'startLandingPreview(storageOpen, deviceKeyB64);');
    const token = at(loginBody, "accessToken = await untilSignedOut(getToken(), 'access-token');");
    expect(vault).toBeLessThan(start);
    expect(start).toBeLessThan(token);
  });

  it('reads an unattended hardware-held key and starts its preview BEFORE the token (gap 1, 2026-11-11)', () => {
    // Only an unlock that prompts nobody: a prompted keystore read stays behind its prompt.
    const gate = at(
      loginBody,
      "if (isBiometric && opts?.unattendedKeyRead === true && atRestScheme === 'hardware') {"
    );
    const read = at(loginBody, 'const read = readHardwareHeldKey(tauriHardwareKeyPort');
    const install = at(loginBody, 'ctx.setDeviceKey(early);');
    const start = at(loginBody, 'startLandingPreview(storageOpen, early);');
    const token = at(loginBody, "accessToken = await untilSignedOut(getToken(), 'access-token');");
    expect(gate).toBeLessThan(read);
    expect(read).toBeLessThan(install);
    expect(install).toBeLessThan(start);
    expect(start).toBeLessThan(token);
    // Not awaited in line (a fast link pays nothing), but settled before the store and the init.
    const block = loginBody.slice(gate, token);
    expect(block).not.toContain('await readHardwareHeldKey');
    expect(at(loginBody, 'if (earlyHardwareKey) await earlyHardwareKey;')).toBeLessThan(
      at(loginBody, "beginBootSpan('mls-init-and-storage');")
    );
    // The session's own key read does not start a second preview over the first.
    expect(loginBody).toContain(
      'if (!landingPreview) startLandingPreview(Promise.resolve(storageSettled.value), sessionKey);'
    );
  });

  it('starts the PIN preview only after pin-check proved the PIN and the device', () => {
    // `unlockWithPin` returns the device key only once pin-check answered `ok` or `registered` and
    // the `mismatch` and `resetRequired` branches were passed (`pinUnlock.test.ts`, by behaviour), so
    // the preview starting after its return is the whole of the ordering left to pin here.
    const unlock = at(loginBody, 'deviceKeyB64 = await untilSignedOut(');
    const starts = [
      ...loginBody.matchAll(/startLandingPreview\(storageOpen, deviceKeyB64\);/g),
    ].map((m) => m.index ?? -1);
    expect(starts).toHaveLength(2);
    expect(starts[1]).toBeGreaterThan(unlock);
  });

  it('removes the preview, then lets the read finish, BEFORE the revocation wipe', () => {
    const revoked = at(loginBody, 'if (revoked) {');
    const block = loginBody.slice(revoked, revoked + 900);
    const withdraw = at(block, "withdrawLandingPreview('device revoked');");
    const settle = at(block, 'if (landingPreview) await landingPreview;');
    expect(withdraw).toBeLessThan(settle);
    expect(settle).toBeLessThan(at(block, 'await wipeRevokedDevice(ctx, cb);'));
  });

  it('removes the preview on every exit without a session, and never waits on the store to do it', () => {
    for (const reason of ["'session expired'", "'identity split'", 'login did not complete']) {
      at(loginBody, `withdrawLandingPreview(${reason.startsWith("'") ? reason : '`' + reason}`);
    }
    expect(loginBody).not.toContain('await withdrawLandingPreview');
  });

  it('redirects first, withdraws second, and releases the login flag last on both early exits', () => {
    for (const [branch, first, reason] of [
      ['if (err instanceof SessionExpiredError) {', 'cb.onSessionExpired()', "'session expired'"],
      ['if (err instanceof IdentitySplitError) {', 'cb.onLoginFailed?.(', "'identity split'"],
    ]) {
      const block = loginBody.slice(at(loginBody, branch), at(loginBody, branch) + 900);
      const go = at(block, first);
      const withdraw = at(block, `withdrawLandingPreview(${reason});`);
      const release = at(block, 'releaseLoginFlag();');
      expect(go).toBeLessThan(withdraw);
      expect(withdraw).toBeLessThan(release);
    }
  });

  it('names its owner on the preview and on the discard, so an overlapping login keeps its own', () => {
    expect(loginBody).toContain('owner: loginId,');
    expect(loginBody).toContain('cb.discardLandingPreview?.(reason, loginId);');
  });

  it('lets the preview land before the restore rebuilds the map', () => {
    expect(at(loginBody, 'if (landingPreview) await landingPreview;')).toBeLessThan(
      at(loginBody, 'await cb.loadAndRestoreConversations();')
    );
  });

  it('hands the preview to the local load, which awaits it before it reads or writes the map', () => {
    // The behavioural proof is in loadLocalConversations.test.ts (test 6); this pins the call site.
    expect(loginBody).toContain('cb.startLocalConversations?.({ after: landingPreview });');
  });

  it('registers the outbox in the same synchronous run that sets isLoggedIn (held sends rely on it)', () => {
    const between = loginBody.slice(
      at(loginBody, 'ctx.setIsLoggedIn(true);'),
      at(loginBody, 'registerOutbox(makeOutboxDeps(ctx, cb));')
    );
    // A statement of the try block itself (four spaces deep); the `void (async () => ...)()` that
    // saves the device key awaits inside its own closure, which does not suspend this function.
    expect(between).not.toMatch(/^ {4}(?:const [^=]+= |let [^=]+= )?await /m);
  });
});

describe('the landing effect before the session', () => {
  const effect = landing.slice(landing.indexOf('const id = notifNav.pending;'));
  it('selects only the preview before the session, and returns before anything that acts', () => {
    const preSession = effect.slice(
      at(effect, 'if (!sessionUp) {'),
      at(effect, 'openNotificationTarget(')
    );
    expect(preSession).toContain('globalConvs.previewSelect(displayedKey)');
    expect(preSession).not.toMatch(/loadHistoryForConversation|selectConversation\(/);
  });

  it('decides the preview discard by `landingPreviewDiscardReason`, which ends it on a second landing and keeps it under a hold', () => {
    // The decision is behavioural in `landingPreviewDiscard.test.ts`; this pins the call site: the
    // effect asks it with the pending landing AND the holds, and discards only on a reason.
    const effect = landing.slice(at(landing, 'const reason = landingPreviewDiscardReason({'));
    const body = effect.slice(0, at(effect, 'discardLandingPreview('));
    expect(body).toContain('pending: notifNav.pending,');
    expect(body).toContain('holdsPending: globalConvs.landingHoldsPending,');
    expect(body).toContain('if (reason === null) return;');
    expect(body).not.toContain('if (notifNav.pending !== null) return;');
  });
});

describe('the chat page during a local preview', () => {
  it('mounts the conversation list only from localReady (its taps open the stored page only)', () => {
    const sidebar = at(page, '<Sidebar {...makeSidebarCommonProps()}');
    // Before localReady it mounts ONLY for the Communities page's saved list (F1), whose taps are
    // landings and whose admin controls are withheld - never before the device is unlocked.
    expect(page.slice(sidebar - 120, sidebar)).toContain(
      '{#if isLocalReady || isWorkspacePreview}'
    );
    const preview = page.slice(at(page, 'const isWorkspacePreview = $derived('));
    expect(preview.slice(0, preview.indexOf(');'))).toContain("routeMode === 'communities'");
    expect(page).toContain('previewOnly: !session.isLoggedIn');
  });
  it('ends the landing and reports held sends when the page is left during a preview', () => {
    const destroy = page.slice(at(page, 'onDestroy(() => {'));
    const body = destroy.slice(0, destroy.indexOf('\n  });'));
    expect(body).toContain('heldSends.drop()');
    expect(body).toContain('convs.discardLandingPreview(');
    expect(body).toContain('notifNav.clear()');
  });
  it('shows the held sends while they wait', () => {
    expect(page).toContain(
      "heldNotice={heldCount > 0 ? m.chat_send_held({ count: heldCount }) : ''}"
    );
  });
  it('sends no typing frame without a session', () => {
    const typing = page.slice(at(page, 'function handleTyping('));
    expect(typing.slice(0, 300)).toContain('if (!session.isLoggedIn) return;');
  });
});

describe('the preview writes plaintext only once the device is confirmed', () => {
  it('confirms the device AFTER the revocation wipe branch, and withdrawals settle it as refused', () => {
    const revoked = at(loginBody, 'if (revoked) {');
    const confirmed = at(loginBody, 'deviceConfirmed = true;');
    expect(revoked).toBeLessThan(confirmed);
    expect(confirmed).toBeLessThan(at(loginBody, 'settleConfirmation(true);'));
    // The wipe branch withdraws (which settles `false`) before it wipes.
    const block = loginBody.slice(revoked, confirmed);
    expect(at(block, "withdrawLandingPreview('device revoked');")).toBeLessThan(
      at(block, 'await wipeRevokedDevice(ctx, cb);')
    );
    expect(auth).toContain('settleConfirmation(false);');
  });

  it('hands the preview a take that waits for the confirmation, and gates every write on it', () => {
    expect(loginBody).toContain('takePushCache: () => takePushCacheOnceConfirmed(s, previewKey),');
    expect(loginBody).toContain(
      'if (!(await deviceConfirmation) || !mayWritePlaintext()) return null;'
    );
    expect(loginBody).toContain(
      'mayWritePlaintext,\n      (groupId) => holdsOrUnknown(ctx.ensureMls(), groupId)\n    ).catch('
    );
  });

  it('shares ONE take between the preview and the restore, and says when it fails', () => {
    expect(loginBody).toContain('(pushCacheTake ??= consumeFcmCache(');
    expect(loginBody).toContain("cb.log(`[FCM_CACHE] the login's take failed: ${String(e)}`);");
    expect(loginBody).toContain(
      'fcmInjected = await takePushCache(ctx.getStorage()!, ctx.getDeviceKey());'
    );
  });
});

describe('the held-group question at the push placeholders (round 9)', () => {
  it('every call site asks holdsOrUnknown, so an unknown held list draws neutral - never getLocalGroups().includes', () => {
    // sessionAuth: the login's take AND the login's merge; the landing effect: its take AND its merge.
    expect(auth.split('holdsOrUnknown(').length - 1).toBeGreaterThanOrEqual(2);
    expect(landing.split('holdsOrUnknown(').length - 1).toBeGreaterThanOrEqual(2);
    expect(auth).not.toMatch(/getLocalGroups\(\)\.includes\(groupId\)/);
    expect(landing).not.toMatch(/getLocalGroups\(\)\.includes\(groupId\)/);
  });
});

describe('ONE plaintext guard for every taker of the push cache (round 11)', () => {
  it('the login registers its guard and the landing effect asks it, with no weaker copy of its own', () => {
    expect(auth).toContain('registerPlaintextGuard(mayWritePlaintext);');
    expect(landing).toContain('mayWritePushPlaintext(selfId, globalSession.userId)');
    expect(landing).not.toContain('() => true,');
  });
});
