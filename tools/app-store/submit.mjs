#!/usr/bin/env node
/**
 * CREATE THE APP STORE VERSION, PUT THE BUILD IN IT, AND SUBMIT IT FOR REVIEW.
 *
 * WHAT WAS MISSING. `ios.yml` ended at `xcrun altool --upload-app`, which hands the binary to App
 * Store Connect and leaves it in TestFlight. Nothing created an App Store version, nothing attached
 * a build to one, and nothing submitted anything - the workflow said so itself: "submission is
 * still a manual act in App Store Connect". So a stable release put Android on the Play `production`
 * track by itself and left iOS waiting on a human gesture that nothing asked for and nothing
 * reminded anybody about. That was the only asymmetry between two paths meant to be equivalent.
 *
 * WHY A NODE SCRIPT AND NOT MORE SHELL. The App Store Connect API is authenticated with an ES256
 * JWT, and signing one in bash means openssl plus a DER-to-raw signature conversion by hand. Node
 * does it in six lines and is already how this repository writes its tooling (`tools/play-vitals/`).
 * The whole job is one file with one entry point, which is the opposite of the sprawl this replaces.
 *
 * EVERY STEP IS IDEMPOTENT, because a re-run is an ordinary event: a release can be re-published,
 * and the workflow has a hand-dispatched path for re-running a chain that died on an infrastructure
 * fault. So each step asks what already exists before creating anything, and a version that is
 * already submitted is reported as done rather than submitted twice.
 *
 * WHAT IT REFUSES TO GUESS. Apple REQUIRES release notes and refuses a submission without them.
 * Learning that by being refused at the END of a release - after the bump, the production deploy,
 * the Play publish and a twenty-minute macOS build, with the other store already shipped - is
 * exactly the shape this project spends its gates avoiding. So the notes come from a file in the
 * repository, that file NAMES THE VERSION it was written for, and `release-preflight.sh` runs the
 * same check through `--check-notes` before anything moves at all.
 *
 * Usage: bun tools/app-store/submit.mjs
 *        bun tools/app-store/submit.mjs --catch-up      # the daily completion of a deferral
 *        bun tools/app-store/submit.mjs --check-notes   # the notes rule alone, no credentials
 *   env  ASC_KEY_ID, ASC_ISSUER_ID, ASC_API_KEY_P8 (base64 of the .p8)
 *        APP_BUNDLE_ID     the app to act on
 *        MARKETING_VERSION the versionString, e.g. 0.15.0 - numeric, no pre-release suffix
 *        BUILD_NUMBER      the CFBundleVersion the bump wrote, e.g. 1500099
 *        WHATS_NEW_FILE    optional path; defaults to store/whats-new.txt
 *        WHATS_NEW_REF     optional git ref (the catch-up passes the stable's tag): the notes are
 *                          read from THAT tree, never from the checkout, whose file already
 *                          names the next version
 *        DRY_RUN           set to 1 to read everything and change nothing
 */

import { createSign } from 'node:crypto';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const API = 'https://api.appstoreconnect.apple.com';
const PLATFORM = 'IOS';

/**
 * THE SUBMISSION DID NOT HAPPEN, AND THAT IS NOT A FAILURE. Apple gives an app ONE non-terminal
 * version slot. A release published while the previous one is still WAITING_FOR_REVIEW, IN_REVIEW
 * or PENDING_DEVELOPER_RELEASE finds that slot held, and cancelling a review is a human decision a
 * release script must never take - so it stops, and stopping is the CORRECT outcome.
 *
 * WHY THIS IS A TYPE AND NOT A MESSAGE. `chooseVersionSlot` has always separated `blocked` from
 * `fail`; the caller collapsed both into `throw new Error(slot.why)`, so both left through exit 1
 * and a workflow could only tell them apart by reading English prose - a distinction exactly one
 * call site would ever make. Three iOS jobs went red that way (v0.16.2, v0.16.3, v0.16.4) for the
 * one outcome that is GUARANTEED whenever we release faster than Apple reviews. A red run whose
 * cause is "working as designed" is noise, and this noise hid a store arm genuinely failing for
 * three days: production sat on v0.16.1 while two releases reported themselves shipped.
 */
export class SlotHeldError extends Error {
  /** @param {string} why */
  constructor(why) {
    super(why);
    this.name = 'SlotHeldError';
  }
}

/**
 * "Nothing was submitted, and nothing is wrong." 75 is sysexits' EX_TEMPFAIL - *the user is invited
 * to retry* - which is exactly this case. Everything the caller must ACT on still leaves through 1.
 */
export const EXIT_SLOT_HELD = 75;

/**
 * How a failed run leaves: the code the shell sees, and the one line it prints.
 *
 * Pure, exported and tested, because the alternative is asserting an exit code by spawning a script
 * that talks to Apple. The workflow step reads the CODE, never the text.
 *
 * @param {unknown} e
 * @returns {{code: number, line: string}}
 */
export function exitFor(e) {
  if (e instanceof SlotHeldError)
    return { code: EXIT_SLOT_HELD, line: `::notice::App Store submission deferred - ${e.message}` };
  return {
    code: 1,
    line: `::error::App Store submission failed - ${e instanceof Error ? e.message : String(e)}`,
  };
}

/** Apple's own limit on the release-notes field. Longer text is refused by the API, not truncated. */
// THE TIGHTEST OF THE THREE DESTINATIONS, WHICH IS PLAY'S - not Apple's 4000, even though this
// file is the App Store tool. The notes went to one store when this constant was written; since
// 2026-09-03 the same text reaches Play and the GitHub release, so the gate that reads it in
// seconds has to refuse anything ANY destination will refuse. Otherwise the fifth preflight gate
// passes and the Android arm dies at the store step after a twenty-minute build - learning by
// failing what a fact could have told us.
//
// MEASURED TWICE, AND THE FIRST MEASUREMENT WAS MISLEADING. Play's API reference states no limit,
// and `PATCH` on a track accepted 400, 500, 501, 1000 and 5000 characters - which is why "no Play
// ceiling is encoded" was written here first. `PATCH` only stores the draft. `POST edits:validate`
// runs the same validation as a commit and changes nothing:
//
//     532 (the real 0.16.1 notes)  ->  403  "notes in language fr-FR with length 532,
//                                            which is too long (max: 500)"
//     499                          ->  200  valid
//     501                          ->  403  same message
//
// So the widely repeated Console figure of 500 IS the API's, enforced at validate/commit time and
// not at write time. Apple's 4000 is kept beside it only to say which one binds.
const APPLE_WHATS_NEW_MAX = 4000;
const PLAY_WHATS_NEW_MAX = 500;
const WHATS_NEW_MAX = Math.min(APPLE_WHATS_NEW_MAX, PLAY_WHATS_NEW_MAX);

/**
 * A build Apple has finished processing. `PROCESSING` is the state a fresh upload sits in for
 * several minutes; `INVALID` and `FAILED` are terminal and must never be waited on.
 */
const BUILD_READY = 'VALID';
const BUILD_TERMINAL_BAD = new Set(['INVALID', 'FAILED']);

/**
 * A screenshot or preview Apple has finished processing. A fresh upload sits in `UPLOAD_COMPLETE`
 * while Apple renders it, and a version holding one is refused at `POST /v1/reviewSubmissionItems`
 * with `409 ... Asset Library validation error: Asset is being processed` (`v1.6.9`, 2026-11-10:
 * the store screenshots were replaced an hour before the stable). `AWAITING_UPLOAD` is a reserved
 * slot nobody filled and `FAILED` a rejected file - neither ever completes, so neither is waited on.
 * A preview is read by its `videoDeliveryState` (which adds `PROCESSING` while the video transcodes)
 * because its `assetDeliveryState` can say `COMPLETE` while the video is not.
 */
const ASSET_READY = 'COMPLETE';
const ASSET_PROCESSING = new Set(['UPLOAD_COMPLETE', 'PROCESSING']);
const ASSET_TERMINAL_BAD = new Set(['FAILED', 'AWAITING_UPLOAD']);

/**
 * The version states an automated run may write into. Anything else is a version a human is
 * already working on, or one the store has published, and both are answers rather than obstacles.
 */
