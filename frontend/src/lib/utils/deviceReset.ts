import { invoke } from '@tauri-apps/api/core';
import { clearWebViewHttpCache } from '$lib/utils/webViewHttpCache';
import { closeOpenIndexedDbStores } from '$lib/db';
import { closeOutboxBlobStores } from '$lib/db/outboxBlob';
import { forgetMirroredAvatars } from '$lib/utils/avatarMirror';
import { closeMlsDb } from '$lib/utils/hex';
import { deleteIndexedDbByName } from '$lib/utils/indexedDbDelete';
import { discardAppLog } from '$lib/utils/appLog';
import { isTauriRuntime } from '$lib/utils/openExternal';
import { endNativeMlsSession } from '$lib/utils/nativeMlsSession';
import { keystoreAlias } from '$lib/utils/accountLocalKeys';
import { wipeDeletedAccountLocalData } from '$lib/utils/accountLocalWipe';
import { markDeletedAccountWipePending } from '$lib/utils/deletedAccountMarker';
import { otherAccountOnInstall, recordedDeviceIds } from '$lib/utils/installAccounts';
import { passingLeaveEntriesToKeep } from '$lib/stores/passingLeave';

/**
 * Everything still on this device that a factory wipe was supposed to remove.
 *
 * Names the survivors rather than counting them: a count cannot say whether a step did nothing or
 * something re-created what it deleted, and those have different fixes.
 */
async function surveyDeviceStorage(): Promise<string[]> {
  const survivors: string[] = [];
  // Kept on purpose by the wipe's allowlist, so not a survivor.
  const allowed = new Set(passingLeaveEntriesToKeep().map(([key]) => key));
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k !== null && !allowed.has(k)) survivors.push(k);
    }
  } catch (e) {
    console.warn('[RESET] could not read the stored preferences back:', e);
  }
  try {
    if (indexedDB.databases) {
      const all = await indexedDB.databases();
      for (const db of all) if (db.name?.startsWith('CanariDB')) survivors.push(db.name);
    }
  } catch (e) {
    console.warn('[RESET] could not read the local databases back:', e);
  }
  return survivors;
}

/**
 * Every platform-keystore alias this device recorded, read off the device itself.
 *
 * The alias is `mls_device_key_<userId>_<deviceId>`, and only the session that created it knows both
 * halves - which is why the wipe used to call `BiometricService.disable()` with NO alias at all and
 * therefore deleted no key: a step named "the biometric key" that cleared two flags. Rather than ask
 * a caller to thread an identity in (the login page's reset button has no session and could not),
 * the pairs are reconstructed from the `mls_device_id_<userId>` records the device already keeps, so
 * both callers sweep the same set and neither needs to know anything.
 *
 * MUST BE READ BEFORE `localStorage.clear()`, which is why it is a separate step and not inlined.
 */
function recordedKeystoreAliases(): string[] {
  return recordedDeviceIds().map(([userId, deviceId]) => keystoreAlias(userId, deviceId));
}

/**
 * What a revoked device's wipe may erase (round 6 of the review of #2919): the WHOLE INSTALL only
 * when no other account lives on it, otherwise THE REVOKED ACCOUNT ALONE.
 *
 * Account B removing "this phone" from another device used to run the factory wipe, which takes the
 * whole app data directory with it - the parked state, the vault slot and the keys of account A,
 * who still uses this phone. Another account is present when the device recorded another account's
 * device identity, or when the native side holds another account's MLS state - parked, set aside,
 * of unproven owner, or in the slot (`mls_other_accounts_present`). An answer the native side cannot
 * give is read as "present", accused at ERROR: the account-scoped wipe erases less, and what it
 * leaves is named.
 *
 * THE WEB ASKS THE SAME QUESTION OF THE BROWSER (review of #4427). A browser is not always one
 * person's: a passing-computer sign-in (docs/wiki/visitor-sign-in.md) lives in someone else's, beside
 * that person's own account - and a revocation of the passing device (its owner's phone, the
 * `device_revoked` frame a second tab receives after the passing end, the deadline's sweep met by an
 * open tab) used to factory-wipe the browser, the owner's account with it. The answer is a fact read
 * from the browser, the device identities it recorded (`recordedDeviceIds`), never the passing mark:
 * the tab that ended the passing session first has already removed it.
 */