/**
 * APPLE SAID NO, WHICH IS NOT THE SAME AS NOBODY HAVING ASKED YET.
 *
 * These four are inside `VERSION_EDITABLE` below and that is correct for the question IT asks -
 * *may this release write into the slot?* - where a rejected version and an unsubmitted one are
 * equally writable. They are a set of their own because a second reader asks a different
 * question. `tools/store-divergence/` reports why the last stable has not reached a store, and
 * "Apple refused it" and "it was never submitted" are the two causes a human acts on
 * differently: one needs a fix, the other needs a re-run. A report that cannot separate the
 * causes it names is a report somebody has to reproduce by hand.
 *
 * ONE LIST, SPREAD INTO THE UNION BELOW, so the two readers cannot drift apart.
 */
export const VERSION_REJECTED = new Set([
  'DEVELOPER_REJECTED',
  'REJECTED',
  'METADATA_REJECTED',
  'INVALID_BINARY',
]);

/**
 * The rejections APPLE made, as opposed to `DEVELOPER_REJECTED`, which is a human withdrawing a
 * version from review in App Store Connect. The release path may write over either (a new release
 * IS the answer to App Review); the daily catch-up may write over neither kind of App Review
 * refusal, because answering one with no new code is a decision a clock must not take.
 */
export const VERSION_REVIEW_REJECTED = new Set(
  [...VERSION_REJECTED].filter((s) => s !== 'DEVELOPER_REJECTED')
);

export const VERSION_EDITABLE = new Set([
  'PREPARE_FOR_SUBMISSION',
  // `READY_FOR_REVIEW` IS NOT A VERSION APPLE HAS. It is a version that has been ATTACHED to a
  // review submission nobody has sent - the state the App Store Connect UI leaves behind when a
  // human prepares a release and stops before "Submit to App Review". Apple's own progression puts
  // `WAITING_FOR_REVIEW` after it, and that is where `VERSION_IN_REVIEW` below correctly begins.
  //
  // IT WAS IN NONE OF THE THREE SETS, so `classifyVersionState` answered `unknown version state`
  // and `chooseVersionSlot` refused - naming a human decision that did not exist to make. That cost
  // the `0.16.2` stable on 2026-09-04: Play took the version, the IPA reached TestFlight, and the
  // submission stopped on a prepared-and-forgotten `0.16.1`, which left the production estate on
  // the previous release because it is gated on both stores. An occupied slot nobody can free
  // without a click blocks EVERY later stable, which is the queue this project does not keep.
  'READY_FOR_REVIEW',
  ...VERSION_REJECTED,
]);
export const VERSION_IN_REVIEW = new Set([
  'WAITING_FOR_REVIEW',
  'IN_REVIEW',
  'PENDING_DEVELOPER_RELEASE',
]);
export const VERSION_DONE = new Set([
  'READY_FOR_SALE',
  'PENDING_APPLE_RELEASE',
  'PROCESSING_FOR_APP_STORE',
]);

const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'PATCH', 'PUT', 'DELETE']);
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
export const API_ATTEMPTS = 4;
const API_RETRY_BASE_MS = 4000;

/**
 * WHETHER A REFUSAL IS APPLE ANSWERING, OR APPLE FAILING TO ANSWER.
 *
 * *A status code is an ANSWER, a transport failure is not.* A 409 is Apple telling us the app
 * already has a non-terminal version - a fact, and retrying it a hundred times changes nothing. A
 * `500 An unexpected error occurred on the server side. If this issue continues, contact us` is
 * Apple saying it did not get as far as having an opinion.
 *
 * THE CASE, AND ITS SECOND HALF IS THE INTERESTING ONE. `v0.16.1` died on the LAST request of the
 * submission chain - `PATCH /v1/reviewSubmissions/{id} {submitted: true} -> 500` - with the version
 * created, the build attached and the notes written. **The write had LANDED**: App Store Connect
 * showed the version added for review, observed by the user minutes later. So the 500 was a lost
 * RESPONSE, not a refused effect, and the run was RED while the release had in fact shipped - which
 * is its own defect, a job whose colour contradicts what it did. Retrying is what closes it: the
 * second `PATCH` would have found the submission already submitted and returned an ANSWER, and the
 * job would have been honest.
 *
 * ONLY IDEMPOTENT METHODS, and this is the whole subtlety. `PATCH /reviewSubmissions/{id}
 * {submitted: true}` may be repeated: the second call either does the same thing or is refused for
 * a reason that IS an answer. `POST /v1/reviewSubmissions` may NOT: a 500 leaves us unable to say
 * whether the submission was created, and a retry would quietly make a second one. Those POSTs are
 * already protected differently - the code asks what exists before creating anything - so the two
 * halves cover each other.
 *
 * AND THEN `v0.18.10` FOUND THE GAP BETWEEN THOSE TWO HALVES. It died on `POST
 * /v1/reviewSubmissionItems -> 500`, one call further on than `v0.16.1`: the POST was not retried
 * because it is a POST, and the "ask first" half had already run and answered *no* - correctly,
 * before the write. Neither half covers the window AFTER the question and BEFORE the answer, so the
 * job went red, the production estate is gated on it, and the web did not ship.
 *
 * THE METHOD WAS NEVER THE REAL PROPERTY, AND THE TWO POSTs DIFFER. What makes a repeat safe is
 * whether APPLE REFUSES THE DUPLICATE. `reviewSubmissionItems` is unique on (submission, version)
 * and a second create is refused with `409 ... was already added to this reviewSubmission` - an
 * ANSWER, and one whose content is the postcondition we wanted. `reviewSubmissions` carries no such
 * constraint: a second create SUCCEEDS and the app quietly has two open submissions. So the flag is
 * declared per CALL, by the site that knows which resource it is writing, rather than inferred from
 * a verb that cannot tell them apart.
 *
 * `status === 0` IS RETRIED UNDER THE FLAG TOO, and that is the point rather than an oversight: a
 * request that got no response is exactly the case where we cannot know whether it landed, and a
 * refused duplicate is what makes not knowing survivable.
 *
 * NOT A FALLBACK PATH. Nothing different happens on a retry; the same request is made again,
 * because the first one never reached a decision.
 *
 * @param {string} method
 * @param {number} status HTTP status, or 0 for a request that never got a response at all.
 * @param {boolean} [appleRefusesDuplicate] The call site declaring that Apple enforces uniqueness
 *   on the resource being created, so a repeat is refused with an answer rather than duplicated.
 * @returns {boolean}
 */
export function shouldRetry(method, status, appleRefusesDuplicate = false) {
  const verb = method.toUpperCase();
  const repeatable = IDEMPOTENT_METHODS.has(verb) || (verb === 'POST' && appleRefusesDuplicate);
  if (!repeatable) return false;
  // A throw from `fetch` - DNS, a reset connection, a TLS failure - carries no status at all.
  if (status === 0) return true;
  return RETRYABLE_STATUS.has(status);
}

// -------------------------------------------------------------------------------------------------
// Authentication
// -------------------------------------------------------------------------------------------------

/**
 * A 20-minute App Store Connect token.
 *
 * `ieee-p1363` IS NOT OPTIONAL. Node signs ECDSA as DER by default and a JWT requires the raw
 * r||s pair; a DER signature is accepted by no verifier and comes back as a flat 401 that says
 * nothing about why. Apple also caps the lifetime at 20 minutes and rejects anything longer.
 *
 * @param {{keyId: string, issuerId: string, privateKey: string}} creds
 * @returns {string}
 */