export async function revokedWipeScope(userId: string): Promise<'install' | 'account'> {
  if (!isTauriRuntime()) {
    const others = recordedDeviceIds().filter(([id]) => id !== userId);
    if (others.length > 0) {
      console.log(
        `[RESET] ${others.length} other account(s) recorded in this browser - only the revoked account is wiped`
      );
      return 'account';
    }
    console.log('[RESET] no other account in this browser - the whole browser store is wiped');
    return 'install';
  }
  if (await otherAccountOnInstall(userId, '[RESET]')) {
    console.log(
      '[RESET] another account lives on this install - only the revoked account is wiped'
    );
    return 'account';
  }
  console.log('[RESET] no other account on this install - the whole install is wiped');
  return 'install';
}

/**
 * The wipe of a revoked device that ANOTHER ACCOUNT STILL USES ({@link revokedWipeScope}): every
 * item of {@link wipeDeviceToFactory}, scoped to the revoked account - what cannot be scoped is
 * left, and named here:
 *
 * - the message store, outbox and MLS connections: closed (all of this realm's, after `clearAuth`);
 * - the native MLS state: the account's slot (its owner record naming it), its parked state and its
 *   residue (`delete_user_mls_state`), the native session ended first WITHOUT a sweep;
 * - the native message database, its push files (outbox, cached pushes, read marks, device notices,
 *   `push_context.json` when it names the account), its names copy and its waiting quick replies;
 * - its entries of the Graine seed mirror (`graine_seeds.json`): those it alone wrote, by the label
 *   each entry carries since 2026-11-07 - never another account's, nor one written before the
 *   label (another account lives here, so it may be theirs);
 * - the WebView databases named by the account; its at-rest key marker and keystore entry; its
 *   session metadata, upload release marks, per-account local keys and its vault slot.
 *
 * LEFT, because nothing in them names an account and another account reads them: the in-app log,
 * the HTTP cache, the cached notification avatars, the device-wide FCM token and keystore alias
 * index, and the share captured by the Share Extension - see auth.md, "A revoked device another
 * account uses". (`channel_keys.json` no longer exists: every start deletes the one an older build
 * left, `native_cache.rs`.)
 *
 * @returns the steps that failed, empty when everything of the account was removed
 */
export async function wipeAccountOfRevokedDevice(userId: string): Promise<string[]> {
  console.log(
    `[RESET] wiping the revoked account ${userId.slice(0, 8)} only - another account stays`
  );
  // OWED BEFORE THE FIRST STEP, AND FINISHED FROM DURABLE STATE (round 7 of the review of #2919): the
  // marker the deleted-account wipe resumes from. A step that fails leaves it, and the next start
  // resumes the wipe (`resumePendingDeletedAccountWipes`); the wipe clears it once nothing failed.
  // Until then an offline unlock of this account is refused, as for a deleted one - and an online
  // sign-in of the account drops it (`forgetDeletedAccountOnSignIn`): its data is a new session's.
  markDeletedAccountWipePending(userId, 'revoked');
  const failures: string[] = [];
  try {
    // No sweep: the slot may be another account's. `delete_user_mls_state` refuses under a live
    // manager, so the session ends first.
    await endNativeMlsSession('revoked account wipe', { sweepState: false });
  } catch (e) {
    failures.push('the native MLS session');
    console.error('[RESET] could not end the native MLS session:', e);
  }
  failures.push(
    ...(await wipeDeletedAccountLocalData(userId, {
      closeThisRunsHandles: true,
      expectNativeDatabase: false,
      accountStillExists: true,
    }))
  );
  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(`[RESET] the revoked account's wipe did not finish: ${failure}`);
    }
    console.error(
      `[RESET] the revoked account's wipe left ${failures.length} step(s) - it resumes at the next start`
    );
  } else {
    console.log("[RESET] the revoked account's local data is gone; the other accounts keep theirs");
  }
  return failures;
}

/**
 * Returns this device to the state of a brand-new install: no MLS state, no local database, no
 * cached response, no stored preference, nothing in the platform keystore.
 *
 * Its caller is a device the server has revoked (`wipeRevokedDevice`), and that is why it is more
 * than an MLS wipe - a revoked device is one its owner has declared lost or stolen, so leaving its
 * cached avatars, its drafts, its theme and its conversation list behind answers the wrong question. What must remain afterwards is
 * an app that has never been used.
 *
 * BEST-EFFORT PER STEP, DELIBERATELY, AND NEVER SILENT. One failing store must not stop the others -
 * the alternative is a wipe that stops half way and reports success - so each step is caught
 * individually and each failure is logged with what it was clearing. Callers that must know use the
 * returned list of failures.
 *
 * It does NOT log out: signing out is a server round trip with its own failure mode, and the two are
 * kept separate so the wipe cannot be blocked by an unreachable server.
 *
 * IT CLOSES ITS OWN DOORS, AND IT USED TO ASK THE CALLER TO. `wipeDeviceToFactory(closeStorage)`
 * put behind a parameter the one connection the caller happened to hold - a parameter no production
 * call site ever passed - and there was never only one to hold. `getStorage()` is a FACTORY, so
 * every reader opens its own; `closeOpenIndexedDbStores` closes all of them and `closeMlsDb` closes
 * the MLS handle, neither of which is a caller's business to know about.
 *
 * @returns the steps that failed, empty when everything was cleared
 */