export function mintToken({ keyId, issuerId, privateKey }) {
  const header = { alg: 'ES256', kid: keyId, typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const payload = { iss: issuerId, iat: now, exp: now + 20 * 60, aud: 'appstoreconnect-v1' };

  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const signingInput = `${b64(header)}.${b64(payload)}`;

  const signer = createSign('SHA256');
  signer.update(signingInput);
  const sig = signer.sign({ key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `${signingInput}.${sig}`;
}

// -------------------------------------------------------------------------------------------------
// Decisions worth testing on their own
// -------------------------------------------------------------------------------------------------

/**
 * What to do about a build's processing state.
 *
 * Kept separate because the interesting arms are the ones a live run reaches once and never again:
 * a build Apple rejected during processing, and a state Apple adds later that this script has
 * never seen. Waiting for ever on either is the failure mode.
 *
 * @param {string | undefined} state
 * @returns {{action: 'use'} | {action: 'wait'} | {action: 'fail', why: string}}
 */
export function classifyBuildState(state) {
  if (state === BUILD_READY) return { action: 'use' };
  if (state === 'PROCESSING') return { action: 'wait' };
  if (state === undefined || state === null || state === '')
    return { action: 'fail', why: 'the build carries no processing state' };
  if (BUILD_TERMINAL_BAD.has(state))
    return { action: 'fail', why: `Apple rejected the build during processing (${state})` };
  // An unknown state is NOT a reason to keep polling: a new Apple state that happens to be terminal
  // would hold the runner until the job timed out, and the log would say nothing.
  return { action: 'fail', why: `unknown build processing state ${state}` };
}

/**
 * What to do about the media of a version, given the delivery state of every screenshot and preview
 * across its localizations. One unfinished asset holds the whole submission, so the verdict is
 * about the set: any terminal-bad or unknown state fails, otherwise any processing one waits.
 *
 * @param {Array<{name: string, state: string | undefined}>} assets
 * @returns {{action: 'use'} | {action: 'wait', pending: number} | {action: 'fail', why: string}}
 */
export function classifyAssetStates(assets) {
  let pending = 0;
  for (const { name, state } of assets) {
    if (state === ASSET_READY) continue;
    if (ASSET_PROCESSING.has(state)) {
      pending++;
      continue;
    }
    if (state && ASSET_TERMINAL_BAD.has(state))
      return { action: 'fail', why: `store asset ${name} will never finish processing (${state})` };
    // As for builds: an unknown state is a refusal, never a reason to poll until the job times out.
    return { action: 'fail', why: `store asset ${name} is in an unknown delivery state ${state}` };
  }
  return pending ? { action: 'wait', pending } : { action: 'use' };
}

/**
 * What to do about an existing App Store version that already carries this version string.
 *
 * @param {string | undefined} state
 * @returns {{action: 'edit'} | {action: 'done', why: string} | {action: 'fail', why: string}}
 */
export function classifyVersionState(state) {
  if (state && VERSION_EDITABLE.has(state)) return { action: 'edit' };
  if (state && VERSION_IN_REVIEW.has(state))
    return { action: 'done', why: `it is already with Apple (${state})` };
  if (state && VERSION_DONE.has(state))
    return { action: 'done', why: `it is already released or releasing (${state})` };
  if (!state) return { action: 'fail', why: 'the version carries no state' };
  return { action: 'fail', why: `unknown version state ${state}` };
}

/**
 * Is this version ALREADY an item of a review submission?
 *
 * WHY THIS IS NOT A QUESTION FOR THE API, AND ASKING IT COST A RELEASE. `POST
 * /v1/reviewSubmissionItems` answers 409 `appStoreVersion with id ... was already added to this
 * reviewSubmission` when the version is in one, so the call has to be SKIPPED rather than retried.
 * The first version of this asked Apple for the submission's items and compared
 * `relationships.appStoreVersion.data.id` - a linkage a JSON:API collection does not carry unless
 * the request asks for it. Every item therefore read `undefined`, the comparison was false for all
 * of them, and the POST went out anyway. `0.16.3` died there on 2026-09-04, ONE CALL FROM DONE: the
 * slot had been renamed, the build attached and the notes written, and the production estate stayed
 * on the previous release because it is gated on both stores.
 *
 * THE DISCRIMINATOR WAS ALREADY IN HAND. `READY_FOR_REVIEW` *means* the version sits in a review
 * submission - that is the state's whole definition, it is what `chooseVersionSlot` had just read
 * one screen earlier, and renaming a version does not detach it. *Never learn by failing what a
 * fact could have told you: carry the discriminator to where the decision is made, from where it is
 * already KNOWN.* The items list is still consulted, with the linkage the query was missing,
 * because a state is a summary and the list is the direct question - either one saying yes is
 * enough, since the failure being avoided is a duplicate POST.
 *
 * @param {{state?: string, versionId?: string,
 *          items?: Array<{relationships?: {appStoreVersion?: {data?: {id?: string}}}}>}} input
 * @returns {{already: boolean, how: string}}
 */
export function versionIsAlreadySubmissionItem({ state, items, versionId }) {
  if (state === 'READY_FOR_REVIEW')
    return {
      already: true,
      how: 'its state is READY_FOR_REVIEW, which is what sitting in one means',
    };
  const listed = (items ?? []).some(
    (i) => i?.relationships?.appStoreVersion?.data?.id === versionId
  );
  if (listed) return { already: true, how: 'the submission lists it among its items' };
  return { already: false, how: '' };
}

/**
 * The items of a review submission that App Review REJECTED and that must be marked resolved
 * before the submission can be sent again.
 *
 * A REJECTION DOES NOT CLOSE THE SUBMISSION. It stays open as `UNRESOLVED_ISSUES`, its item stays
 * `REJECTED`, and the version goes back to an editable state - so the next release renames the
 * version, attaches its build, writes its notes, and then `PATCH submitted: true` is refused 409
 * "Version is not ready to be submitted yet" however long it waits (four retries over three
 * minutes, 2026-10-12). The App Store Connect button is "Resubmit to App Review"; its API is
 * `resolved: true` on the rejected item. Without this, ONE rejection makes every later stable's iOS
 * arm red, and the production estate - a success dependency on it - stops shipping.
 *
 * Only items of THIS version: an item for anything else (an in-app purchase, another version) is a
 * human's to resolve, and a release script must not declare someone else's rejection answered.
 *
 * @param {{items?: Array<{id?: string, attributes?: {state?: string},
 *          relationships?: {appStoreVersion?: {data?: {id?: string}}}}>, versionId: string}} input
 * @returns {string[]} the ids to mark resolved
 */
export function rejectedItemsOfVersion({ items, versionId }) {
  return (items ?? [])
    .filter(
      (i) =>
        i?.attributes?.state === 'REJECTED' &&
        i?.relationships?.appStoreVersion?.data?.id === versionId &&
        i?.id
    )
    .map((i) => i.id);
}

/**
 * Which App Store version slot should this release use, given EVERY version the app has?
 *
 * WHY THIS EXISTS, AND IT COST A RELEASE. The first version of this script asked Apple *"is there
 * a version called 0.16.0?"* - `filter[versionString]=0.16.0` - and created one when the answer
 * was no. Apple refused with a 409 that says exactly what the real rule is:
 *
 *     POST /v1/appStoreVersions -> 409 The provided entity includes a relationship with an
 *     invalid value: You cannot create a new version of the App in the current state.
 *
 * **An app has ONE non-terminal version slot.** Whether a version named `0.16.0` exists is not the
 * question that decides the POST; whether the slot is OCCUPIED is - and it can be occupied by a
 * version with any other name. The narrow predicate happened to be true and the weaker answer was
 * useless, which is the same defect shape as a gate asking `contains` where the work needs `is`.
 *
 * SO THE DECISION IS MADE FROM THE WHOLE LIST, and the arms are not symmetric:
 *
 *   - the slot holds THIS version, editable        -> use it
 *   - the slot holds THIS version, already gone    -> nothing to do; this is an answer, not an error
 *   - the slot holds ANOTHER version, editable     -> rename it. This is what the App Store Connect
 *                                                    UI does to a prepared-but-unsubmitted version,
 *                                                    and the alternative is a slot nothing can ever
 *                                                    free without a human
 *   - the slot holds ANOTHER version, with Apple   -> REFUSE, naming it and its state. Cancelling a
 *                                                    review is a human decision and must never be
 *                                                    taken by a release script
 *   - the slot is empty                            -> create
 *
 * @param {{versions: Array<{id: string, attributes?: {versionString?: string, appStoreState?: string}}>, versionString: string}} input
 * @returns {{action: 'use', id: string, state: string}
 *          | {action: 'done', why: string}
 *          | {action: 'rename', id: string, from: string, state: string}
 *          | {action: 'blocked', why: string, occupant: string, state: string}
 *          | {action: 'create'}
 *          | {action: 'fail', why: string}}
 */
export function chooseVersionSlot({ versions, versionString }) {
  if (!versionString) return { action: 'fail', why: 'no version string was given' };
  if (!Array.isArray(versions))
    return {
      action: 'fail',
      why: 'the app returned no version list, so the slot state is unknown',
    };

  // A TERMINAL VERSION DOES NOT HOLD THE SLOT. Every past release is `READY_FOR_SALE` and there are
  // as many of those as the app has ever shipped, so they have to be filtered out BEFORE looking
  // for an occupant - counting them as occupants would refuse every release for ever.
  const occupants = versions.filter((v) => {
    const st = v?.attributes?.appStoreState;
    return st && !VERSION_DONE.has(st);
  });

  if (occupants.length === 0) return { action: 'create' };

  // MORE THAN ONE OCCUPANT CONTRADICTS APPLE'S OWN RULE, so it is refused rather than picked from:
  // choosing between them would be a guess about which one a human is working on.
  if (occupants.length > 1) {
    const named = occupants
      .map((v) => `${v?.attributes?.versionString} (${v?.attributes?.appStoreState})`)
      .join(', ');
    return {
      action: 'fail',
      why: `the app has ${occupants.length} non-terminal versions, which Apple is not supposed to allow: ${named}. Refusing to guess which one this release belongs in.`,
    };
  }

  const slot = occupants[0];
  const state = slot?.attributes?.appStoreState;
  const name = slot?.attributes?.versionString;
  const verdict = classifyVersionState(state);

  if (name === versionString) {
    if (verdict.action === 'edit') return { action: 'use', id: slot.id, state };
    if (verdict.action === 'done') return { action: 'done', why: verdict.why };
    return { action: 'fail', why: verdict.why };
  }

  if (verdict.action === 'edit') return { action: 'rename', id: slot.id, from: name, state };

  return {
    action: 'blocked',
    // TYPED, so a reader can tell a review queue (it frees by itself) from a version a human must
    // release - `tools/store-divergence` greens the first and keeps the second red.
    occupant: name,
    state,
    why: `version ${name} occupies the app's only version slot and is ${state}. A release script must not cancel a review or a pending release - decide what happens to ${name} in App Store Connect, then re-run this.`,
  };
}

/**
 * The numeric order of two marketing versions (`1.8.2` against `1.8.10`), or `null` when either is
 * not a plain dotted number. Apple's `versionString` is numeric by its own rule and so is every
 * stable this repository cuts; a missing component reads as 0, so `1.8` equals `1.8.0`.
 *
 * NULL, NOT A GUESS, for anything else: a version this cannot order is one the catch-up cannot
 * prove is older than the one it is about to submit, and `chooseCatchUp` refuses on that.
 *
 * @param {string | undefined} a
 * @param {string | undefined} b
 * @returns {-1 | 0 | 1 | null}
 */
export function compareVersions(a, b) {
  const parse = (v) =>
    typeof v === 'string' && /^\d+(\.\d+)*$/.test(v) ? v.split('.').map(Number) : null;
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * SHOULD THE DAILY CATCH-UP SUBMIT THE LATEST STABLE NOW, given every version the app has?
 *
 * WHY THIS EXISTS (2026-11-25). The `1.8.1` stable's iOS arm found `1.8.0` holding Apple's only
 * version slot in `WAITING_FOR_REVIEW` and deferred - `SlotHeldError`, green, correct. Then `1.8.0`
 * was approved, the slot freed, and NOTHING EVER ASKED AGAIN: the App Store had no `1.8.1` at all,
 * Play had it, iOS users stayed on the old version, and the daily store report went red and only
 * reported. A deferral whose completion waits for a human to notice is a queue nobody drains. The
 * fact that decides it is already durable - the latest stable release says what must ship, and
 * App Store Connect's version list says what is there - so the scheduled `stores` job asks this
 * function every morning and, when it says `submit`, runs the SAME submission the release runs.
 *
 * THE ARMS, in the order they are asked, and the first three never write:
 *
 *   - Apple holds a version NEWER than this one (any state)  -> nothing. The catch-up never
 *     submits an older version than one already there, whatever a release list says.
 *   - this version is itself with Apple or released          -> nothing; the deferral is over.
 *   - this version is itself REJECTED                        -> nothing. Resubmitting the build
 *     App Review refused, unread, is not a decision a clock may take; the store report stays red
 *     with `rejected`, which names that errand. Nor does a clock undo a human's withdrawal of it
 *     (`DEVELOPER_REJECTED`).
 *   - an OLDER version App Review refused holds the slot     -> nothing, for the same reason: the
 *     release renames over it because a release is a new answer; a catch-up has none. A version a
 *     human withdrew (`DEVELOPER_REJECTED`) is no refusal and stays writable.
 *   - another version holds the slot and is with Apple      -> defer (`SlotHeldError`, exit 75).
 *     Never touch a version Apple is reviewing.
 *   - the slot is free, or holds an older editable version   -> submit, through `chooseVersionSlot`
 *     exactly as the release would (create, use, or rename).
 *
 * WHY ONLY THE LATEST STABLE, EVER. The caller passes the newest published stable and no other, so
 * a stale missing stable (`1.8.1` once `1.8.2` is out) is SKIPPED by construction: the newer build
 * carries everything the older one did, and submitting the older first would spend a whole review
 * cycle holding the slot against the version users should actually get. If `1.8.1` is submitted
 * and `1.8.2` follows, `1.8.2`'s release defers on the busy slot and this same function submits it
 * the first morning after `1.8.1` leaves review. The latest stable always wins.
 *
 * @param {{versions: unknown, versionString: string}} input
 * @returns {{action: 'submit', why: string}
 *          | {action: 'nothing', why: string}
 *          | {action: 'defer', why: string}
 *          | {action: 'fail', why: string}}
 */
export function chooseCatchUp({ versions, versionString }) {
  if (!versionString || compareVersions(versionString, versionString) === null)
    return {
      action: 'fail',
      why: `${JSON.stringify(versionString)} is not a stable marketing version`,
    };
  if (!Array.isArray(versions))
    return {
      action: 'fail',
      why: 'the app returned no version list, so what is already with Apple is unknown',
    };

  for (const v of versions) {
    const name = v?.attributes?.versionString;
    const order = compareVersions(name, versionString);
    if (order === null)
      return {
        action: 'fail',
        why: `Apple holds a version named ${JSON.stringify(name)}, which cannot be ordered against ${versionString} - refusing to risk submitting an older version over it`,
      };
    if (order > 0)
      return {
        action: 'nothing',
        why: `Apple already holds ${name} (${v?.attributes?.appStoreState}), newer than ${versionString} - a catch-up never submits an older version`,
      };
  }

  const mine = versions.find((v) => v?.attributes?.versionString === versionString);
  const mineState = mine?.attributes?.appStoreState;
  if (mineState && VERSION_REVIEW_REJECTED.has(mineState))
    return {
      action: 'nothing',
      why: `${versionString} is ${mineState} - App Review refused it, and resubmitting that build unread is a human's decision, not a clock's`,
    };
  if (mineState === 'DEVELOPER_REJECTED')
    return {
      action: 'nothing',
      why: `${versionString} is DEVELOPER_REJECTED - a human withdrew it from review in App Store Connect, and a clock does not undo a human's withdrawal of the very version it would resubmit`,
    };

  // AN OLDER VERSION APP REVIEW REFUSED, STILL IN THE SLOT. The release path renames it - a new
  // release IS the answer to App Review - but the catch-up has no new code to answer with, only the
  // build that may carry the same fault, so the refusal is left for a human to read. A version a
  // human WITHDREW (`DEVELOPER_REJECTED`) is no refusal, and stays writable.
  const refused = versions.find(
    (v) =>
      v?.attributes?.versionString !== versionString &&
      VERSION_REVIEW_REJECTED.has(v?.attributes?.appStoreState)
  );
  if (refused)
    return {
      action: 'nothing',
      why: `the slot holds ${refused.attributes.versionString}, which App Review refused (${refused.attributes.appStoreState}) - writing ${versionString} over it would answer that refusal with no one having read it`,
    };
  // ASKED HERE AND NOT LEFT TO `chooseVersionSlot`, which filters terminal versions out before it
  // looks for this one: a released `1.8.1` would otherwise read as an empty slot and a `create`.
  if (mineState && (VERSION_DONE.has(mineState) || VERSION_IN_REVIEW.has(mineState)))
    return {
      action: 'nothing',
      why: `${versionString} is ${mineState} - it is with Apple or released already`,
    };

  const slot = chooseVersionSlot({ versions, versionString });
  if (slot.action === 'done') return { action: 'nothing', why: `${versionString}: ${slot.why}` };
  if (slot.action === 'blocked') return { action: 'defer', why: slot.why };
  if (slot.action === 'fail') return { action: 'fail', why: slot.why };
  const how =
    slot.action === 'create'
      ? 'the slot is free and no version exists for it'
      : slot.action === 'rename'
        ? `the slot holds ${slot.from} (${slot.state}), still editable`
        : `it exists and is still editable (${slot.state})`;
  return { action: 'submit', why: `${versionString} is not with Apple: ${how}` };
}

/**
 * The release notes for exactly this version.
 *
 * APPLE REQUIRES THEM and refuses the submission without them, so their absence has to be a
 * refusal somewhere. Being refused by Apple at the END of a release - after the bump, the deploy,
 * the Play publish and a twenty-minute macOS build - is the shape this project spends its gates
 * avoiding, which is why `release-preflight.sh` calls this same function through `--check-notes`
 * before anything moves.
 *
 * THE FILE NAMES ITS OWN VERSION, and that is the whole point of the first line. A notes file
 * without one would pass an "is it non-empty" check for ever while describing the release before
 * last, and the store would carry notes for the wrong version - a staleness nothing could detect,
 * because a file cannot be asked when it was last meant. Naming the version makes it impossible
 * instead of reported: the notes either say 0.16.0 or the release does not start.
 *
 * @param {{file: string, version: string}} arg
 * @returns {{ok: true, text: string} | {ok: false, why: string}}
 */
export function readWhatsNew({ file, version }) {
  if (!existsSync(file))
    return {
      ok: false,
      why:
        `${file} does not exist. Apple requires release notes on every version and refuses the ` +
        `submission without them. Write them, first line "version: ${version}".`,
    };

  const raw = readFileSync(file, 'utf8');
  // CRLF-TOLERANT SPLIT, because this file is edited on the workstation, which is Windows: a stray
  // carriage return left on the marker line would otherwise read as a version mismatch against the
  // very version it names, and the message would then compare two strings that look identical.
  const lines = raw.split(/\r?\n/);
  const marker = /^version:\s*(\S+)\s*$/.exec(lines[0] ?? '');
  if (!marker)
    return {
      ok: false,
      why:
        `${file} must open with "version: ${version}" so it cannot silently describe an earlier ` +
        `release; its first line is ${JSON.stringify(lines[0] ?? '')}`,
    };
  if (marker[1] !== version)
    return {
      ok: false,
      why:
        `${file} carries notes for ${marker[1]}, and this release is ${version}. Rewrite them for ` +
        `${version} - the store would otherwise publish the previous version's notes.`,
    };

  const text = lines.slice(1).join('\n').trim();
  if (!text) return { ok: false, why: `${file} names ${version} but carries no notes under it` };
  if (text.length > WHATS_NEW_MAX)
    return {
      ok: false,
      why:
        `${file} holds ${text.length} characters of notes, and the limit is ${WHATS_NEW_MAX} - ` +
        `Google Play's, which is the tightest of the three destinations and is enforced when the ` +
        `edit is validated rather than when it is written (Apple's own limit is ` +
        `${APPLE_WHATS_NEW_MAX}). Shorten them, or the Android arm fails at the store step after a ` +
        `full build.`,
    };
  const named = text.match(PLATFORM_NAMES);
  if (named)
    return {
      ok: false,
      why:
        `${file} names a platform ("${named[0]}"), and the same text reaches the App Store AND ` +
        `Google Play - each store reads the other's name as metadata about a third-party ` +
        `platform. Apple rejected 1.2.1 for exactly this (guideline 2.3.10, 2026-10-12). Say what ` +
        `changed, not where.`,
    };
  return { ok: true, text };
}

/**
 * THE WORDS ONE STORE REFUSES TO READ ABOUT THE OTHER.
 *
 * ONE TEXT, TWO STORES: `store/whats-new.txt` is written once and published to both, so a sentence
 * true of one platform ("plus rapide sur Android") is third-party metadata on the other. App Review
 * rejected the 1.2.1 submission on 2026-10-12 under guideline 2.3.10 for the 1.2.0 notes'
 * "ouvrent la bonne page sur Android", after two earlier stables had passed with the same kind of
 * sentence - so passing review once proves nothing about the next one. Word-bounded and
 * case-insensitive, so "iOS" and "ios" both match and no French word containing one does.
 */
const PLATFORM_NAMES = /\b(android|ios|iphone|ipad|google play|play store|app store)\b/i;

// -------------------------------------------------------------------------------------------------
// The API
// -------------------------------------------------------------------------------------------------

/**
 * Apple's error body as one line, INCLUDING the errors it nests under `meta.associatedErrors`.
 *
 * THE OUTER ERROR IS OFTEN A WRAPPER. On 2026-10-12 `PATCH /v1/reviewSubmissions` answered 409
 * "This resource cannot be reviewed, please check associated errors to see why" - and the reason
 * ("Version is not ready to be submitted yet") was only in `meta.associatedErrors`, which the log
 * did not print. The line a reader acts on was the one being dropped.
 *
 * @param {any} json the parsed body, or null when Apple answered something that is not JSON
 * @returns {string | null} null when the body carries no `errors`, so the caller prints the raw text
 */
export function describeAppleErrors(json) {
  if (!Array.isArray(json?.errors)) return null;
  const one = (e) => `${e?.title}: ${e?.detail ?? ''}`;
  return json.errors
    .map((e) => {
      const nested = Object.entries(e?.meta?.associatedErrors ?? {}).flatMap(([path, list]) =>
        (Array.isArray(list) ? list : []).map((a) => `${path}: ${one(a)}`)
      );
      return nested.length ? `${one(e)} [associated: ${nested.join(' ; ')}]` : one(e);
    })
    .join(' | ');
}

/**
 * A REFUSAL FROM APPLE, CLASSIFIED AT THE THROW.
 *
 * *Never branch on an error MESSAGE.* A caller that needs to tell "Apple refused this duplicate"
 * from "Apple refused this request" was, until this existed, obliged to match Apple's prose out of
 * an `Error.message` - a distinction carried in a string, which is the distinction exactly one call
 * site makes and the next one gets wrong. The status is the fact, so it is carried as one.
 *
 * `status` is `0` for a request that never got a response at all, the same spelling `shouldRetry`
 * uses, so the two agree about what "Apple did not answer" means.
 */
export class ApiError extends Error {
  /** @param {{method: string, path: string, status: number, detail: string, attempts: number}} it */
  constructor({ method, path, status, detail, attempts }) {
    const tried = attempts > 1 ? ` after ${attempts} attempts` : '';
    super(`${method} ${path} -> ${status || 'no response'}${tried} ${detail}`);
    this.name = 'ApiError';
    this.method = method;
    this.path = path;
    this.status = status;
    this.detail = detail;
    this.attempts = attempts;
  }
}

/**
 * A TOKEN IS MINTED PER REQUEST, not once per run: Apple caps one at 20 minutes and the build and
 * store-media waits poll for longer, so a token minted at the start would turn their last polls
 * into flat 401s. Signing is microseconds; the run's length is then bounded by its waits alone.
 *
 * @type {(mint: () => string) => (method: string, path: string, body?: unknown,
 *   opts?: {appleRefusesDuplicate?: boolean}) => Promise<any>}
 */
export const client =
  (mint) =>
  async (method, path, body, opts = {}) => {
    const { appleRefusesDuplicate = false } = opts;
    for (let attempt = 1; ; attempt++) {
      /** @type {Response} */
      let res;
      try {
        res = await fetch(`${API}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${mint()}`,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
      } catch (e) {
        // No response at all. `status: 0` is how the policy above spells that.
        if (attempt < API_ATTEMPTS && shouldRetry(method, 0, appleRefusesDuplicate)) {
          const wait = API_RETRY_BASE_MS * attempt;
          log(`  ${method} ${path} did not reach Apple (${e}) - retrying in ${wait / 1000}s`);
          await sleep(wait);
          continue;
        }
        throw new ApiError({ method, path, status: 0, detail: String(e), attempts: attempt });
      }

      if (res.status === 204) return null;
      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        // Apple answers HTML for some gateway errors; the status and the body are what a reader needs.
      }
      if (res.ok) return json;

      // THE ERROR DETAIL IS THE WHOLE VALUE OF THIS BRANCH. Apple's errors say exactly what is wrong
      // ("You must provide a value for 'whatsNew'"), and a bare status turns that into a guess.
      const detail = describeAppleErrors(json) ?? text.slice(0, 400);

      if (attempt < API_ATTEMPTS && shouldRetry(method, res.status, appleRefusesDuplicate)) {
        const wait = API_RETRY_BASE_MS * attempt;
        log(
          `  ${method} ${path} -> ${res.status} (Apple did not answer) - attempt ${attempt} of ` +
            `${API_ATTEMPTS}, retrying in ${wait / 1000}s: ${detail}`
        );
        await sleep(wait);
        continue;
      }

      // The attempt count is part of the message: "500 once" and "500 four times, a minute apart"
      // are different findings, and only one of them is worth reporting to Apple.
      throw new ApiError({ method, path, status: res.status, detail, attempts: attempt });
    }
  };

const log = (msg) => process.stdout.write(`${msg}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * EVERY PAGE of a list, following Apple's `links.next` until it stops.
 *
 * The version list is where "never submit an older version than one Apple has" and "who holds the
 * slot" are decided, and `limit=50` is a page, not a promise: an app with more versions than that
 * would answer both questions from a truncated list, silently. So a guard is only as good as the
 * completeness of what it reads, and this makes it complete. `links.next` is absolute; the client
 * takes a path, so the API origin is stripped - and a `next` on any other origin is refused rather
 * than followed with our token.
 *
 * @param {(m: string, p: string) => Promise<any>} api
 * @param {string} path the first page
 * @returns {Promise<any[] | null>} null when a page answered without a `data` list: "Apple said
 *   nothing" is not "Apple has no versions", and every reader treats it as unknown
 */
export async function listAll(api, path) {
  const rows = [];
  let next = path;
  for (let page = 1; next; page++) {
    if (page > 100) throw new Error(`${path} still had a next page after 100 pages`);
    const res = await api('GET', next);
    if (!Array.isArray(res?.data)) return null;
    rows.push(...res.data);
    const link = res?.links?.next;
    if (!link) break;
    if (!link.startsWith(`${API}/`))
      throw new Error(`Apple's next page points off ${API}: ${link} - refusing to follow it`);
    next = link.slice(API.length);
  }
  return rows;
}

/**
 * PUT THE VERSION IN THE SUBMISSION, AND SURVIVE NOT KNOWING WHETHER THE LAST ATTEMPT DID.
 *
 * THE CASE. `v0.18.10` got `POST /v1/reviewSubmissionItems -> 500 An unexpected error occurred on
 * the server side` - Apple failing to answer, one call further along the chain than `v0.16.1`'s.
 * The build was in TestFlight, the version created, the notes written; the job went red on the
 * server's own fault, and because the production estate is a SUCCESS dependency on the store arms,
 * the web did not ship either. A release lost to a 500 that said nothing about our request.
 *
 * WHY THE RETRY IS SAFE HERE AND NOT ON THE SUBMISSION ITSELF, in one sentence: Apple enforces
 * uniqueness on (submission, version) and refuses a second item with a 409, so the worst a repeat
 * can do is be TOLD the work is already done - where a repeated `POST /v1/reviewSubmissions` would
 * quietly leave the app with two open submissions. That is what `appleRefusesDuplicate` declares,
 * and it is declared here because this is the only place that knows which resource is being written.
 *
 * AND THE 409 IS NOT TAKEN ON ITS WORD. Apple saying "already added" is prose, and *a claim is not
 * evidence*: the items list is the direct question, and it is asked before the refusal is allowed to
 * count as success. If the list does not in fact carry the version, the original error is rethrown
 * untouched - a 409 for some OTHER reason must never be laundered into a green submission, which is
 * the exact failure class this file has already paid for twice.
 *
 * @param {(m: string, p: string, b?: unknown, o?: {appleRefusesDuplicate?: boolean}) => Promise<any>} api
 * @param {string} submissionId
 * @param {string} versionId
 */
async function addVersionToSubmission(api, submissionId, versionId) {
  try {
    await api(
      'POST',
      '/v1/reviewSubmissionItems',
      {
        data: {
          type: 'reviewSubmissionItems',
          relationships: {
            reviewSubmission: { data: { type: 'reviewSubmissions', id: submissionId } },
            appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } },
          },
        },
      },
      { appleRefusesDuplicate: true }
    );
    log('  added the version to the submission');
    return;
  } catch (e) {
    if (!(e instanceof ApiError) || e.status !== 409) throw e;
    log(`  the add was refused as a duplicate - asking the submission what it actually holds`);
    const after = await api(
      'GET',
      `/v1/reviewSubmissions/${submissionId}/items?include=appStoreVersion&limit=50`
    );
    const listed = versionIsAlreadySubmissionItem({ items: after?.data, versionId });
    if (!listed.already) throw e;
    log(`  the version is in the submission - ${listed.how}`);
  }
}

/**
 * The notes file AS A STABLE'S OWN TREE HOLDS IT, copied to a temporary file whose path is
 * returned. The daily catch-up submits a stable whose release ran days ago, from a checkout of
 * `main`, whose notes file already names the next version. Reading it here rather than with
 * `git show` in the workflow keeps this file the only one that names the path in code
 * (`release-chain.test.sh` asserts it); the rule that judges the text is still `readWhatsNew`.
 *
 * @param {string} ref a tag or commit the checkout has fetched
 * @returns {string} the path of the extracted copy
 */
export function notesFromRef(ref) {
  const out = Bun.spawnSync(['git', 'show', `${ref}:store/whats-new.txt`]);
  if (out.exitCode !== 0)
    throw new Error(`git show ${ref}:store/whats-new.txt failed: ${out.stderr.toString().trim()}`);
  const path = join(tmpdir(), `whats-new-${process.pid}.txt`);
  writeFileSync(path, out.stdout);
  log(`  release notes taken from ${ref}, not from the checkout`);
  return path;
}

async function main() {
  const need = (name) => {
    const v = process.env[name];
    if (!v) throw new Error(`${name} is not set`);
    return v;
  };

  // ONE IMPLEMENTATION OF THE NOTES RULE, called from two places. `release-preflight.sh` runs this
  // mode before the bump, on the cheap ubuntu runner, so a missing or stale notes file refuses the
  // release in seconds instead of at the end of a twenty-minute macOS build. Re-stating the rule in
  // bash would be a second opinion about what valid notes are, and the two would drift.
  if (process.argv.includes('--check-notes')) {
    const version = need('MARKETING_VERSION');
    const file = process.env.WHATS_NEW_FILE || 'store/whats-new.txt';
    const verdict = readWhatsNew({ file, version });
    if (!verdict.ok) {
      // PLAINLY, and not through the catch below: that one prefixes "App Store submission failed",
      // which is not what happened - nothing has been submitted, and the preflight reprints this
      // line verbatim as its own refusal.
      process.stderr.write(`${verdict.why}\n`);
      process.exit(1);
    }
    log(`${file} carries ${verdict.text.length} characters of notes for ${version}`);
    return;
  }

  // THE SAME NOTES, FOR THE OTHER TWO DESTINATIONS. Google Play and the GitHub release need the
  // TEXT, and the alternative was each of them re-parsing `store/whats-new.txt` in bash - three
  // opinions about what the notes are, drifting the day the format changes. This mode prints the
  // body on stdout and NOTHING else, so a shell can capture it, and it refuses on exactly the same
  // verdict as `--check-notes`: a caller cannot get text this rejects.
  if (process.argv.includes('--print-notes')) {
    const version = need('MARKETING_VERSION');
    const file = process.env.WHATS_NEW_FILE || 'store/whats-new.txt';
    const verdict = readWhatsNew({ file, version });
    if (!verdict.ok) {
      process.stderr.write(`${verdict.why}\n`);
      process.exit(1);
    }
    process.stdout.write(verdict.text);
    return;
  }

  const keyId = need('ASC_KEY_ID');
  const issuerId = need('ASC_ISSUER_ID');
  const privateKey = Buffer.from(need('ASC_API_KEY_P8'), 'base64').toString('utf8');
  const catchUp = process.argv.includes('--catch-up');

  const result = await submitToAppStore({
    api: client(() => mintToken({ keyId, issuerId, privateKey })),
    bundleId: need('APP_BUNDLE_ID'),
    versionString: need('MARKETING_VERSION'),
    buildNumber: need('BUILD_NUMBER'),
    whatsNewFile: process.env.WHATS_NEW_REF
      ? notesFromRef(process.env.WHATS_NEW_REF)
      : process.env.WHATS_NEW_FILE || 'store/whats-new.txt',
    dryRun: process.env.DRY_RUN === '1',
    catchUp,
  });

  // THE CATCH-UP REPORTS WHAT IT DID, in the run's summary, because "exit 0" is three different
  // mornings - submitted, nothing owed, a dry run - and a reader of `gh run view` must not have to
  // open the log to learn which. The release path has its own summary in `ios.yml`.
  if (catchUp && process.env.GITHUB_STEP_SUMMARY) {
    const { appendFileSync } = await import('node:fs');
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### App Store catch-up: \`${result.outcome}\`\n\n${result.why}\n\n`
    );
  }
}

/**
 * THE SUBMISSION ITSELF, for the release and for the daily catch-up - ONE implementation.
 *
 * `api` is injected rather than built here so `submit.test.mjs` can run the whole chain against an
 * in-memory App Store and assert WHICH WRITES HAPPEN in each catch-up case. That fake proves the
 * decisions and their wiring, never Apple's behaviour - the README says which half is which.
 *
 * `catchUp` is the scheduled path (`scheduled.yml`, job `stores`): `chooseCatchUp` decides first,
 * from the whole version list, whether anything is owed at all; and the build is NOT waited for,
 * because a catch-up only ever runs after the release that uploaded it has ended - an absent build
 * then is a finding, not a delay.
 *
 * @param {{api: (m: string, p: string, b?: unknown, o?: {appleRefusesDuplicate?: boolean}) => Promise<any>,
 *          bundleId: string, versionString: string, buildNumber: string, whatsNewFile?: string,
 *          dryRun?: boolean, catchUp?: boolean, pollMs?: number}} input
 * @returns {Promise<{outcome: 'submitted' | 'nothing' | 'dry-run', why: string}>} a held slot
 *   throws `SlotHeldError` instead, so it leaves through `EXIT_SLOT_HELD` on both paths.
 */
export async function submitToAppStore({
  api,
  bundleId,
  versionString,
  buildNumber,
  whatsNewFile = 'store/whats-new.txt',
  dryRun = false,
  catchUp = false,
  pollMs = 60_000,
}) {
  log(
    `App Store ${catchUp ? 'catch-up' : 'submission'} - ${bundleId} ${versionString} (build ${buildNumber})${dryRun ? ' [DRY RUN]' : ''}`
  );

  // -- the app ------------------------------------------------------------------------------------
  const apps = await api(
    'GET',
    `/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=1`
  );
  const app = apps?.data?.[0];
  if (!app) throw new Error(`no app with bundle id ${bundleId} is visible to this API key`);
  log(`  app ${app.id} - ${app.attributes?.name ?? '(unnamed)'}`);

  // -- the catch-up's own question, asked BEFORE anything else is read ----------------------------
  // So a morning with nothing owed (the usual one) needs neither the notes nor the build, and its
  // answer is the decision's sentence rather than a side effect of some later step.
  if (catchUp) {
    const listed = await listAll(
      api,
      `/v1/apps/${app.id}/appStoreVersions?filter[platform]=${PLATFORM}&limit=50`
    );
    const decision = chooseCatchUp({ versions: listed, versionString });
    log(`  catch-up decision: ${decision.action} - ${decision.why}`);
    if (decision.action === 'nothing') return { outcome: 'nothing', why: decision.why };
    if (decision.action === 'defer') throw new SlotHeldError(decision.why);
    if (decision.action === 'fail') throw new Error(decision.why);
  }

  const notes = readWhatsNew({ file: whatsNewFile, version: versionString });
  if (!notes.ok) throw new Error(notes.why);
  log(`  release notes: ${notes.text.length} characters from ${whatsNewFile}`);

  // -- the build ----------------------------------------------------------------------------------
  // A FRESH UPLOAD IS NOT USABLE IMMEDIATELY. Apple processes it for minutes, and the build does
  // not even APPEAR in the list for the first few of them - so an absent build is a reason to wait,
  // exactly like `PROCESSING`, and only a state Apple has published is a reason to stop.
  const deadline = Date.now() + 45 * 60 * 1000;
  let build = null;
  for (let attempt = 1; ; attempt++) {
    const builds = await api(
      'GET',
      `/v1/builds?filter[app]=${app.id}&filter[version]=${encodeURIComponent(buildNumber)}&limit=1`
    );
    const found = builds?.data?.[0];
    const verdict = found
      ? classifyBuildState(found.attributes?.processingState)
      : { action: 'wait' };

    if (verdict.action === 'use') {
      build = found;
      log(`  build ${found.id} is ${BUILD_READY}`);
      break;
    }
    if (verdict.action === 'fail') throw new Error(verdict.why);
    // THE CATCH-UP DOES NOT WAIT: it runs only once the release that uploaded this build has ended,
    // so a build that is absent or still processing then is a finding about that release.
    if (catchUp)
      throw new Error(
        `build ${buildNumber} is not ${BUILD_READY} in App Store Connect` +
          `${found ? ` (${found.attributes?.processingState})` : ' (it does not exist)'} - ` +
          `the catch-up submits only a build its release already uploaded; read that release's iOS job`
      );
    if (Date.now() > deadline)
      throw new Error(
        `build ${buildNumber} was still not ${BUILD_READY} after 45 minutes` +
          `${found ? ` (${found.attributes?.processingState})` : ' (it never appeared)'}`
      );
    log(`  waiting for build ${buildNumber} to finish processing (attempt ${attempt})`);
    await sleep(pollMs);
  }

  // -- the version --------------------------------------------------------------------------------
  // EVERY VERSION, NOT THE ONE THIS RELEASE IS CALLED. An app has a single non-terminal version
  // slot; asking `filter[versionString]=0.16.0` answers a narrower question than the POST needs and
  // is how `v0.16.0` earned a 409 saying so. `chooseVersionSlot` carries the whole list.
  const all = await listAll(
    api,
    `/v1/apps/${app.id}/appStoreVersions?filter[platform]=${PLATFORM}&limit=50`
  );
  const slot = chooseVersionSlot({ versions: all, versionString });

  for (const v of all ?? []) {
    const st = v?.attributes?.appStoreState;
    if (st && !VERSION_DONE.has(st)) log(`  version slot: ${v?.attributes?.versionString} (${st})`);
  }

  if (slot.action === 'done') {
    log(`  version ${versionString} needs nothing: ${slot.why}`);
    log('done.');
    return { outcome: 'nothing', why: `${versionString}: ${slot.why}` };
  }
  if (slot.action === 'fail') throw new Error(slot.why);
  // NOT AN ERROR, AND NOT AN exit 1: the slot is held by a version that is with Apple, which is the
  // expected outcome of releasing faster than Apple reviews. See `SlotHeldError`.
  if (slot.action === 'blocked') throw new SlotHeldError(slot.why);

  let version = null;

  // THE STATE THE SLOT WAS FOUND IN IS CARRIED FORWARD, because it answers a question asked much
  // further down: whether this version is already an item of a review submission. It stays
  // `undefined` for a version this run creates, which cannot be in one.
  let slotState;

  if (slot.action === 'use') {
    version = { id: slot.id };
    slotState = slot.state;
    log(`  version ${versionString} exists and is editable (${slot.state})`);
  } else if (slot.action === 'rename') {
    if (dryRun) {
      log(`  [dry run] would rename version ${slot.from} to ${versionString}`);
      return {
        outcome: 'dry-run',
        why: `would rename ${slot.from} to ${versionString} and submit it`,
      };
    }
    // THE PREPARED-BUT-UNSUBMITTED SLOT IS THE ONE THIS RELEASE WANTS. Renaming it is what the App
    // Store Connect UI does, and it is the only way to reach a slot a previous attempt left behind
    // without asking a human to clear it by hand every time.
    await api('PATCH', `/v1/appStoreVersions/${slot.id}`, {
      data: { type: 'appStoreVersions', id: slot.id, attributes: { versionString } },
    });
    version = { id: slot.id };
    // A RENAME DOES NOT DETACH A VERSION FROM ITS SUBMISSION, so the state it was found in still
    // describes it. Losing this is precisely what sent a duplicate item POST on 2026-09-04.
    slotState = slot.state;
    log(`  renamed the editable version ${slot.from} (${slot.state}) to ${versionString}`);
  } else {
    if (dryRun) {
      log(`  [dry run] would create version ${versionString}`);
      return { outcome: 'dry-run', why: `would create ${versionString} and submit it` };
    }
    const created = await api('POST', '/v1/appStoreVersions', {
      data: {
        type: 'appStoreVersions',
        attributes: { platform: PLATFORM, versionString },
        relationships: { app: { data: { type: 'apps', id: app.id } } },
      },
    });
    version = created.data;
    log(`  created version ${versionString} (${version.id})`);
  }

  if (dryRun) {
    log('  [dry run] would attach the build, write the release notes and submit for review');
    return {
      outcome: 'dry-run',
      why: `would attach build ${buildNumber} to ${versionString}, write its notes and submit it`,
    };
  }

  // -- attach the build ---------------------------------------------------------------------------
  await api('PATCH', `/v1/appStoreVersions/${version.id}/relationships/build`, {
    data: { type: 'builds', id: build.id },
  });
  log(`  attached build ${buildNumber} to version ${versionString}`);

  // -- the release notes, in every locale the version has -----------------------------------------
  // WRITTEN TO EVERY LOCALIZATION, not just one. Apple requires the field per locale, and a version
  // whose second language is empty is refused with an error naming that locale and nothing else.
  {
    const locs = await api(
      'GET',
      `/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations?limit=50`
    );
    for (const loc of locs?.data ?? []) {
      await api('PATCH', `/v1/appStoreVersionLocalizations/${loc.id}`, {
        data: {
          type: 'appStoreVersionLocalizations',
          id: loc.id,
          attributes: { whatsNew: notes.text },
        },
      });
      log(`  release notes written for ${loc.attributes?.locale}`);
    }
  }

  // -- the store media must be processed -----------------------------------------------------------
  // Read, not assumed: a screenshot uploaded shortly before the release is still being rendered,
  // and the submission below would be refused for it (`classifyAssetStates`). The same bounded
  // wait as the build's, on the state Apple reports, and a refusal for anything that cannot finish.
  {
    const assetDeadline = Date.now() + 30 * 60_000;
    for (let attempt = 1; ; attempt++) {
      const assets = [];
      const locs = await api(
        'GET',
        `/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations?limit=50`
      );
      for (const loc of locs?.data ?? []) {
        for (const [sets, kind] of [
          ['appScreenshotSets', 'appScreenshots'],
          ['appPreviewSets', 'appPreviews'],
        ]) {
          // The set, then its members, each through its own documented relationship - no
          // `include` whose per-relationship limit would silently truncate a full set.
          const setList = await api(
            'GET',
            `/v1/appStoreVersionLocalizations/${loc.id}/${sets}?limit=50`
          );
          for (const set of setList?.data ?? []) {
            const members = await api('GET', `/v1/${sets}/${set.id}/${kind}?limit=50`);
            for (const a of members?.data ?? []) {
              assets.push({
                name: `${loc.attributes?.locale}/${a.attributes?.fileName ?? a.id}`,
                state: (a.attributes?.videoDeliveryState ?? a.attributes?.assetDeliveryState)
                  ?.state,
              });
            }
          }
        }
      }
      const verdict = classifyAssetStates(assets);
      if (verdict.action === 'use') {
        log(`  ${assets.length} store asset(s) processed`);
        break;
      }
      if (verdict.action === 'fail') throw new Error(verdict.why);
      // NOR DOES IT WAIT FOR MEDIA, and that is what bounds its write window: with no wait anywhere,
      // a catch-up's writes are a handful of requests (seconds; minutes at the retry ceiling), far
      // below the twenty-plus minutes any stable needs from publication to its own submit. The
      // version it wrote is still editable, so tomorrow's catch-up resumes it.
      if (catchUp)
        throw new Error(
          `${verdict.pending} store asset(s) are still processing - the catch-up does not wait for media; tomorrow resumes this version`
        );
      if (Date.now() > assetDeadline)
        throw new Error(`${verdict.pending} store asset(s) still processing after 30 minutes`);
      log(
        `  waiting for ${verdict.pending} store asset(s) to finish processing (attempt ${attempt})`
      );
      await sleep(pollMs);
    }
  }

  // -- submit -------------------------------------------------------------------------------------
  // THE MODERN FLOW, AND THE OLD ONE IS A TRAP. `POST /v1/appStoreVersionSubmissions` still exists
  // and still half-works, but Apple's review submissions replaced it: a submission is a container
  // that carries ITEMS, so one submission can hold the version, an in-app purchase and a price
  // change together. Using the old endpoint submits the version alone and leaves anything else the
  // release needed sitting unsubmitted, with no error.
  const open = await api(
    'GET',
    `/v1/reviewSubmissions?filter[app]=${app.id}&filter[state]=READY_FOR_REVIEW,UNRESOLVED_ISSUES&limit=1`
  );
  let submission = open?.data?.[0];
  if (submission) {
    log(`  reusing the open review submission ${submission.id} (${submission.attributes?.state})`);
  } else {
    const created = await api('POST', '/v1/reviewSubmissions', {
      data: {
        type: 'reviewSubmissions',
        attributes: { platform: PLATFORM },
        relationships: { app: { data: { type: 'apps', id: app.id } } },
      },
    });
    submission = created.data;
    log(`  created review submission ${submission.id}`);
  }

  // Adding an item that is already in the submission is an error, not a no-op, so ask first - and
  // `include=appStoreVersion` is what makes the answer readable. Without it the collection carries
  // no `data` linkage for that relationship, every comparison reads `undefined`, and the check
  // answers "no" for a version that is plainly there.
  const items = await api(
    'GET',
    `/v1/reviewSubmissions/${submission.id}/items?include=appStoreVersion&limit=50`
  );
  const seen = versionIsAlreadySubmissionItem({
    state: slotState,
    items: items?.data,
    versionId: version.id,
  });
  if (seen.already) {
    log(`  the version is already an item of this submission - ${seen.how}`);
  } else {
    await addVersionToSubmission(api, submission.id, version.id);
  }

  // A SUBMISSION APP REVIEW SENT BACK is resent only once its rejected item is marked resolved -
  // see `rejectedItemsOfVersion`. The list read above is still current: nothing since touched it.
  for (const itemId of rejectedItemsOfVersion({ items: items?.data, versionId: version.id })) {
    await api('PATCH', `/v1/reviewSubmissionItems/${itemId}`, {
      data: { type: 'reviewSubmissionItems', id: itemId, attributes: { resolved: true } },
    });
    log(`  marked the rejected item ${itemId} resolved - this release is the answer to App Review`);
  }

  await api('PATCH', `/v1/reviewSubmissions/${submission.id}`, {
    data: { type: 'reviewSubmissions', id: submission.id, attributes: { submitted: true } },
  });
  log(`  submitted ${versionString} for review`);
  log('done.');
  return {
    outcome: 'submitted',
    why: `${versionString} (build ${buildNumber}) was submitted for review`,
  };
}

// Only when run, so the decisions above can be imported by the test without reaching Apple.
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('submit.mjs')) {
  main().catch((e) => {
    const { code, line } = exitFor(e);
    process.stderr.write(`${line}\n`);
    process.exit(code);
  });
}