export async function wipeDeviceToFactory(): Promise<string[]> {
  const failures: string[] = [];
  console.log('[RESET] wiping this device back to a fresh install');

  const step = async (what: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (e) {
      failures.push(what);
      console.error(`[RESET] could not clear ${what}:`, e);
    }
  };

  // EVERY CONNECTION TO THE MESSAGE STORE, AND THERE IS NEVER ONLY ONE. Measured on prod by
  // HEAL-REVOKE-9, 2026-08-30: `/posts` holds two - the session's and the mini panel's, which says
  // in its own comment that it deliberately never closes - so the delete below fired `onblocked`,
  // the wipe reported `1 store(s) SURVIVED`, and a device its owner had declared lost kept its
  // message store until a moment nobody controls. `deleteDatabase` does not fail on an open
  // connection, it BLOCKS.
  await step('the message store connections', async () => {
    const closed = await closeOpenIndexedDbStores();
    if (closed > 0) console.log(`[RESET] closed ${closed} open connection(s) to the message store`);
  });

  // The queued attachments' bytes live in `CanariDBOutbox_<userId>`, a database of its own that
  // BOTH backends use (a phone's message store is SQLite, this is not). Same rule: a delete blocks
  // on an open connection, and it is the prefix enumeration below that removes it.
  await step('the outbox attachment connections', async () => {
    const closed = await closeOutboxBlobStores();
    if (closed > 0) console.log(`[RESET] closed ${closed} open connection(s) to the outbox blobs`);
  });

  // THE CONNECTION NO CALLER CAN PASS. `closeStorage` covers the message store, which the session
  // owns and can therefore hand over; `CanariDBMls_<userId>` is held by a module singleton inside
  // `hex.ts`, opened on first use, never released, and REOPENED by `removeMlsState` - which is the
  // last thing a revoked device does before this runs. `deleteDatabase` does not fail on an open
  // connection, it BLOCKS, so the wipe deferred the delete, reported the store as a SURVIVOR and
  // left a device its owner had declared lost holding its MLS state. Measured by HEAL-REVOKE-5 on
  // prod, 2026-08-29. It is closed HERE and not asked of the caller because no caller can see it.
  await step('the MLS database connection', closeMlsDb);

  // The in-app log (`CanariDBLog`) goes with the rest: emptied, its connection closed so the
  // prefix delete below does not block, and no longer written for the rest of this process so a
  // flush cannot re-create it before the survey looks.
  await step('the in-app log', async () => {
    discardAppLog();
  });

  // READ BEFORE ANYTHING IS CLEARED: the aliases live in the very store this wipe empties.
  const aliases = recordedKeystoreAliases();

  if (isTauriRuntime()) {
    // The native session ends in the same hold as the sweep of its state: no manager or key of the
    // wiped account stays in this process. `clear_app_data` ends it again natively, by construction.
    await step('the native MLS state', async () => {
      await endNativeMlsSession('factory wipe', { sweepState: true });
    });
    // Everything Canari wrote in the Tauri app data directory: the MLS state, the message
    // database, the Graine seed mirror the Android push service reads, the cached notification
    // avatars and the device-key alias index - and on iOS the App Group's names copy, Share
    // Extension files and seed mirror (`wipe_app_group`, the iPhone's only seed copy). NOT the
    // WebView's own stores, which the unconditional block below owns - and which this step must not touch,
    // because deleting them from under a running engine is what killed the process.
    await step('the native app data', async () => {
      await invoke('clear_app_data');
      // The avatar files are gone, so the memory of having written them must go too.
      forgetMirroredAvatars();
    });
  }

  // UNCONDITIONAL, AND IT USED TO BE THE `else` OF THE BRANCH ABOVE. Every platform has a WebView
  // with its own stores, so the native steps are an ADDITION to this one and never a replacement -
  // measured on a Pixel 6a on 2026-08-28, which held a `CanariDB_<userId>` of 5.9 MB that no wipe on
  // that platform could reach. The phone's real message store is SQLite, so that database should not
  // have existed at all; what created it is a call site that opened IndexedDB without asking the
  // runtime, and one such call site is enough to leave a revoked phone holding its conversations.
  await step('the local databases', async () => {
    // `indexedDB.databases()` is absent on Firefox, where there is no way to enumerate them; the
    // per-user database is dropped by its own name instead, which is what the session teardown
    // already did before this existed.
    if (!indexedDB.databases) return;
    const all = await indexedDB.databases();
    await Promise.all(
      all
        .filter((db) => db.name?.startsWith('CanariDB'))
        .map((db) => (db.name ? deleteIndexedDbByName(db.name, '[RESET]') : Promise.resolve(true)))
    );
  });

  // The HTTP cache the service worker keeps. Cached avatars and media outlive every other store,
  // which is exactly what "wipe the cache" means to the person asking for it.
  await step('the cached responses', async () => {
    if (typeof caches === 'undefined') return;
    const names = await caches.keys();
    await Promise.all(names.map((n) => caches.delete(n)));
  });

  await step('the stored preferences', async () => {
    // ONE ALLOWLIST, TWO KEYS: the sign-out a passing computer owes its identity providers and the
    // id_token it needs (`stores/passingLeave.ts`), present only when such a leave is owed. Read
    // before the clear and put back after it; the leave removes both once it has run.
    const kept = passingLeaveEntriesToKeep();
    localStorage.clear();
    sessionStorage.clear();
    for (const [key, value] of kept) localStorage.setItem(key, value);
    if (kept.length > 0)
      console.log(`[RESET] kept ${kept.length} key(s) of the owed passing leave`);
    // The WebView's HTTP cache goes with them, LAST. Outside Android this erases local storage too,
    // and may finish AFTER it answers (wry hands WKWebView an empty completion handler), so no write
    // is protected by coming before or after it. No kept entry is at stake: the installed app never
    // owes a passing leave (`owePassingLeave` refuses there), and on the web this does nothing.
    await step('the HTTP cache', () => clearWebViewHttpCache(true));
  });

  // LAST, AND THAT IS THE WHOLE POINT. `step()` catches a rejected promise, which is every failure
  // this file can survive - but the biometric plugin raises an ANDROID ACTIVITY, and an activity
  // that fails to inflate takes the PROCESS with it. Measured on a Pixel 6a on 2026-08-28: this step
  // ran third, `BiometricActivity` died on a missing `CoordinatorLayout`, the process was killed 55
  // ms after `[RESET] wiping this device back to a fresh install`, and the revoked phone kept its
  // `CanariDB` and 5.9 MB because every step after this one never ran. `forget` no longer raises an
  // activity, so the crash is gone at the source; running the only step that COULD kill the process
  // after all the others is what stops a future one costing them.
  //
  // It also asks for no fingerprint, deliberately - see `BiometricService.forget`.
  // Gated on the runtime because the platform keystore is the only thing this step can reach, and
  // only Tauri has one; on the web the flag it also clears left with `localStorage.clear()` above.
  if (isTauriRuntime()) {
    await step('the biometric keys', async () => {
      const { BiometricService } = await import('$lib/services/biometric');
      // Per alias, so one unreachable keystore entry cannot cost the others - and once with none,
      // so the native flag is cleared on a device that recorded no id at all.
      for (const alias of aliases) await BiometricService.forget(alias);
      if (aliases.length === 0) await BiometricService.forget();
    });
  }

  // NEVER CLAIM AN EMPTY DEVICE WITHOUT LOOKING. This function used to print "nothing of this
  // device remains" on the strength of the steps it RAN, and on 2026-08-28 it printed it on a
  // revoked device that kept its MLS database and ten `mls_not_ready_since` keys - 8.2 MB - because
  // the session's watchdog was still running and rebuilt them 1.25 s later. A wipe reports what it
  // deleted; only a survey reports what is GONE, which is the claim being made.
  const survivors = await surveyDeviceStorage();
  if (failures.length > 0) {
    console.error(
      `[RESET] finished with ${failures.length} step(s) unfinished: ${failures.join(', ')}`
    );
  }
  if (survivors.length > 0) {
    console.error(
      `[RESET] ${survivors.length} store(s) SURVIVED the wipe: ${survivors.join(', ')}`
    );
  } else if (failures.length === 0) {
    console.log('[RESET] done - nothing of this device remains');
  }

  // THE SURVEY IS SYNCHRONOUS ON PURPOSE, and a second, later look was deliberately NOT added: a
  // user who signs back in writes keys within seconds, so a delayed audit would accuse an ordinary new session of being a zombie. What
  // stops the state coming back is `tearDownLiveSession`, which leaves nothing running to write it.

  return failures;
}
