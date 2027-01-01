/**
 * Continuous observation of a client while a check runs: console, page errors, HTTP, WebSocket.
 *
 * WHY THIS IS PART OF EVERY CHECK, not a debugging aid. A check that only asserts its own outcome
 * answers "did the message arrive", never "did it arrive for the right reasons". A pass sitting on
 * top of a swallowed exception, a 4xx nobody reads, a request that should not have been made or a
 * silent ACK is worth nothing - WP-LOSS-1 is precisely a green-looking path with a dropped message
 * underneath it. So every runner attaches this, and reports the noise next to the verdict.
 *
 * Anything not on the expected list is surfaced verbatim rather than summarised: the whole point is
 * to see what was not predicted.
 */
import { evaluate } from './cdp.mjs';
import {
  TAURI_ORIGINS,
  contextOrigins,
  isForeignOrigin,
  originOfConsoleEvent,
  originOfUrl,
} from './consoleorigin.mjs';
import {
  configuredEstate,
  describe as describeDeploy,
  estateWindow,
  readEstateBuild,
} from './deploy.mjs';
import { DEV_SITE } from './estate-target.mjs';
import { fromWebKit, isWebKitAgent } from './webkit-console.mjs';

/**
 * A console line without the stamp the app writes in front of it.
 *
 * THE ONE PLACE THIS SPELLING LIVES, and it used to be four. Every list in this file is `^`-anchored
 * against the sentence, so a stamp the reader does not recognise is not a cosmetic miss: it leaves
 * the bracket at position 0 and EVERY anchored rule stops matching at once. That happened. #742
 * (2026-09-16) gave the console a millisecond field - `[14:11:08.520]` where the reader knew only
 * `[14:11:08]` - and for five days BENIGN, NOTABLE, SEVERE and STATE_CHANGE were dead against every
 * line the app stamps. Nothing was hidden, because an unclassified line still breaks `clean`; what
 * died was the bar itself, every browser client reporting a hundred lines of ordinary narration as
 * dirt. The same shape as #905, and found the same way: a rig that stopped agreeing with the app and
 * said nothing.
 *
 * The fraction is OPTIONAL rather than required, because both spellings are in flight - a client on
 * an older build stamps without one - and a reader that insists on the newer format would have the
 * identical defect pointing backwards.
 *
 * `classify-selftest.mjs` runs every fixture twice, bare and stamped, and requires the same
 * classification of both: that is the property this function exists to hold, and asserting it is
 * what turns the next stamp change into a red gate instead of five silent days.
 */
export const stripStamp = (text) =>
  String(text)
    .replace(/^\[\d\d:\d\d:\d\d(?:\.\d+)?\]\s*/, '')
    .replace(/^\[\d{4}-\d\d-\d\dT[\d:.]+Z\]\s*/, '');

/** Console text that is normal traffic on this app and carries no signal on its own. */
const BENIGN = [
  /^\[API\] (→|←)/,
  /^\[WS (RCV|SND)\]/,
  /^\[QUEUE\] (Drain (start|complete)|Processing message|messageCallback)/,
  // THE DRAIN'S RE-ENTRANCY GUARD, benign and load-bearing: a WebSocket frame arriving while a
  // drain runs is routine, and this refusal is what keeps ONE drain open at a time - which is
  // what keeps `beginBulkIngest`/`endBulkIngest` paired. The unpaired close is `severe` below;
  // this is the mechanism that makes it unreachable.
  /^\[QUEUE\] Drain already running - skipped$/,
  // The barrier waiting out ANOTHER group's catch-up (2026-08-16). Benign by construction - it is
  // the barrier doing exactly its job - and added here deliberately rather than left to surface as
  // unexplained, because it replaces a refusal that WAS a defect and the two must not be confused.
  // It stays visible in the capture: only the `unexplained` bucket is what this list empties.
  /^\[QUEUE\] mailbox barrier for ".*" waited \d+ms behind/,
  /^\[OUTBOX\] (Queued|Flushing|[0-9a-f]{8}… sent)/,
  // GRAINE, ON EVERY COMMUNITY AND EVERY PRIVATE SALON THE CLIENT OPENS (2026-08-20). Three
  // routine lines, all of which fire on a perfectly healthy client and all of which landed in
  // `unexplained`, so the first COMM check to touch a private salon reported dirt on a run where
  // nothing was wrong.
  //
  // The reconciliation reporting NOTHING TO REMOVE is the whole mechanism working: it compares the
  // group's tree against the scope's roster on every open and says so. Its SIBLING - the line that
  // says members are being removed - is deliberately NOT matched here: that one means a departure
  // is being enforced, which is a finding in any check that was not about a departure.
  //
  // THIS COMMENT USED TO SAY THE SIBLING WAS CAUGHT BY THE `re-?add|epoch` RULE IN NOTABLE. It was
  // not, and COMM-3 proved it on 2026-08-20 by making a real member leave: the line reads
  // "N member(s) left but still hold a leaf - removing", which contains none of those words, so the
  // single loudest signal Graine emits was landing in `unexplained`. A rule that claims another rule
  // covers something has to be checked against the text, not against the intent - the sibling now
  // has its own entry in NOTABLE, named.
  // `(the revocation answer of an unchanged tree reused)`: the same answer, not recomputed for a tree
  // that has not moved (`rosterReconcile.ts`) - still nothing to remove, and the only suffix allowed.
  /^\[GRAINE\] .+ distribution group agrees with its roster - \d+ leaf\/leaves, nobody to remove(?: \(the revocation answer of an unchanged tree reused\))?$/,
  // The FIRST device into a salon's group initialises it - exactly once per salon, by construction,
  // and every COMM check that creates a private salon produces it.
  /^\[GRAINE\] no base published for .+ - creating group [0-9a-f]{8}\.\.\.$/,
  // THE SINGLE-FLIGHT JOIN GUARD, and the same shape as the drain's re-entrancy guard above: benign,
  // load-bearing, and classified here deliberately rather than left to surface as unexplained,
  // because it REPLACED a defect and the two must not be confused. Three call sites reach
  // `ensureDistributionGroupFor` for one salon and two of them fire on a single gesture, so the
  // second caller awaiting the first is the mechanism working - the alternative, measured on
  // production during COMM-22 on 2026-08-21, was two calls publishing epoch 0 for the same group a
  // second apart and the second one then reading its own half-built tree as an eviction.
  //
  // It is BENIGN AND NOT FORGIVEN PER ROW because there is no check for which it would be a finding:
  // it says two callers wanted one postcondition, which is true of every open of every private
  // salon. It stays in the capture, and its RATE is the thing worth reading - a scope emitting it
  // many times over is callers multiplying, not a guard failing.
  //
  // BOTH SCOPE SHAPES ARE SPELLED OUT, because `scopeLabel` writes two - `community <8 hex>` for a
  // workspace and `salon <8 hex> of <8 hex>` for a private channel - and a pattern covering only the
  // one this campaign happened to see first would leave the other in `unexplained` on the run that
  // finally produced it. Spelled out rather than `.+` for the reason every rule here is: a
  // permissive middle silences the next sentence to appear in that position.
  /^\[GRAINE\] (?:community [0-9a-f]{8}|salon [0-9a-f]{8} of [0-9a-f]{8}): a join is already in flight for this scope - awaiting it$/,
  // A SEED ARRIVING, which is what every salon with two people in it does on every message. It was
  // landing in `unexplained` on runs where nothing was wrong, and a verdict that is PASS-DIRTY for a
  // healthy salon is a verdict nobody reads twice.
  //
  // IT IS CLASSIFIED HERE AND STILL ASSERTED THERE. This line arriving on a device that should NOT
  // be in a salon is the loudest possible statement of the defect COMM-8/9 exist for - so those
  // rows must assert its ABSENCE on the excluded client by name, rather than lean on `clean` to
  // notice it. A global classification cannot make that distinction: the same text is routine on a
  // member and damning on a non-member, and only the check knows which one it is looking at.
  /^\[GRAINE\] seed \S+ from \S+ for channel [0-9a-f]{8}$/,
  // The app narrating a community or channel the CHECK itself just created. Routine, and it is
  // the COMM phase's own vocabulary - every check in it creates something.
  /^(Channel|Community) created: /,
  // AND THE SAME VOCABULARY FOR DESTRUCTION, which COMM-16 needed and nothing had classified: five
  // lines, all of them the app reporting an operation the check asked for, and each one the LAST
  // thing that will ever name what it removes. `Channel deleted.` became literally true on
  // 2026-08-20 - it announced an archive until then, which is the defect that row found.
  //
  // The three `[GRAINE]` lines are the client releasing what it held: the distribution groups it
  // has left, the community's seeds dropped, and - on a community with one member - the
  // reconciliation reporting that there was nobody to ask rather than that asking failed. Their
  // ABSENCE would be the finding: a client that deletes a community and says nothing about its
  // seeds is a client still holding them.
  /^(Channel|Community) deleted\.$/,
  /^\[GRAINE\] left \d+ distribution group\(s\) of community /,
  /^\[GRAINE\] community \S+ forgotten - \d+ seed\(s\)/,
  // WIDENED 2026-08-25, and the reason is a rule of this repo: the PRODUCT re-worded this line when
  // `e96bfa12` taught the repair path to ask another device of the same user, so the rule stopped
  // matching the sentence it was written for and a benign line landed in `unexplained` on COMM-18's
  // fifth run. A classifier keyed on prose is keyed on something the product may edit; the mitigation
  // is that every spelling this list depends on is pinned in `classify-selftest.mjs`.
  //
  // MATCHED AS THE PRODUCT SPELLS IT TODAY, not as a pattern tolerant of both. The old wording no
  // longer exists in the source, so accepting it would be tolerance for a line only a STALE BUNDLE
  // can produce - and on this campaign a stale bundle unproves every verdict a run takes, so it must
  // surface as `unexplained` rather than be forgiven.
  /^\[GRAINE\] community \S+ has no other member and no other device of ours to ask for history/,
  // AND WHAT A JOIN CORRECTLY SAYS, which COMM-2 needed. Three lines, one per layer, all on the
  // path of somebody accepting an invitation:
  //
  //  - the app naming the channel the joiner landed in;
  //  - Graine asking an existing member for the community's past. This is the ONLY way a newcomer
  //    can read anything written before they arrived - the server holds no seed - so its absence
  //    would mean `historyVisibility: shared` silently delivers nothing. The SIBLING line, where
  //    there is nobody to ask, is two entries up;
  //  - the deep-link landing announcing where it is sending them. Not a fallback: `/communities` is
  //    the only route that can display a channel, and `openInvitedChannel` publishes the target
  //    precisely so this effect routes to it once the router is up.
  /^Joined channel #\S+$/,
  /^\[GRAINE\] asked \S+ for the history of community [0-9a-f]+$/,
  // ...and the other end of that exchange: an existing member ANSWERING it. Zero of zero is the
  // ordinary case in this phase, where the community was created seconds earlier and holds no seed
  // yet - the count is what makes the line worth keeping rather than silencing.
  /^\[GRAINE\] sending \d+ of \d+ held seed\(s\) as history to \S+$/,
  // THE SEED-REPAIR EXCHANGE, BOTH ENDS (WP-33). A device that was offline when a seed went out,
  // or that joined a salon later, meets messages it cannot open and asks ONE named member for those
  // sessions by id. It is the ordinary repair, not a fault - a fault would be the request going out
  // and nothing coming back, which is `no reachable holder` in NOTABLE, or the ask never happening
  // at all, which is a permanently blank salon and has no line of its own.
  //
  // KEPT WITH THEIR COUNTS on purpose. These two lines were `unexplained` on 2026-08-20 and that is
  // how COMM-12 found the twentieth defect: a community set to `joined` refused the history bundle
  // in one line and answered the same past, seed by seed, in the next.
  /^\[GRAINE\] asked \S+ for \d+ seed\(s\) in community [0-9a-f]+$/,
  // The suffix is not optional and is not a wildcard: the answer now NAMES the delivery class it
  // used, because a run log that omits it cannot tell a drop from a silence, and the whole COMM-18
  // defect was an answer sent on the presence-gated class. Matching both spellings here keeps the
  // line out of `unexplained`; what pins the CHOICE is `frameHandler.test.ts`, and COMM-18 asserts
  // the seed-bearing one end to end.
  /^\[GRAINE\] answered \S+ with \d+ seed\(s\)(, declining \d+)? as (key material|transport)$/,
  // THE THIRD SIDE OF THAT EXCHANGE, added 2026-08-20 because it was missing from the product.
  // `asked` and `answered` were both audible and the ABSORB was not, so a repair that worked and a
  // repair whose seeds were all refused produced identical logs - COMM-8 found it by asserting a
  // line that only the single-seed path prints. Read the two counts together: `answered N` upstream
  // against `absorbed 0/N` here is an answer that repaired nothing.
  /^\[GRAINE\] absorbed \d+\/\d+ seed\(s\) from \S+ in community [0-9a-f]{8} - salon\(s\) .+$/,
  // ...AND THE TWO REFUSALS THAT FIX PUT THERE. Both are the history rule working, and both are
  // silence on the wire, so the line IS the evidence: nothing else would ever say that a seed was
  // deliberately not handed over. They appear only under `historyVisibility: 'joined'`, so in every
  // other check their absence is the expected state.
  /^\[GRAINE\] withholding \d+ seed\(s\) from \S+: community [0-9a-f]+ is set to 'joined'/,
  /^\[GRAINE\] not asking for \d+ seed\(s\) of channel [0-9a-f]+: community [0-9a-f]+ is set to 'joined'/,
  // The bundle refused whole, which is the same rule read at join time. Its sibling - the bundle
  // being SENT - is two entries up, and the pair is what separates "the rule applied" from "history
  // never works here".
  /^\[GRAINE\] not sending history to \S+: community [0-9a-f]+ is set to 'joined'$/,
  // THE ADMITTER OF channel-encryption SECTION 20 DOING ITS JOB (NOTIF-21, 2026-09-28): the invite
  // naming what it admits into, the admission starting per key group, and one Welcome per device.
  // Every OTHER `ADMIT` line - a refusal, a skip, a lost Welcome, the retry after a lost epoch -
  // stays unclassified or notable on purpose: each is the admission going somewhere it should not.
  /^\[GRAINE\] ADMIT invited [0-9a-f]{8} to [0-9a-f]{8} \(private salon: (true|false)\)$/,
  /^\[GRAINE\] ADMIT [0-9a-f]{8} into (community [0-9a-f]{8}|salon [0-9a-f]{8} of [0-9a-f]{8}): start$/,
  /^\[GRAINE\] ADMIT Welcome -> [0-9a-f]{8}:\S+ for (community [0-9a-f]{8}|salon [0-9a-f]{8} of [0-9a-f]{8})$/,
  // THE ADMIN SETTING THE RULE, from the community panel - the gesture COMM-12 performs before it
  // measures anything. It carries the value the server ACCEPTED rather than the one that was
  // clicked, which is why it is worth a line: the two differ whenever the save failed.
  /^\[CHANNEL\] history visibility set to (shared|joined)$/,
  // THE ONE SEAM THAT USED TO BE SILENT. Every other message kind logs its arrival; a system event
  // logged nothing, so an invitation that reached the invitee's device and produced nothing left no
  // trace on any machine (COMM-4, 2026-08-20). The dispatch line is expected on both sides of every
  // system event, and the `[CHANNEL_INVITE]` pair is the invitation actually being written - so an
  // arrival with no card is now a dispatch line with no card line, which is a location.
  /^\[MLS\] System event '\S*' from [0-9a-f]+ in [0-9a-f]+…$/,
  // THE KEY-PACKAGE ADDER NARRATING A ROUND IT DECIDED NOT TO RUN. Both lines are written on every
  // client on a timer, so they belong to no check and arrive in every window - NOTIF-18 landed
  // `PASS-DIRTY` on 2026-09-21 with these two as its entire web-side dirt. The census is the
  // measurement the pool question is argued from and the round line is the decision it produced, so
  // neither is noise to be dropped: they are expected AND necessary, which is what `BENIGN` means.
  //
  // The numbers are all permissive because every one of them is expected to move; the PROSE is what
  // is anchored, and it is copied from the two call sites rather than from a capture
  // (`WebMlsService.ts` and `TauriMlsService.ts` for the census, `WebMlsService.ts` for the round).
  // A census whose shape changes stops matching and surfaces, which is the intended behaviour.
  /^\[MLS\] key package census - \d+ proven \(\d+ one-time, \d+ last-resort\); \d+ expired, \d+ undecodable; \d+ mint instant\(s\)(, largest batch \d+)?$/,
  /^\[MLS\] key package round: pool full and last-resort valid - nothing to mint$/,
  /^\[CHANNEL_INVITE\] invited to [0-9a-f]+ by [0-9a-f]+ - card channel-invite:\S+ into [0-9a-f]+…$/,
  /^\[CHANNEL_INVITE\] our own invitation of [0-9a-f]+ to [0-9a-f]+, seen from another device - card /,
  // The two silent returns on the inbound path, now audible. A duplicate is ordinary; a
  // conversation that VANISHED between buffering and flush is not, and it is NOTABLE rather than
  // benign - see the rules below.
  /^\[ADD_MSG\] Duplicate ignored during a bulk ingest id=/,
  // The buffered path's success line, added 2026-08-20 - it was the only inbound path that said
  // nothing at all, which is what made an invitation card that never appeared unreadable in a log.
  /^\[ADD_MSG\] Batch into "[^"]*": \d+ added, \d+ upgraded/,
  /^\[ADD_MSG\] Batch into "[^"]*": \d+ message\(s\), all already held$/,
  // A HISTORY BUNDLE LANDING, NARRATED AS THE DECISION IT IS: a restore raises nothing. A new device
  // asking for history (NOTIF-19 mints one, W3) makes every holder receive one, so it was that row's
  // whole web-side dirt on 2026-09-27. Copied from `useMessaging.svelte.ts`.
  /^\[NOTIF\] Batch into "[^"]*" restored \d+ message\(s\) from an archive - a replay is not an arrival, nothing raised\.$/,
  // The salon's own row changed under this client: a rename, or the server's verdict on whether it
  // may still post here. Both are a sidebar update and neither is a fault.
  /^\[CHANNEL\] #\S+ updated - canWrite=(true|false|unchanged)$/,
  // THE READ RECEIPT LEAVING THIS DEVICE, added 2026-08-20. It fires whenever a salon with a foreign
  // message is opened, which every check that reads one does - COMM-7, COMM-11, COMM-21. Its ABSENCE
  // is the finding it exists for: a notification still lit on a phone has no other witness.
  /^\[CHANNEL_READ\] signalled [0-9a-f]{8} to this account's other devices$/,
  // A role's permissions changed somewhere in the community, and every open grid is told. Routine:
  // COMM-6 and COMM-20 both produce it deliberately, and so does any administrator using the panel.
  /^\[ROLE\] [0-9a-f]+ now grants \d+ permission\(s\)$/,
  // A ROLE CHANGE ARRIVING LIVE, which is what this line means and what it did not do until
  // 2026-08-20: `workspace.role.changed` was dropped by both socket clients. COMM-5 asserts
  // its ARRIVAL itself (`capabilityIsLive`), so classifying it here loses nothing.
  /^\[WORKSPACE\] my role in [0-9a-f]{8} is now "[^"]+" \(canManage=(true|false)\)$/,
  // THIS CLIENT WAS REMOVED FROM A SALON, narrated by the app as it purges it. It is the CORRECT
  // outcome of a removal and every check that performs one produces it - COMM-9, COMM-11, COMM-21.
  // A removal nobody asked for would be a finding, and it is the CHECK that knows which it is
  // looking at: COMM-21 asserts this line's consequences (the row gone, the conversation closed, a
  // 403 on the next write), so its presence proves the purge ran rather than hiding that it did not.
  /^Removed from channel #\S+$/,
  // The permission grid saying a cell was cycled, and the panel saying it is saving that cell.
  // `Log.d` renders its payload as `Object` in a console tail, so these two say WHICH gesture ran
  // and nothing about what it carried - which is all a check needs from them: they appear only when
  // something toggled a permission, so their presence outside a check that toggled one is the
  // finding, not their content.
  /^\[PermissionGrid\.cycleCell\]/,
  /^\[handleRolePermissionToggle\]/,
  // The inviter's own confirmation of an action they just took, from the community panel.
  /^Member invited to channel \((member|moderator|admin)\): /,
  /^\[notifNav\] routing to \S+ for pending conversation \S+$/,
  // The landing refetching ONCE before it selects. A just-accepted invitation is never in the
  // conversation list the client already holds, which is what this branch exists for; the two
  // sentences that mean it gave up - "not on this device" and "still unknown after refresh" - are
  // not matched here, and land in `unexplained` where a landing that never arrived belongs.
  /^\[notifNav\] channel \S+ unknown - refreshing communities before selecting$/,
  // LEAVING, from the leaver's own side. The client purges a community it left and a community it
  // was removed from through the same path, so it says "removed from" for both - the discriminator
  // is the payload, not the sentence (see `memberRemoval.ts`). Both lines are the departure the
  // check asked for; their absence would mean a leaver kept the community on screen.
  /^\[Channel Event\] removed from community [0-9a-f]+$/,
  /^You have left the community\.$/,
  // THE SAME EVENT FROM THE OTHER CAUSE. `handleWorkspaceDeleted` and `handleRemovedFromWorkspace`
  // both purge the workspace locally, and only the first was classified - so COMM-12, which deletes
  // the two communities it created, came back `PASS-DIRTY` on a broadcast it had asked for itself.
  // Kept as its own line rather than widened into the rule above: the two sentences name two
  // different server decisions, and a reader of the dirt has to be able to tell them apart.
  /^\[Channel Event\] community [0-9a-f]{8} deleted by an admin$/,
  // THE PRUNE DECLINING TO DELETE WHAT DID NOT EXIST WHEN IT ASKED. Benign because it is the
  // fix of 2026-08-20 doing its work: a workspace listing that went out before a community was
  // created cannot be evidence that the community is gone, and the load now says which ones it
  // spared instead of deleting them in silence. It is EXPECTED here specifically - COMM-12 builds
  // two communities back to back, which is the race - and its absence proves nothing either way,
  // since a run where no listing happened to be in flight is a run with nothing to spare.
  // Since 2026-10-26 it is one session-log line per salon or community (naming the stores that held
  // it), and it covers one HEARD OF live during the listing too. Its two siblings are the same ledger
  // reading a removal made live in that window: the listing declining to draw it back, and the prune
  // finishing a removal whose purge was still running. The PRUNE of what nothing heard is said at
  // `warn`, once per salon, and stays dirt: it is the visible end of a removal this client missed.
  // One more line of the same fix: a community first drawn from an event under a slug the server
  // does not use, folded into the listed one.
  /^\[WORKSPACE-LOAD\] kept (salon|community) \S+ \([a-z ,]+\): not listed by the server, but created or heard of on this device after the listing was asked \(tick \d+\)$/,
  /^\[WORKSPACE-LOAD\] (salon|community) \S+ not restored: listed by the server, but removed on this device after the listing was asked \(tick \d+\)$/,
  /^\[WORKSPACE-LOAD\] (salon|community) \S+ \([a-z ,]+\) removed on this device after the listing was asked - its removal is finished here \(tick \d+\)$/,
  /^\[WORKSPACE-LOAD\] community \S+, drawn from an event, is \S+ on the server - one entry, under the server's id$/,
  // THE SWEEP SPARING A KEY-DISTRIBUTION GROUP, which is the fix WP-GRAINE-1 and the 2026-08-20
  // discriminator repair both landed. Its ABSENCE is what would be the signal: a boot where these
  // do not appear is a boot where the sweep deleted the group and sending stops working.
  /^\[(SYNC|DISCOVERY)\] (WASM kept|MLS state kept for) [0-9a-f]{8}… - .*key-distribution group/,
  // The second sweep of the same connection pass reusing the first one's `keep` (2026-10-14): the
  // per-group line above was printed by the sweep that asked, so this one only counts.
  /^\[SYNC\] \d+ group\(s\) kept on the answer this connection pass already had - not asked again$/,
  // THE REDUCER DECLINING TO RE-PURGE A CONVERSATION THE USER HAS ALREADY SEEN DIE. A row marked
  // `removed` is a fact about what its owner was TOLD, so it survives every later reconciliation
  // until they delete it by hand - the guard at the top of `decideAbsentGroupFate`, which no server
  // state can reach past. It is the DESIGNED path and it fires on every load for the rest of that
  // profile's life, so it is benign; what would be the signal is its opposite, a `removed` row being
  // purged, and that spelling is `- removing` and sits in NOTABLE.
  //
  // Deliberately pinned to this ONE reason and not to `kept - `: the five other reasons that reach
  // this same line mean network doubt or an unreadable membership, and a check running while the
  // client cannot read the server is a check whose result nobody should believe.
  /^\[DISCOVERY\] UI group ".*" kept - already removed, awaiting a manual deletion$/,
  // A DELETE THAT CAUGHT ITS MESSAGE STILL IN THE QUEUE (2026-08-16, MUT-19's fix). This is the
  // cancellation succeeding: the frame never left, so no peer has it and no `delete_message` event
  // is owed. Deliberately NOT written as a `^\[OUTBOX\] \S+ withdrawn` prefix - the sibling branch
  // one `if` above it in `outbox.ts` fires when the send was already in flight, means the opposite
  // (the peers DO have it), and sits in `NOTABLE`. A prefix rule would silence that one too.
  // Spelt as `outbox.ts` spells it since the lanes: "before this tab sent it" - the older wording
  // matched nothing from then on.
  /^\[OUTBOX\] [0-9a-f]{8}… withdrawn from the queue before (?:it was ever sent|this tab sent it)$/,
  // A GROUP EXIT SETTLING ITS QUEUE (GRP-6, 2026-10-22): the leave or delete sends what the group
  // still had queued before its server step, so none is refused 403 afterwards. Benign only at
  // `0 lost`; a loss names its kinds and is the line's evidence. And the owed exit refusing a frame
  // queued after it (the closing conversation's read mark): the gate doing its job.
  /^\[OUTBOX\] (?:leave|delete) of [0-9a-f]{8}…: \d+ of \d+ queued entr(?:y|ies) sent before the server step, 0 lost$/,
  /^\[OUTBOX\] [0-9a-f]{8}… \((?:control|text|reply|media)\) not queued: this device owes the (?:leave|delete) of [0-9a-f]{8}…, so nothing of it can be delivered$/,
  // AN EVICTION APPLIED TWICE. Commits are replayed - by a history drain, by a reconnect - and the
  // second application finds the conversation already retired. Nothing happened, and saying so is
  // what separates it from the first application, which DID something and sits in `STATE_CHANGE`.
  /^\[EVICT\] Removed from [0-9a-f]{8}… - already retired, nothing to do$/,
  /^\[MLS\] (Disk writes deferred|Bulk ingest done|Encrypted state checkpoint persisted)/,
  // A resume finding a socket that BOTH answers agree is alive - a tab hidden and shown again, which
  // every check that touches visibility produces. The disagreeing spelling is in `NOTABLE`, and the
  // separation is the point of the line: see the note there.
  /^\[LIFECYCLE\] Resume: already connected \(flag=true, socket=true\)\.$/,
  /\[Channel Event\] typing/,
  /^\[RUST::INFO\]/,
  /^\[INIT\]/,
  /^\[PRESENCE\]/,
  /Loading\/Creating clean state/,
  /WasmMlsClient::new called/,
  /^\[SEND\] (handleSendChat|convo:|sendChatMessage)/,
  // The outbox accepting a message locally, and the key-package top-up every boot performs. Both are
  // the success path of checks that already assert their outcome directly.
  /^\[SEND\] [0-9a-f]{8}\S* (queued|sent)/,
  /generateKeyPackage|KeyPackage published/,
  /^\[ADD_MSG\] . Message added/,
  /^\[Channel Event\] channel\.(typing|message\.created|message\.updated|read)/,
  /^\[PENDING\] No pending MLS messages/,
  /^\[HISTORY\]/,
  /^\[READ\]/,
  // A REQUEST DELIBERATELY NOT MADE, which is the positive evidence of the 2026-08-24 fix and would
  // otherwise be dirt for announcing itself. `loadGroupMembers` reached a members-only endpoint with
  // no membership guard, so every removed device selecting its retired conversation logged a 403 -
  // the very dirt GRP-3 kept recording. The guard now says so instead, and a line whose whole job is
  // to replace an error must not be counted as one. Expected AND necessary: without it a clean GRP-3
  // cannot be told from one that never selected the conversation, which is why the check records
  // whether this fired rather than asserting it - the selection is not deterministic.
  /^\[VERIFY\] Roster of [0-9a-f]{8}… not requested - conversation retired$/,
  /^\[appLink\] In-app navigation/,
  // A message being decrypted and handed to the chat is the SUCCESS path of every check in this
  // campaign, and it was landing in `unexplained` - so a clean run reported dirt and every verdict
  // came back PASS-DIRTY. Dirt that is always present is dirt nobody reads, which is worse than
  // none: the observation half of the rule ("a verdict is PASS only if the run is clean") stops
  // discriminating. NOT widened to all of `[MLS]`, because a decrypt FAILURE must still surface -
  // `NOTABLE` catches those, and it is evaluated first.
  /^\[MLS\] Message decrypted for [0-9a-f]{8}/,
  // pdf.js says this for any PDF without a cross-reference table. It is a property of the fixture,
  // not of the application, and it fires on every MSG-4 run.
  /Indexing all PDF objects/,
  // THE APP STARTING UP. Any check that reloads a client - MSG-10 reloads its sender by design, to
  // prove the message survived on disk and not merely in memory - replays this whole sequence, and
  // every line of it landed in `unexplained` on the run of 2026-08-14. They are the boot narrating
  // itself in order: auth, WASM, the vault key path, IndexedDB, push, the catch-up, the tab lock.
  // None is a decision, none can fail silently (each failure path logs at `error` and is caught
  // above), and a check that deliberately reloads must not be permanently dirty for doing so.
  //
  // THE AUTH LINE OF THAT SEQUENCE HAS FOUR SPELLINGS AND THIS RULE KNEW THREE. `auth.ts` logs the
  // access-token refresh as `refresh→ <endpoint>`, `refresh✓ <ms>ms exp=<n>s`, `token→refresh`
  // and - when the token in hand has under 60 s left - `token exp=<n>s→refresh`. Only the last was
  // missing, so the SAME renewal read as benign when there was no token to start from and as
  // unexplained when there was one about to expire. GRP-8 landed it on 2026-08-24, on a run that
  // simply outlived a token.
  //
  // `exp=` takes a SIGN: `remaining` is a subtraction against the wall clock and goes negative on a
  // token already past its expiry, which is still this same renewal.
  //
  // NOT widened to `^\[A\]`. The other lines that prefix wears are `clear` (a logout) and
  // `login ...` (a fresh authentication), and either one inside a check that did neither is a
  // finding. They stay unclassified on purpose.
  /^\[A\] (token( exp=-?\d+s)?→refresh|refresh→|ws\+|refresh✓)/,
  /^Initialised in (WEB|TAURI) mode/,
  /^(Verifying PIN\.\.\.|Local database initialised\.)/,
  /^(MLS state loaded from IndexedDB|Initialising MLS \(vault device key path\)|MLS identity initialised)/,
  /^\[DB\] Using IndexedDB storage/,
  /^\[Push\] startPushService noop|^\[PUSH\] Push token registration complete/,
  /^\[CATCHUP\] batch history:/,
  /^\[WORKSPACE-LOAD\] communities\/channels loaded/,
  /^\[TAB\] Leadership acquired/,
  /^\[WS\] Opening connection →/,
  // The pending mailbox being drained on connect. `[PENDING] No pending MLS messages` was already
  // here for the empty case; the non-empty one is the same event with something in it, and a check
  // that reconnects a client (MSG-9, MSG-10) provokes it by construction.
  /^\[PENDING\] Fetched \d+ pending messages/,
  // The media cache clock being refreshed on a HIT rather than only on a server download - the
  // deliberate behaviour recorded in the storage forecast. Fires whenever a rendered conversation
  // holds cached media, which after MSG-4 is every subsequent check.
  /^\[MEDIA_TOUCH\] \d+ cached media reported as used/,
  // Cloudflare Page Shield "Script Monitor" injects its OWN report-only policy
  // (`script-src 'unsafe-inline' 'unsafe-eval'; connect-src 'none'; report-uri
  // .../cdn-cgi/script_monitor/report`) on top of ours, so EVERY fetch and the pdf.js worker log a
  // violation. Established 2026-08-06 from `securitypolicyviolation.originalPolicy`, after the
  // repo turned up no `Report-Only` anywhere - it is not ours and it enforces nothing. It leaks no
  // path Cloudflare does not already see: it is the TLS terminator for this site.
  // The ENFORCED policy is the one in the `content-security-policy` header, and it is sane.
  /violates the following Content Security Policy directive/,
  // A COLD START, WHICH THE CAMPAIGN'S OTHER CHECKS NEVER OBSERVE. They attach to a session that has
  // been up for a while; `burn.mjs` reloads on purpose and so watches the app come up from nothing.
  // These three are what that looks like on native, and each is a step announcing that it completed:
  // the deep-link handler is installed, the WebView cookie jar is flushed after the token refresh
  // (WP-COOKIE-1's own line), and the device key is restored from the PIN vault so the session
  // resumes without asking again. Named individually rather than by a `startup` catch-all - a step
  // that FAILS to complete has to stay visible, and only its success is being forgiven here.
  /^\[hooks\] Deep-link listener registered$/,
  // THE OTHER HALF OF THAT SENTENCE, and it fires only on a start that WAS a deep link: the launch
  // URL was read, on which attempt of the retry ladder, and how long after the bundle ran. Forgiven
  // because it is a success; kept because the attempt number is the only evidence saying whether
  // that ladder is load-bearing. The sibling line - a launch URL refused as already handled - is
  // deliberately left unclassified: it is the visible end of a WebView reload replaying the intent,
  // and a row that hits it should say so.
  /^\[hooks\] launch URL read on attempt \d+, \d+ms after the bundle ran$/,
  /^\[Cookies\] flushed after refresh$/,
  /^\[PIN\] Device key restored from PinVault - auto-login/,
  // The rest of the same cold start, on the native side. `MLS state loaded from mls.bin` is the one
  // worth reading twice: it is the SUCCESS of the load this whole area is about, and its absence -
  // not its presence - is what would matter. Kept as three narrow rules for the reason above: a
  // storage backend that failed to open, or a push service that did not start, must not be forgiven
  // by a rule written for the ones that did.
  /^MLS state loaded from mls\.bin \(native\)\.$/,
  /^\[DB\] Using SQLite storage \(Tauri\)$/,
  /^\[Push\] startPushService device=\S+ \(platform will be confirmed by FCM token\)$/,
  // The rest of the native push registration narrating itself, found by `burn.mjs` on 2026-08-15:
  // a reload on A1 left these three in `unexplained` and nothing else, so a PASS reported dirt.
  //
  // ANCHORED ONE BY ONE RATHER THAN AS `^\[Push\]`, for the reason two entries up: every failure in
  // `PushNotificationService.ts` is a `console.warn` or `console.error` ("No FCM token available",
  // "FCM token registration failed", "exhausted retries without successful registration"), and a
  // prefix rule would forgive whichever of them arrives next. These three are `console.info` and
  // are the only `info` lines that file emits, so naming them exactly cannot silence a failure -
  // the level buckets would catch one even if it did.
  /^\[Push\] registerPushToken start$/,
  /^\[Push\] Token unchanged, skip backend registration$/,
  /^\[Push\] startPushService re-check \(possible token rotation\)$/,

  // GROUP MEMBERSHIP NARRATING ITSELF - every line below was `unexplained` on GRP's first two runs,
  // and every one of them fires on a perfectly healthy add, rename or departure. They had never been
  // classified for one reason: until 2026-08-23 NO CHECK HAD EVER EXERCISED THE GROUP MEMBERSHIP
  // PATH. `checks.mjs` listed one script for the phase, it covered none of the board's rows, and its
  // fixed group name had been swept - so the whole vocabulary of a commit was unseen by the
  // classifier. Five checks came back PASS-DIRTY for saying exactly what they were supposed to say.
  //
  // ANCHORED ONE BY ONE, and each success anchored on its OUTCOME. `[GROUP] Welcome -> x:y OK` is
  // forgiven; the same line ending any other way is not, which is the whole difference between a
  // rule and a prefix. A group whose Welcome does NOT land is the failure this phase exists to see.
  /^\[GROUP\] My other devices: \d+ /,
  /^\[GROUP\] addMembersBulk result: welcome=(true|false) \(\d+ bytes\), added=\d+ /,
  /^\[GROUP\] Welcome -> \S+ OK$/,
  // THE ID, NOT THE NAME, since the creation lines stopped printing a group's name (`groupCreation.ts`).
  // The name-shaped rules matched nothing from then on, and every GRP row came back PASS-DIRTY on its
  // own creation (2026-10-22).
  /^\[GROUP\] Group created successfully \(id=[0-9a-f]{8}…\)$/,
  /^\[OK\] Group [0-9a-f]{8}… created\.$/,
  // A BULK ADD NAMES EVERY MEMBER, comma-separated - the single-\S+ rules matched only a one-member
  // Add, so FLOOR-2's three-member Add came back PASS-DIRTY on its own subject (2026-10-25).
  /^Inviting \d+ member\(s\): \S+(?:, \S+)*$/,
  /^\[SYNC\] bulk\.addedDeviceIds: \S+$/,
  /^\[SYNC\] Welcome -> \S+ OK$/,
  /^\[OK\] Added: \S+(?:, \S+)* \(\d+ device\(s\)\)\. \(\d+ user\(s\) delivered\)$/,
  /^\[SYNC\] Members added: \S+(?:, \S+)* \(\d+\/\d+ delivered\)$/,
  /^\S+ retire du groupe\.$/,
  // The rename, on the renamer (`useConversations`) and on the other member (`systemMessageHandler`),
  // spelt as the app spells it since the name left the log line - the old rules matched nothing.
  /^Group [0-9a-f]{8}… renamed$/,
  /^.{0,4}\s?Group renamed by [0-9a-f]{8}…$/,
  // A member leaving, seen by the one who stays (`systemMessageHandler`). GRP-6's subject.
  /^\[INFO\] [0-9a-f]{8}… left group "[0-9a-f]{8}…"$/,
  // The invitee's side of the same commit. `already held ... (idempotent)` is the redelivery being
  // absorbed, which is the mechanism working - a redelivered Welcome that was NOT absorbed is what
  // would matter, and it does not match this.
  /^\[QUEUE\] Processing Welcome group=\S+ sender=\S+ qId=\S+$/,
  /^\[WELCOME\] Group \S+ ready$/,
  /^\[WELCOME\] \S+ already held - redelivered Welcome ignored \(idempotent\)$/,
  /^\[SYNC\] Welcome processed for \S+, refreshing\.\.\.$/,
  // THE 1.4.x ADMITTED DEVICE'S TWO DECISION LINES, read on FLOOR-2 (2026-10-25): it solicits the
  // inviter's addressed history push, and it records the first sight of its admitted leaf for the
  // refresh schedule. Only the ADMITTED spellings - a commit-sourced first sight, or a REFUSED
  // addressed frame, stays dirt.
  /^\[HISTORY_ADDRESSED\] [0-9a-f]{8}\u2026 admitted - the inviter's push is solicited$/,
  /^\[LEAF_REFRESH\] [0-9a-f]{8}\.\.\. first sight of this leaf \(admitted, no refresh of ours on record\) - observed now, its first refresh is owed from \d+\.\d d after this or seven days after its admission, whichever is later$/,
  // A group the OWNER deleted, seen by the other side. `del1.mjs` and the GRP teardowns both produce
  // it, and it is the discovery pass reporting a tombstone it handled correctly.
  /^\[DISCOVERY\] UI group ".*" deleted \(tombstone\) server-side - marked removed$/,
  // TWO DECISION LINES THE CODING STANDARD REQUIRES, read 2026-10-22 on GRP. Every overlay a row
  // opens over a ghost history entry REPLACES that entry rather than pushing a new one
  // (`historyOverlayStack.ts`), and the line names which of the two it did; the composer reports its
  // first measured height once per mount (`composerHeight.ts`). Both are expected on any healthy
  // client that opens a panel or a conversation, and both are necessary: the first is the only trace
  // of a back-stack hand-off, the second of the band the keyboard layout is computed from.
  /^\[historyOverlay\] overlay \d+ takes the ghost entry under the pointer \(a hand-off\)$/,
  /^\[ChatComposer\] composer height (?:unset|\d+px) -> \d+px$/,
  // FOUR MORE DECISION LINES, read 2026-10-22 on GRP, every one on a healthy conversation: the overlay
  // stack written at boot (`historyOverlayStack.ts`); the send tone's audio output opened and suspended
  // again (`toneOutput.ts`, the reason is one of the named ones); the outbox's durable write and its
  // cost (`outbox.ts`); and the view following a group's new message (`[CHAT_VIEW]`, the group form of
  // the `channel_` line `PAGE_BOOT_NARRATION` names).
  /^\[historyOverlay\] stack ready - (?:entries written|no system Back, no entries)$/,
  /^\[AUDIO\] opening the tone output for \w+$/,
  /^\[AUDIO\] last tone ended, suspending the tone output$/,
  /^\[OUTBOX\] [0-9a-f]{8}… durable write took \d+ ms \(\d+ file bytes\)$/,
  /^\[CHAT_VIEW\] [0-9a-f]{8} messages \d+ \(hasNewMessage=(?:true|false), response=[a-z/-]+\)$/,
];

/**
 * Failures that are understood and carry no signal, so a NEW one stands out.
 *
 * A PATH IS NOT ENOUGH - THE STATUS IS PART OF WHAT IS FORGIVEN. This used to be a bare list of
 * paths, and that forgives every way an endpoint can fail rather than the one that was understood.
 * `avatar.service.ts` proves it matters: it answers 404 only when the upstream gallery answers 404
 * (the user genuinely has no avatar, which is the benign case), and answers **502** when the
 * outbound fetch times out - measured on prod 2026-08-13, seventeen `[AvatarService] Error fetching
 * avatar` blocks in one five-minute run. A path-only rule filed that server fault as routine.
 *
 * The 404 itself carries a JSON body and `nosniff`, which Chrome's Opaque Response Blocking then
 * refuses to hand to the `<img>` that asked for it - hence 404, ERR_BLOCKED_BY_ORB and ERR_ABORTED
 * all naming the same URL. The UI falls back to initials, so nothing is broken. It is listed rather
 * than ignored so it still shows up under `knownBadHttp`.
 */
// `system` alongside the 64-hex subjects: the platform's own Service Account has no avatar either,
// and its 404 is the same benign case reaching the same fallback. Found 2026-08-23 on GRP-7, where
// it was the only thing standing between a correct check and a clean run. Still an ENUMERATION, not
// a widening - `[0-9a-f]{64}|system` cannot match an arbitrary path segment.
const BENIGN_HTTP = [{ path: /\/api\/users\/(?:[0-9a-f]{64}|system)\/avatar$/, status: [404] }];

/** True when this exact (path, status) pair is one of the understood failures. */
const isBenignFailure = (pathname, status) =>
  BENIGN_HTTP.some((b) => b.path.test(pathname) && b.status.includes(Number(status)));

/**
 * Lines that are NOT errors but must never be filed as routine, because they mean the client
 * changed state under the check's feet - a reconnect mid-measurement can explain a latency, a
 * missing frame, or a "pass" that only happened on the second try.
 */
const STATE_CHANGE = [
  /Connecting to Gateway|Connected to Chat Gateway|Connected to network|Disconnected|reconnect/i,
  /token refresh|refreshed|logged out|session/i,
  // The app's own connectivity verdict and its retry ladder. Not errors, and not routine either:
  // either one appearing in a check that cut NOTHING means the link moved under the measurement.
  /^\[CONNECTIVITY\]|Connection lost\. Retrying/,
  // THE RECONCILIATION EXCHANGE ITSELF, once something has already triggered it. The trigger is in
  // `NOTABLE` (`[HISTORY_RECONCILE]`, `history_request`) and stays there - that is where the finding
  // is. These two are the devices then comparing what they hold, one line per peer plus one for the
  // answer sent back, and reporting the conversation as a finding on top of its own trigger buries
  // the trigger under its consequences. A `[HISTORY_STATE]` with NO trigger above it would be the
  // interesting case, and `stateChanges` is exactly where a reader looks for that.
  /^\[HISTORY_STATE\] (From|Sent) /,
  // The THIRD spelling of that same exchange, and the one that actually reports its outcome: a peer
  // compared state keys, found ours different, and is describing its store back to us. Same
  // reasoning as the two above - the finding is the TRIGGER, in `NOTABLE`, and burying it under its
  // own consequences is what a rule here prevents. It sat in `unexplained` until GRP-7 produced it
  // on 2026-08-23, on a reconciliation that a skipped mailbox barrier had made necessary.
  /^\[HISTORY_STATE\] \S+ holds something different for \S+ - describing our store$/,
  // THE FOURTH SPELLING, and the asker's own side of it: our state key differed from a peer's, so we
  // asked that ONE peer to describe its store. Same reasoning as the three above - the finding is the
  // TRIGGER, which stays in `NOTABLE`, and reporting the exchange on top of its trigger buries it.
  // Sighted in `unexplained` from GRP-7 on 2026-08-24, on a reconnect where the batch-primed history
  // gave the two devices something real to compare for the first time.
  /^\[HISTORY_STATE\] Keys differ for \S+ - asked \S+ to describe$/,
  // THE SCROLLBACK RANGE EXCHANGE - the FIFTH spelling of the same conversation, and it arrives on
  // every check that merely OPENS a conversation with history behind its floor. Three lines: the
  // asker naming the range, the peer restating what it was asked for, and the peer's honest empty
  // answer. Same reasoning as the four above: the finding is the TRIGGER, and a reader who wants
  // "was scrollback fetched" reads `stateChanges`.
  //
  // `Hold nothing before that point ... staying silent` is deliberately here rather than in
  // `BENIGN`: it means a peer could NOT serve the range, which is not an error but is exactly the
  // shape a coverage gap has. Filed as routine it would make a real gap invisible.
  //
  // Measured on the local estate 2026-09-04, on an ordinary two-client exchange that was otherwise
  // clean: three of them, and they were the only thing standing between a correct check and a clean
  // run - the same footing on which the `HISTORY_STATE` spellings were added.
  /^\[HISTORY_RANGE\] (Asked for up to \d+|\S+ wants up to \d+) message\(s\) before \S+ in \S+$/,
  /^\[HISTORY_RANGE\] Hold nothing before that point in \S+ - staying silent$/,
  /^\[HISTORY_RANGE\] Sent \d+ of \d+ message\(s\) older than \S+ for \S+$/,
  /^\[HISTORY_RANGE\] \S+ already reaches its floor - not asking$/,
  // AND THE FIFTH SPELLING, MEASURED BY NOTIF-15 ON 2026-09-22 - the only thing standing between a
  // correct row and a clean run, exactly as the four above were. A conversation that began inside
  // this device's own retention window has no past to fetch, so the client asks nobody and returns
  // `complete`. That value is not decoration: `useConversations.svelte.ts` distinguishes it from
  // `unavailable` on purpose, because collapsing "there is nothing older" into "I cannot fetch it"
  // is the defect a user reported on a two-minute-old group on 2026-09-21. The line is the trace of
  // that decision, so it is reported here rather than forgiven as benign.
  /^\[HISTORY_RANGE\] \S+ began inside this device's window - nothing older exists$/,
  // LEAVING AND JOINING, SEEN LOCALLY. Both are real changes to what this client holds, so they are
  // reported rather than forgiven - and neither is a defect, so neither breaks `clean`. GRP-6 and
  // GRP-4 produce them by design: a member who leaves purges the conversation locally, and a member
  // who joins through an invitation link is discovered by the next sweep and given a placeholder
  // until its Welcome lands. Found 2026-08-23, both in `unexplained`, on checks that had asserted
  // exactly the state the lines describe.
  /^\[UI\] Local conversation removed \(\S+\)$/,
  /^\[DISCOVERY\] \d+ server group\(s\) missing locally: /,
  /^\[DISCOVERY\] Placeholder ".*" created\.$/,
  // A GROUP TAKING ITS NAME BACK FROM THE SERVER, added 2026-09-15 with the fix that writes it.
  // A push creates a placeholder row before any Welcome lands, and it used to be labelled with
  // whoever wrote the message - right for a DM by coincidence, wrong for a group, and permanent,
  // because the only thing that could have corrected it returned early without looking. This is
  // that correction firing. Like its two siblings above it is a REAL change to what the client
  // holds, so it is reported rather than forgiven, and it is not a defect, so it does not break
  // `clean`. It fires on any device that was offline while a group was renamed.
  /^\[DISCOVERY\] [0-9a-f]{8}\.\.\. relabelled ".*" -> ".*" \(the server is the authority on a group's name\)$/,
  // AN EVICTION, LEARNT FROM A FACT THAT STATED IT. `[EVICT] Removed from ...` and the Rust WARN
  // behind it are the mechanism WORKING: something authoritative named this device, and the client
  // retired the conversation on the spot instead of discovering it later by having a send refused.
  // Real changes to what the client holds, so they are reported; not defects, so they do not break
  // `clean`. GRP-3 and GRP-8 produce them by design, on the removed peer.
  //
  // FOUR CLAUSES, NOT ONE, AND THEY ARE ENUMERATED RATHER THAN GLOBBED. The disposition is a single
  // function now (`recordEviction`), and the clause is the EVIDENCE it was given - the commit
  // itself, the exclusion its author announced, a frame that arrived after it, or a membership
  // check reading a commit already applied. All four are the fact arriving on time. The other two
  // evidences are the fact arriving LATE, they are worded so they cannot match this shape at all,
  // and they must stay unexplained.
  //
  // Deliberately NOT written as an `^\[EVICT\]` prefix, for the same reason: the branch that HIDES
  // an eviction says membership could not be READ, and a prefix rule would silence it.
  /^\[EVICT\] Removed from [0-9a-f]{8}… by (an exclusion its author announced|a Remove commit (a frame for the group arrived after|this device had already applied)|a Remove commit) - conversation retired$/,
  // THE DEPARTURE STATED BEFORE IT IS PERFORMED, on every leave and every delete. The conversation
  // used to be purged at the END of `exitGroupAndCleanup`, so for the whole span of the server call,
  // the WASM forget and the persist behind it, a group this device had irrevocably given up still
  // read as live - and a `$effect` over the conversations map fired a roster request at a
  // members-only endpoint for it, which is the intermittent 403 GRP-6 recorded on 2026-08-24. The
  // fix retires first, so the line is the seam closing, and it is emitted by BOTH exits.
  //
  // IT NEEDS A RULE BECAUSE IT IS NEW AND UNIVERSAL. Without one, every GRP row that leaves or
  // deletes a group - 4, 6, 7, 10 - would read PASS-DIRTY on the sentence that proves the defect is
  // gone. `stateChanges`, not `BENIGN`: the row really did change state, and that is worth seeing.
  /^\[(DELETE|LEAVE)\] [0-9a-f]{8}… retired locally before the server action$/,
  // NO RULE HERE FOR THE RUST WARN BEHIND IT. It names the epoch the removal landed at, so the
  // generic `/epoch|GAP|out-of-sync|re-add/` rule in `NOTABLE` claims it first, and `stateChanges`
  // excludes anything already notable - a rule here could never be reached. `notable` is the same
  // contract for a reader anyway (surfaced, does not break `clean`), and the self-test pins the
  // line to that bucket so the precedence is a recorded fact rather than a surprise.
  // THE QUEUED ENTRY THAT DIED WITH ITS GROUP, SPLIT BY WHAT WAS ACTUALLY LOST. The line used to
  // name neither the kind nor the cause, so the two spellings needed two rules and the deleted-group
  // one had NONE - it came back unexplained in GRP-4, GRP-6 and GRP-7, three separate rows dirtied
  // by one unclassifiable sentence. It now says `<kind> entry in <group>…, <cause>`, which is what
  // lets the classifier do what a reader had to do by hand: a `control` entry is a read receipt or a
  // reaction that lost a race to a deletion or a removal, expected on any check that deletes a group
  // out from under a peer, and it costs nobody anything. The evicted spelling is classified for
  // EVERY kind because GRP-3 and GRP-8 produce it by design on the removed peer.
  /^\[OUTBOX\] [0-9a-f]{8}… control entry in [0-9a-f]{8}…, (group-deleted|evicted) - permanent failure \(control: nothing the user wrote is lost\)$/,
  /^\[OUTBOX\] [0-9a-f]{8}… (text|reply|media) entry in [0-9a-f]{8}…, evicted - permanent failure$/,
  // AND NO RULE FOR THE TWO THAT MATTER, deliberately. A `text`, `reply` or `media` entry dying on
  // `group-deleted` is a message the user WROTE and will never see sent - if a check produces one it
  // owes an explanation, not a rule. And `evicted-late` is the eviction learnt from a REFUSED SEND
  // after `isGroupActive` had answered that we are still a member: a contradiction between OpenMLS
  // and our own query, which is the branch that hides an eviction. Both stay unexplained.
  // A FRAME STILL ROUTED TO A DEVICE THE GROUP HAS REMOVED. Legitimate and bounded: it was in
  // flight when the commit landed, or the server registry the removal cleans best-effort had not
  // caught up. ACKed and dropped, no repair owed - and reported, because a run where this does not
  // stop means the routing clean never happened, which no other line here would say.
  //
  // The Rust half of the same event names the epochs, so `NOTABLE`'s generic epoch rule claims it
  // first; the self-test pins it there. Same contract for a reader either way.
  /^\[MLS\] Frame for [0-9a-f]{8}… arrived after eviction - ACKed, no repair owed$/,
  // A history replay for a group we are out of: it caught nothing up, and that is the correct
  // outcome rather than an empty result. The sibling spelling, where the replay DID add messages
  // and also skipped some, ends in "caught up" and is claimed by NOTABLE.
  /^\[OK\] Nothing caught up for .*: removed from this group, \d+ frame\(s\) skipped\.$/,
  // A COMMIT CONSUMING ITS GENERATION - the ordinary outcome of every add, removal and rename, and
  // the reason a group's epoch moves at all. Only the COMMIT form is classified: the same line
  // ending "not a commit: ..." is a frame nobody could decrypt and stays unexplained, which is the
  // whole point of having split them (the wording used to be "commit or dropped frame", one string
  // for a healthy group and a lossy one).
  /^\[MLS\] No application payload for \S+ - commit applied, none expected$/,
  // A SURFACE COVERING THE SCREEN OPENING OR CLOSING (`coversScreen.svelte.ts`, #1240): the decision
  // log of the one counter that hides the native tab bar, written on every modal, sheet and viewer.
  // Every row that opens one - and every observer of it - read PASS-DIRTY from 2026-09-30 on. Pinned
  // to the counter's own sentence, so a count that goes wrong in prose would still surface.
  /^\[coversScreen\] \d+ surface\(s\) cover the screen$/,
  // THE BOOT AND THE READ MARKER, FOUR MORE DECISION LOGS THE PROJECT'S OWN STANDARD REQUIRES (found
  // 2026-10-05 on NOTIF-19, whose reloaded W1 replays the boot): the brand fit and the text-zoom
  // measurement the shell takes at mount, the key-group registry restored before the drain, the
  // notification preferences read, and the channel read marker's own bookkeeping. Each is pinned to
  // its whole sentence, so the FAILURE spelling of any of them (`could not`, `failed`) is not here.
  /^\[CanariBrand: name does not fit in \d+px\]$/,
  /^\[textZoom: font \d+px over a \d+px rem box -> --text-zoom [\d.]+\]$/,
  /^\[GRAINE\] key-group registry restored before the drain - \d+ group\(s\)$/,
  /^\[notificationPreferences\.fetch\]$/,
  /^\[CHANNEL_READ\] mark [0-9a-f]{8} asked=\d+ stored=\d+$/,
  // THE ROLE PICKER OPENING AND SETTLING (`[PICKER]`): every members-tab invite goes through it, and
  // NOTIF-21 / COMM rows that invite read PASS-DIRTY on these two lines alone. Pinned to the two
  // sentences, so a picker that fails or throws is a different spelling and stays visible.
  /^\[PICKER\] open ".+" as (popover|sheet), \d+ options?$/,
  /^\[PICKER\] ".+" -> (unchanged|changed)$/,
];

/**
 * NOTABLE LINES THAT ARE DEFECTS, not merely events - these break `clean`.
 *
 * `notable` was reported next to the verdict and counted for nothing, and on 2026-08-13 that cost
 * two runs: MSG-6 recorded `PASS` with `receiverClean: true` while its own record carried
 * `Ciphertext generation out of bounds 296 / SecretReuseError / [MLS] LOST frame`. A LOST FRAME is
 * the single most serious thing this campaign can see - it is the entire subject of WP-LOSS-1 and
 * WP-FALSELOSS-1 - and it read as a clean pass twice before a run happened to lose the message the
 * check was actually measuring.
 *
 * Kept separate from `errors` because these arrive as ordinary `console.log` at whatever level the
 * app chose; severity here is about WHAT THE LINE SAYS, not how it was printed. Everything else in
 * `NOTABLE` stays informational: an epoch change or a `welcome_request` is the protocol working.
 */
/**
 * THE VERDICT IS THE CLASSIFIER'S LINE, NOT THE RAW FAILURE UNDER IT.
 *
 * `mls-core` reports the decrypt failure (`Ciphertext generation out of bounds N`,
 * `SecretReuseError`, `MLS decryption failed: ...`) BELOW the layer entitled to say what it means.
 * The TS side then classifies it, and every branch of that classification logs: a duplicate the
 * ledger recognises, a frame nobody has read, a generation gap, or a fall-through to a re-add. So
 * the raw line is EVIDENCE and the line after it is the finding - matching the evidence made the
 * gate fire on the benign case, which is how a rule stops being read.
 *
 * This list is therefore the app asserting a loss, in the app's own words.
 */
const SEVERE = [
  /\[MLS\] LOST frame/i,
  /\[MLS\] Decryption error/i,
  /\[History\] frame never read here and unreadable for good/i,
  /\[History\] permanently undecryptable/i,
  // AN `endBulkIngest` WITH NO OPEN PHASE - a pairing defect, and the only line here the app
  // writes at `warn` rather than `error`, so without this rule it sat in `warnings` and never
  // broke `clean`. It is not reachable benignly: the sole pair is `onDrainStart`/`onDrainEnd`
  // on one drain, kept single by the guard above. Windows are closed BY HANDLE since 2026-10-12,
  // so reaching it means a window was closed twice, or by a handle it never had - and the close
  // that should have ended an observer's window did not, which is exactly the state the code's own
  // comment describes as stranding the pipeline for the rest of the session (`bulkIngestActive`
  // raised, every later message buffered then discarded).
  // `- ignored` is the disposition that makes it silent; this rule is what makes it audible.
  /^\[QUEUE\] endBulkIngest for window \d+, which is not open - ignored \(closed twice\?\)$/,
  // A REPLAY THAT GAVE UP LOSES DURABLE PROGRESS AND SAID SO AT `[WARN]`, WHICH NOTHING READS.
  //
  // `replayConversationHistory` catches everything, logs one line and returns `undefined`, so the
  // caller's `commit?.()` - the stream cursor, the seen-ciphertext set and the retry counters, the
  // whole record of what the walk consumed - is a no-op. The ratchet advances it made are flushed
  // anyway: the bulk-ingest window closes in a `finally`. So the generations are durably spent and
  // the ledger saying they were is not, and the NEXT replay meets those frames, is refused by MLS
  // and reports real loss. That is the shape of TAB-3b's re-accused rows.
  //
  // The line carries no `epoch`, `refused`, `welcome` or any other word `NOTABLE` looks for, and
  // `[WARN]` is not a console error, so a run could contain it and no bucket would show it. This is
  // the rule that makes a swallowed failure audible, and it is SEVERE rather than notable because
  // what it costs is not visible until a later run blames the product for it.
  /\[WARN\] History replay failed for/i,
];

/** The raw, lower-layer decrypt failure - evidence for a finding, never a finding by itself. */
const RAW_DECRYPT_FAILURE = /SecretReuse|generation out of bounds|MLS decryption failed/i;

/**
 * Lines proving the classifier ran and reached a conclusion about a failed decrypt.
 *
 * WITHOUT THIS THE DEMOTION ABOVE WOULD BE A HOLE. If a decrypt failure ever arrives that nothing
 * classifies - a new error string, a branch that returns without logging - it would land in
 * `notable`, which does not break `clean`, and the run would go green over an unexplained failure.
 * So a raw failure with NO classification anywhere in the window is severe on its own: the evidence
 * is only demoted while something is shown to have judged it.
 */
const DECRYPT_CLASSIFIED = [
  /\[MLS\] (LOST frame|Duplicate delivery|Decryption error|No application payload)/i,
  /\[History\] (frame never read here|permanently undecryptable|retryable)/i,
  /\[GAP\]/i,
];

/**
 * Decrypt failures that are the PROTOCOL, not a defect.
 *
 * `CannotDecryptOwnMessage` is RFC 9420 working: a member cannot decrypt its own application
 * message, which is exactly why the sender's optimistic render is that message's only writer
 * (the whole subject of WP-ECHO-1). Leaving it inside `SEVERE` marked every media check dirty on
 * the first run the gate existed - a rule that fires on the normal path teaches its reader to
 * ignore it.
 *
 * THIS COMMENT USED TO SAY IT WAS LOGGED AT `RUST::DEBUG` ON EVERY SEND. Both halves were wrong,
 * and measuring them is what found the defect underneath (2026-08-15):
 *
 *  - NOT on every send. The gateway's fanout already excludes the sender's own devices, so nobody
 *    receives their own frame live. It comes from the HISTORY REPLAY reading our own mailbox back -
 *    opening the DM on two peers with no send at all produced it once on each, and opening a
 *    channel produced none.
 *  - NOT `DEBUG` at the source. `mls-core` logged it at `error!` and TWO web-only shims rewrote the
 *    level by re-matching the marker in the text. Native had neither, so the phone logged a real
 *    ERROR per own frame - and, because `decrypt_kind` had no arm for it either, queued that frame
 *    in `pending_mls_messages` for three retries it could never pass.
 *
 * It is now classified at the throw and logged at DEBUG on every platform, so nothing emits the raw
 * line on a current bundle. THE RULE STAYS ANYWAY, and not for the mixed fleet: `setupMessageHandler`
 * logs `[WELCOME] CannotDecryptOwnMessage … - ACK silencieux` from the TS side, on every platform, for
 * a Welcome addressed to another device - a live, permanent, deliberate emitter that has nothing to
 * do with the fix above. That line does not match `SEVERE` or `RAW_DECRYPT_FAILURE` and so would not
 * break `clean` on its own; what this rule does is keep it out of `classified` too, so it can never
 * stand in as proof that the classifier ran over a decrypt failure it never saw.
 *
 * The retiring condition is therefore NOT "the fleet is up to date" - it is that emitter being gone.
 * Check it before deleting this, and do not restate the fleet argument: it was written here once, on
 * the assumption that A1's older APK still produced the raw line, and A1's Rust log goes to logcat
 * rather than to the console it is observed through. One grep refuted it.
 */
const SEVERE_BUT_EXPECTED = /CannotDecryptOwnMessage/i;

/**
 * NORMAL ONLY WHERE A ROW PROVOKES IT, so these lines are NARRATION (a row names them) and never a
 * rule. Their group holds frames the delivery queue refused for lack of a conversation row, still
 * queued: those frames bring the missing epochs, so a member that lost a commit race, a Remove, a
 * pending Add or a gap replay does not replay past them and waits for their pull (#2414/#2416).
 *
 * TESTED BEFORE `NOTABLE`, because they all name an epoch and the generic `/epoch|GAP|.../` rule
 * would otherwise claim them in every row. A CC row with no refused frame queued must show them
 * UNEXPLAINED (`classify-selftest.mjs` pins it). The `…` after the id is optional: one spelling
 * names none.
 */
export const REFUSED_FOR_LACK_OF_ROW_NARRATION = [
  /^\[(?:REMOVE_MEMBER|COMMIT_RACE|PENDING)\] [0-9a-f]{8}(?:…|\.\.\.)? not caught up: frames refused for lack of a row are still queued and bring the missing epochs - their pull is asked, the tree is unconfirmed$/,
  /^\[GAP\] [0-9a-f]{8}(?:…|\.\.\.)? not replayed: frames refused for lack of a row are still queued and bring the missing epochs - their pull is asked$/,
  /^\[COMMIT\] [0-9a-f]{8}(?:…|\.\.\.)? refused concurrent_commit at epoch \d+: frames refused for lack of a row are still queued - no replay past them, nothing to rebuild on$/,
];

/** Console text that must be reported even though it is not an error - it means something happened. */
const NOTABLE = [
  /SecretReuse|out of bounds|Duplicate|silent ACK|ACK silencieux/i,
  // ALSO `SEVERE`, and here so it is EXPLAINED as well as accused. A replay that gave up is a named
  // cause with a known cost - see the `SEVERE` entry - and a line that is severe and unexplained at
  // once reads as "nobody has classified this", which is the one thing it is not.
  /\[WARN\] History replay failed for/i,
  // A FRAME NOBODY HANDLED, on a group whose whole point is that its frames are handled. The app
  // logs this to announce VERSION SKEW, and on 2026-08-20 it was printing it between two clients
  // running the same bundle - because the history reconciliation was probing distribution groups as
  // though they were conversations. It sat in `unexplained` for one run, which is one run too many:
  // the line is rare, it names a cause, and a named cause is a claim worth checking every time.
  /distribution frame of kind .* is not handled by this client/i,
  /epoch|GAP|out-?of-?sync|re-?add|welcome_request/i,
  /^\[WELCOME_REQ\] Welcome -> \S+ for \S+$/,
  // A WELCOME THAT RE-ADMITS A DEVICE TO A GROUP IT WAS EVICTED FROM (2026-08-26, GRP-4). Added
  // WITH the log line rather than after a run reported dirt for it, because the guard it belongs to
  // used to drop this Welcome as a redelivery: the line exists precisely to say that held is not
  // usable and that the re-admission was allowed through.
  //
  // NOTABLE and never BENIGN, and never `clean`-breaking. It is the repair working, so it must not
  // fail a check that did not ask for it - but it is also the visible end of an EVICTION that
  // happened earlier, and in any check that removed nobody that eviction is the finding. A reader
  // seeing this line should go looking for who committed the Remove.
  //
  // Pinned to the spelling, not to the `[WELCOME]` tag: that tag also carries the silent ACK of
  // `CannotDecryptOwnMessage` and the ordinary install, and forgiving the tag would forgive them.
  /^\[WELCOME\] [0-9a-f]{8}. held but EVICTED/,
  // PEER RECONCILIATION, WHICH IS NOT THE SAME THING AS READING THE MAILBOX. `GET
  // /api/mls/history/<groupId>` is a client fetching its OWN ciphertexts from the server and happens
  // on every conversation open; `history_request` is a client asking ANOTHER DEVICE to resend what
  // it is missing, and it only ever fires on a manifest desync - an unreadable frame, a replay that
  // gave up, a retention gap, a returning peer, the one-shot audit. None of those is part of sending
  // and receiving a message, so in a delivery check its presence is itself the finding: something
  // decided this device was out of sync. Never `clean`-breaking (a legitimate trigger must not fail
  // an unrelated check) but never silent either.
  //
  // The PROTOCOL's own five frame names, not the `[SYNC]` tag they are logged under: that tag also
  // carries group creation, bulk member addition and the WASM purge, so matching it would report
  // routine group work as a reconciliation and the signal would stop being read within one run.
  // A WELCOME ACTUALLY SENT IN ANSWER TO A welcome_request. The invitation-link join (GRP-4) and
  // every re-add come through here, so it is the mechanism WORKING - but somebody asked to be let
  // into a group, and in a check that invited nobody that is the whole finding. Never
  // `clean`-breaking, and deliberately in the SAME bucket as the `welcome_request` rule above that
  // it answers: a reader asking "who asked to be let in, and were they" must find both halves in
  // one place. It sat in `unexplained` until GRP-4 ran on 2026-08-23.
  //
  // Pinned to this ONE spelling and NOT written as a `^\[WELCOME_REQ\]` prefix: that tag also
  // carries a refusal, an abort on a missing KeyPackage, a kick-and-re-add, and `re-add suspended
  // (fix needed client-side)` - four failures a prefix rule would forgive in silence.
  /history_(request|bundle|digest|digest_request|pull)|\[HISTORY_RECONCILE\]/i,
  // THE COVERAGE LEG OF THAT SAME EXCHANGE, which postdates the rule above and was therefore the one
  // leg landing in `unexplained`. `sendHistoryCoverage` is sent LAST and ONLY when the responder's
  // window is NARROWER than what was asked for, and its own docblock says why it is load-bearing:
  // without it the asker sees an absence, and an absence cannot be told from "there is no more
  // history", so it either believes itself complete or re-asks the same peer for ever. A device
  // stating its own window is the mechanism working, and it belongs with the request and the bundle
  // it answers rather than three buckets away from them.
  //
  // PINNED TO THE SUCCESS SPELLING ALONE, the way the `[WELCOME_REQ]` rule above is and for the same
  // reason: this tag also carries `Unusable coverage from ...`, `Chase failed for ...` and `Could not
  // state our coverage to ...`, three failures a `^\[HISTORY_COVERAGE\]` prefix would forgive in
  // silence. Seen on DEL-1, 2026-09-05, on the owner's web client answering its own phone.
  /^\[HISTORY_COVERAGE\] Told \S+ we are complete only from \S+ in \S+$/,
  // A reconciliation that actually DELIVERED something, which the line above does not cover: that one
  // says a device decided it was out of sync, this one says a peer answered and the gap closed. It
  // was landing in `unexplained`, and it is the opposite of unexplained - it is the repair reporting
  // success, and in a delivery check its presence means something was already missing before the
  // check started.
  /message\(s\) caught up/i,
  // A CONVERSATION THAT DISAPPEARED BETWEEN A MESSAGE BEING BUFFERED AND THE BUFFER BEING FLUSHED.
  // The messages were accepted - the conversation was in the map when they arrived - and are then
  // dropped without being rendered or persisted, so nothing else will ever mention them. Notable and
  // not benign: whatever else a run is measuring, this line means it lost something.
  /vanished between buffering and flush/i,
  // A MUTATION THIS DEVICE REFUSED, and each of the three reasons says something different.
  //
  // `Refused an edit|a delete ... only the author may mutate it` is a peer sending a frame it had no
  // right to send - rare, and never routine. `Dropped an edit ... the row already holds a later one`
  // is two edits of one message CROSSING, which is the whole subject of MUT-18 and used to end in
  // permanent divergence. `a tombstone is final` is an edit arriving on a deleted row, which used to
  // put the deleted text back on screen.
  //
  // All three are the ordering and authorisation rules working, so none breaks `clean` - and all
  // three are NOTABLE rather than BENIGN because each one means two devices did something at once.
  // The middle one appeared in `unexplained` on the first run after the fix shipped (2026-08-22),
  // which is the correct place for a line nobody had classified yet.
  /\[MLS\] (Refused an edit|Refused a delete|Dropped an edit)/,
  // A LIVE MESSAGE ARRIVING FOR A CHANNEL THIS DEVICE HAS NOT LOADED. `channelEventHandler` only
  // opens a bubble for a channel already in `conversations`, so the row is dropped from the LIVE
  // path and appears on the next history load instead. That is the design, and it is why this is
  // not a failure - but it is also exactly what a lost message looks like from the outside, so it
  // is never silent: a check that asserts a live arrival and prints this instead has its answer.
  // Seen on W2 during COMM-12, for the arm's other community, while its channel was not selected.
  /Message received for an unknown channel/i,
  /forget|revoke|reset|corrupt/i,
  // A CONVERSATION DESTROYED AT ITS OWNER'S REQUEST - the only exit the product offers a row the
  // peer deleted, and the sibling of the `[DISCOVERY] ... kept` line in BENIGN. Notable and never
  // benign, on this file's own doctrine: a destruction is always shown, whoever asked for it, and
  // a check that did not ask for one has its answer the moment this appears.
  /^\[DELETE_LOCAL\] Local conversation deleted: [0-9a-f]{8}/,
  // THE SWEEP ACTUALLY DESTROYING SOMETHING. `[SYNC] WASM kept ...` is routine and sits in
  // `BENIGN`; this is its opposite branch, and the two must never share a rule. It fires when the
  // server confirms a group is a conversation row this device holds no membership in - correct
  // after a real exclusion or a retired salon group, and the single loudest symptom of
  // WP-GRAINE-1, where the same line deleted the key-distribution group on every connection.
  // Never `clean`-breaking, because a legitimate one must not fail an unrelated check - but
  // never silent: in a check that excluded nobody, its presence IS the finding.
  /^\[(SYNC|DISCOVERY)\] (WASM|MLS state) removed/,
  // THE CRYPTOGRAPHIC HALF OF A REVOCATION ACTUALLY FIRING - a remaining member's device finding
  // leaves in the tree that the roster no longer names, and committing them out. It is the whole of
  // WP-GRAINE-2 working, so it never breaks `clean`; but in a check that removed NOBODY its presence
  // means somebody was removed anyway, which is as serious as this campaign gets. It sat in
  // `unexplained` until COMM-3 made a real member leave, because the `BENIGN` entry for its quiet
  // sibling claimed another rule already covered it and no rule did.
  //
  // WRITTEN AGAINST `scopeLabel`, NOT AGAINST ONE SIGHTING. It produces exactly two forms -
  // `community <id>` and `salon <id> of <id>` - and the first spelling of this rule was
  // `\S+ [0-9a-f]+:`, which matches the community one and not the salon one. COMM-11 made a real
  // member lose a real salon and the line went straight back to `unexplained`, one commit after
  // this entry was added to stop exactly that. The quiet sibling in BENIGN has used `.+` all along.
  /^\[GRAINE\] (community|salon) .+: \d+ member\(s\) left but still hold a leaf - removing/,
  // A PRIVATE SALON THE VIEWER MAY NOT READ, SKIPPED RATHER THAN ATTEMPTED. Correct and necessary:
  // entering would publish a GroupInfo the server refuses, so the walk declines instead of learning
  // by failing what the access list already told it. It sat in `unexplained` on COMM-18's fifth run,
  // where W1 walks a campaign community holding private salons from earlier rows.
  //
  // `NOTABLE`, DELIBERATELY, AND NOT `BENIGN`. In a check whose whole subject is being let into a
  // private salon - COMM-22, COMM-23, every regrant row - this exact line naming the salon under
  // test IS the finding, and a rule that filed it as routine would have hidden WP-REGRANT-1 twice
  // over. So it is never `clean`-breaking and never silent, and its reader is expected to compare
  // the salon it names against the one the check is about.
  //
  // ITS SIBLING BRANCH IS DELIBERATELY NOT MATCHED. The same line ends `no MLS client on this load`
  // when the walk ran without one, and that is a different fact entirely - not "may not read this"
  // but "could not have read anything" - so it belongs in `unexplained` where a walk that decided
  // nothing belongs. The product prints one sentence with two tails precisely so the two cannot be
  // confused, and a rule stopping at the shared prefix would undo that.
  /^\[GRAINE\] private salon [0-9a-f]{8} of [0-9a-f]{8} not entered: the server says this viewer has no access to it/,
  // A COMMIT BEING APPLIED - the group's membership moved, which is the one thing this campaign
  // watches hardest. `[QUEUE] Processing message` is routine and sits in BENIGN; a Commit is not the
  // same claim and must never share its rule. Never `clean`-breaking, because a join or a departure
  // legitimately produces one - but in a check that moved nobody, its presence IS the finding.
  /^\[QUEUE\] Processing Commit group=/,
  // THE FRAMES A COMMIT HELD BACK, DRAINED once it releases the MLS lock (#2471, new in 1.4.1-alpha.5,
  // `BaseMlsService.resumeFramesHeldByCommit`). A commit's own tail: reported for the reason a commit
  // is, never routine. It is printed only when work is runnable, so a count of 0 is not its shape.
  /^\[QUEUE\] the commit of [0-9a-f]{8}\.\.\. released the MLS lock - draining the [1-9]\d* frame\(s\) it held back$/,
  // ...and the loan itself (`mlsPerGroupScheduler.ts`, #2471): another group's frame applied under a
  // commit's pending answer, or its own group's put back until the commit is answered. The two
  // designed branches only - `refused to lend` and `released while its loan was still open` are faults.
  // `the commit of X has its answer - waiting for the frame applied under its loan` is NOT here: it
  // is the open backlog P3 (DEV-6) whose cause is unread, so it stays dirt until it is read.
  /^\[MLS_LOCK\] a frame of \S+ is applied while the commit of \S+ awaits its answer$/,
  /^\[MLS_LOCK\] a frame of \S+ waits for the commit of \S+ - put back, applied after it$/,
  /decrypt(ion)? (error|failed)/i,
  // AN OUTBOX THAT DID NOT EMPTY. `[OUTBOX] Queued` and `Flushing` are routine and sit in `BENIGN`;
  // this line is the flush REPORTING LEFTOVERS, and the two are not the same claim. It fired once in
  // thirteen checks on 2026-08-14, inside MSG-7's thirty-message burst, where a transient backlog is
  // expected - so it is reported and does not break `clean`. It must never be filed as routine: an
  // outbox that stays non-empty is exactly how a message is lost without anything else complaining.
  /^\[OUTBOX\] \d+ entr(y|ies) still queued/,
  // AN ENTRY WAITING OUT ITS BACKOFF after a failed attempt (`outbox.ts`): the sibling of the
  // `transient failure` before it, and the same claim - an entry that did not leave. Reported, never
  // routine, for the reason above. Met on DUP-5's alpha.4 run, an Add's unknown outcome holding a send.
  /^\[OUTBOX\] [0-9a-f]{8}… skipped, backing off for -?\d+ms \(attempt \d+\)$/,
  // THE DELETE THAT ARRIVED ONE INSTANT TOO LATE - the sibling of the `BENIGN` withdrawal line. The
  // entry was already in flight, so the peers will have the text and the delete has to travel as a
  // `delete_message` event instead. NOTABLE rather than benign because it is the race MUT-19 exists
  // to bound: the cancellation and the broadcast are two different mechanisms, and which one ran
  // decides what the peer sees. It does not break `clean` - losing that race is a legitimate
  // outcome, correctly handled - but a run must never report it as the cancellation.
  /^\[OUTBOX\] [0-9a-f]{8}… withdrawn while it was already being sent/,
  // THE APP DECLARING A LOSS, which is a different claim from the frame that failed to open. The
  // `[MLS] LOST frame` line is `SEVERE` and breaks `clean` on its own; this one is the decision that
  // followed it, and it is kept visible because a reconciliation with no lost frame above it would
  // mean something else entirely triggered a repair.
  /^\[MLS\] Frames are being lost in /,
  // THE SEND RATCHET BEING REPAIRED AT LOAD - the burn. It says this device came back on a snapshot
  // that predated frames it had already put on the wire, and that the generations were made up
  // before anything could send. NOTABLE and not benign, for two reasons that pull the same way: it
  // proves the reload landed inside the checkpoint window, which is the premise `burn.mjs` needs and
  // cannot otherwise observe; and OUTSIDE a deliberate reload, a device repairing its own ratchet is
  // a device that was killed mid-checkpoint, which is worth seeing. `clean` is untouched - the repair
  // succeeding is not a fault, and the fault it prevents (`[MLS] LOST frame`) is SEVERE on its own.
  /^\[MLS\] Restored state for \S+ was \d+ generation\(s\) behind/,
  // The same repair reporting that it could NOT run for a group, or that the count it was given is
  // impossible. Separated from the line above because they call for opposite readings: one is the
  // mechanism working, these are it declining to, and a run should never mistake the second for the
  // first. Neither breaks `clean` - a group this device has left is an ordinary entry to find in the
  // ledger - but both must be read.
  /^\[MLS\] Could not burn \d+ generation\(s\) for /,
  /^\[MLS\] Send ledger for \S+ claims more than \d+ unpersisted frames/,
  // The reconciliation ANSWERING. `same state ... nothing to do` is the good outcome and it is still
  // notable, because in a delivery check the exchange should not have been needed at all - a run
  // full of these is a run where something keeps deciding it is out of sync (WP-FALSELOSS-2).
  /^\[HISTORY_REQ\] .* (same state as|nothing to do)/,
  // THE SAME ANSWER WHEN THE STORES ARE NOT IDENTICAL: what this device will send, and what it must
  // pull. Classified from the site (`actions.ts`, one template) rather than from the sighting, so
  // both of its variants land here - the trailing `(identical stores)` is the good outcome and reads
  // like the rule above it. NOTABLE for the reason that one is: in a delivery check the exchange
  // should not have been needed at all, and a run full of these is a run where something keeps
  // deciding it is out of sync (WP-FALSELOSS-2). It never breaks `clean` - a real diff is the
  // mechanism doing its job - but it is never routine either.
  /^\[HISTORY_REQ\] \S+\.\.\. diff with \S+: \d+ to send, \d+ to pull( \(identical stores\))?$/,
  // THE 2b DECISION, PER ADDRESSED ANSWER (`historyEntitlement.ts`, 1.4.x): what an answer to one
  // reader withheld and kept. Read on CC-2..4 (2026-10-25), every member answering a newcomer writes
  // it. NOTABLE, not benign: `kept 0` to a long-standing member would be the finding, and the counts
  // travel with any dirty row that needs them. The other spellings of the tag stay unclassified.
  /^\[HISTORY_ENTITLEMENT\] [0-9a-f]{8}… - answer addressed to [0-9a-f]{8}, filtered on .+: withheld \d+, \d+ undated within \d+ min of one, \d+ undatable; kept \d+$/,
  // THE ADMISSION GATE WAITING FOR A GROUP TO DRAIN (`BaseMlsService.isGroupDrained`, a `debug`
  // decision line): the evidence it stands on, printed when it does NOT hold - a pull still in
  // flight right after a reload, typically. `observeWhenDrained` resolves it; DUP-1 met it on the
  // invariant's reload (2026-10-25). Notable, never dirt: it names why an observation waited.
  /^\[QUEUE\] group [0-9a-f]{8} not known drained: pulled=(?:true|false) pulling=(?:true|false) socket=(?:true|false) idle=(?:true|false)$/,
  // THE FOUR WAYS THE ANSWER ENDS WITHOUT SENDING ANYTHING, classified from the SITE and all at once.
  // `actions.ts` writes eight `[HISTORY_REQ]` spellings and exactly two of them had a rule - the two
  // above - so the campaign was meeting the other six one run at a time and paying a triage for each.
  // GRP-10 was the sighting that made it worth reading the whole tag: pass 2 of 2026-08-25 went
  // PASS-DIRTY on `no probe`, with its own assertion held.
  //
  // The first two are the responder declining a group it cannot speak for: not in the local MLS tree,
  // or locally deleted. Correct refusals, and they must stay visible - a device asked for history
  // about a group it does not have is a routing statement, not a delivery one.
  /^\[HISTORY_REQ\] \S+\.\.\. not local - cannot serve history, skip$/,
  /^\[HISTORY_REQ\] \S+\.\.\. not active locally - skip$/,
  // The other two are a RENDEZVOUS THAT TIMED OUT: the election named this device, and the peer never
  // sent the probe (or the digest asked of it) inside `DIGEST_TTL_MS`. Forgiven because the responder
  // cannot invent a probe and the asker re-asks on its next edge - `awaitProbe` returns null only
  // after 60 s with nothing set aside, and giving up is the correct end of the exchange.
  //
  // FORGIVEN, NOT UNREAD, and the distinction this bucket cannot draw is named rather than buried: a
  // THROTTLED background tab and a DRIVEN client that failed to probe write the same line. What
  // separates them is not in the line - it is the identity the line carries, read against the
  // preflight's `FLEET` note, which lists the devices online that the run does not drive. The
  // 2026-08-25 sighting resolved that way in seconds and had cost a session before the note existed.
  /^\[HISTORY_REQ\] no probe from \S+ for \S+\.\.\. - nothing to answer$/,
  /^\[HISTORY_REQ\] \S+\.\.\. asked \S+ to describe itself, no digest came$/,
  // THE EIGHTH SPELLING IS DELIBERATELY RULELESS, and it is named here so nobody completes the set by
  // accident: `[HISTORY_REQ] ... store unreadable - staying silent so another member answers` (two
  // sites, one spelling) is a FALLBACK, and a fallback is a signal, never a path. Reaching it means
  // this device could not read its OWN history store, and the repair it declines is then owed to some
  // other member who may not have the messages. It must break `clean`, and it never has yet.
  // A STALE `pending` INVITATION ROW BEING RECONCILED, IN THE THREE LINES IT TAKES. The server still
  // lists a device as invited whose leaf is ALREADY in the MLS tree, so the sweep tries the Add,
  // OpenMLS declines it (`members.rs`, `any_already_member` -> `ALREADY_MEMBER`), and the caller
  // promotes the row to `active` so the server stops re-serving it on every login. Convergent and
  // self-limiting: once per stale row, then never again - which is exactly why it appeared 1-in-5
  // twice (GRP-5 on 2026-08-23, GRP-3 on 2026-08-24) and looked non-reproducible both times.
  //
  // `notable`, all three: the header only prints when there IS work (`length === 0` returns early),
  // so none of them is routine, and a run should be able to see a membership row that had drifted.
  // They do not break `clean` - the repair is the mechanism working.
  //
  // THE RUST WARN IS THE ONE WORTH READING, and it is classified rather than quietened because it
  // names something real: the JS pre-check ahead of it asks the SERVER's device list whether the
  // leaf is in the tree, while the fact it wants is local to OpenMLS. Filed P2 in
  // docs/wiki/backlog.md; classified here because the repair itself is correct and must not fail a
  // phase that merely inherited a drifted row.
  /^\[PENDING\] \d+ pending invitation\(s\) to process$/,
  /^\[RUST::WARN\] Skipping KeyPackage already a member of the group$/,
  /^\[PENDING\] \S+ already a member of \S+ - invitation fulfilled, marked active$/,
  // THE SAME DRIFT SEEN FROM THE TREE INSTEAD OF THE REGISTRY, and the third spelling of "the guard
  // held" this family has cost a pass. `actions.ts:225` asks `leafIsInLocalTree` - deliberately the
  // TREE and not the server's device list - and skips the Add when the leaf is already there,
  // because re-adding invalidates the queued Welcome and produces the kick+re-add churn its own
  // comment was written to end. There is a unit test on it
  // (`actions.pendingInvitations.test.ts`), so this is a guaranteed path, not an accident.
  //
  // `notable` for the family's reason: the skip is correct, but reaching it means a `pending` row
  // outlived the tree membership it describes, and a reader should see that. Landed in
  // `unexplained` on GRP-5, pass 3 of 5, 2026-08-24 - the intermittence is just whether such a row
  // happens to be pending when the sweep runs, which is why it read as non-reproducible.
  /^\[PENDING\] \S+ already in tree for \S+ - skip \(will join via queued Welcome\)$/,
  // THE SWEEP DECLINING TO ACT ON A GROUP WHOSE LOCAL STATE IS NOT THERE YET, which is the fourth
  // spelling of "the guard held" in this family. `actions.ts:164` reaches it when the conversation
  // EXISTS locally but is not `active`, or is missing from local WASM: an `active:false` placeholder
  // means a Welcome is already in transit from the queue, so re-sending a `welcome_request` would
  // invalidate the one in flight. The branch above it - conversation absent ENTIRELY - is the one
  // that does send it, and that asymmetry is the whole point of the line.
  //
  // `notable`, not benign: the skip is correct and self-limiting (the next sweep finds the group
  // ready), but reaching it means a pending invitation and the local group state disagreed about
  // whether this device is in yet, and a reader should see that. Landed in `unexplained` on GRP-8,
  // pass 2 of 5, 2026-08-25 - intermittent for the family's usual reason: it depends on whether a
  // sweep happens to run inside the window where a Welcome is queued but not yet applied.
  /^\[PENDING\] Group \S+: local conversation not ready - skip$/,
  // THE REST OF THE `[PENDING]` SWEEP, ENUMERATED ONCE, FOR THE REASON THE BLOCK BELOW ALREADY
  // LEARNED. `processPendingInvitations` has EIGHTEEN log lines under this tag and this campaign was
  // meeting them one spelling per run: `already in tree` on GRP-5 pass 3, `local conversation not
  // ready` on GRP-8 pass 2, `lock held by another device` on GRP-4 pass 3 - three passes spent
  // reporting three spellings of "the guard held". So the site was read whole (actions.ts:119-336)
  // and every line placed deliberately, its CURRENT bucket measured rather than assumed:
  //
  //   notable      - the seven below, plus `N pending invitation(s)`, `already a member`, `already
  //                  in tree` and `local conversation not ready` above, plus `absent locally ->
  //                  welcome_request sent` and `WrongEpoch ... - checking...`, which the generic
  //                  `/epoch|...|welcome_request/` rule already claims. A guard that held, a
  //                  convergent repair, or the sweep's own success line.
  //   unexplained  - four, deliberately ruleless and pinned that way in classify-selftest.mjs:
  //                  `Error fetching pending invitations` (the sweep returned having processed
  //                  NOTHING), `KeyPackage retrieved via fallback (> 30 days)` (a fallback reached
  //                  is a signal the primary path failed - same decision as the WELCOME_REQ site's
  //                  identical line), `Kick error` (an error inside a destructive repair) and `Add
  //                  error` (the catch-all: an unknown error class that left a device unadded).
  //
  // THE ACCIDENT THIS BLOCK INHERITED IS FIXED AS OF 2026-08-30, in the LINE and not in the rule.
  // `Non-recoverable error for X: <errStr>` reached `notable` only because the generic `epoch` rule
  // matched words the error carried, and `errStr.slice(0, 100)` could cut them off - one log call,
  // two buckets, chosen by string length. It also lied about itself: it sat in the WrongEpoch
  // branch, whose own comment says the next cycle retries. The line now says that, carries no raw
  // error text, and has an anchored rule below. The two old spellings stay pinned in the selftest
  // until A1 runs a build emitting the new one.
  //
  // A DEFINITE `false` FROM THE SERVER, then a bounded cleanup of that group's invitation rows.
  // `notable`: the retention is correct, but a group the server disowns while invitations for it are
  // still pending is exactly what a DEL row wants to see.
  /^\[PENDING\] Group \S+ deleted or absent from server - cleaning up invitations$/,
  // THE ADD LOCK HELD BY THE OTHER DEVICE. Two clients swept the same group at once and one of them
  // stood down rather than racing a second Add commit into the same epoch - which is the lock doing
  // precisely its job (ADD_LOCK_TTL_SEC). Self-limiting: the loser's next sweep finds the work
  // done. `notable` because in a two-client rig it names a real concurrency, and a check that
  // invited nobody should not be seeing it at all. Landed in `unexplained` on GRP-4, pass 3 of 5,
  // 2026-08-25.
  /^\[PENDING\] Group \S+: lock held by another device - skip$/,
  // A PENDING ROW FOR A DEVICE THAT NO LONGER EXISTS. Both device lookups came back empty, so the
  // membership row is deleted instead of retried for ever. `notable`, like every repair in this
  // family: correct, convergent, and evidence that a row outlived its device.
  /^\[PENDING\] Device \S+ not found \(deregistered\) -> cleanup$/,
  // THE SWEEP'S SUCCESS LINE - a Welcome actually served to a pending device. Not benign: nothing
  // logs it unless the sweep did real MLS work, and a phase that invited nobody wants to see it.
  //
  // `pour` IS BEING SPELT IN ENGLISH AS OF 2026-08-25 (dev-facing strings are English, CLAUDE.md);
  // both spellings match here because the fix reaches W1/W2 only on the next deploy, and the
  // classifier has to be right on both sides of it.
  /^\[PENDING\] Welcome \u2192 \S+ \(user: \S+\) (?:pour|for) \S+$/,
  // THE FIFTH SPELLING OF "THE GUARD HELD", reached from the ERROR path rather than a pre-check:
  // the Add threw `DuplicateSignatur`, so the key was already in the tree. Nothing is kicked since
  // 2026-10-22: the tree is read again, a leaf of this identity means the invitation is fulfilled,
  // and any other holder of the key is a `console.error` judged on its own - so this line is `notable`.
  /^\[PENDING\] \S+ already in MLS tree of \S+$/,
  // THE WrongEpoch RACE RESOLVING ITSELF: the concurrent commit had already added this device, so
  // the membership reads `active` and the sweep stops. `notable` - the race is real and self-
  // healing, which is a thing to see rather than a thing to fail on.
  /^\[PENDING\] \S+ already active - skip$/,
  // THE WrongEpoch RACE NOT YET RESOLVED, which is the same race one line earlier seen from its
  // other side: the membership still does not read `active`, so the sweep leaves the invitation
  // for the next cycle. `notable` for the same reason - real concurrency, self-healing.
  //
  // IT WAS SPELT `Non-recoverable error for X: <errStr>` UNTIL 2026-08-30, which was wrong about
  // every word of the branch it sat in, and it reached `notable` only because the generic `epoch`
  // rule matched words the ERROR TEXT carried - `errStr.slice(0, 100)` could cut them off and drop
  // the identical event into `unexplained`. Both old spellings stay pinned in the selftest for the
  // same reason `pour|for` does above, and one more: A1 EMBEDS its frontend, so it keeps emitting
  // the old line until an APK carrying this build is installed, while W1/W2 change at the next
  // deploy. They may be dropped once A1 runs a build with this line.
  /^\[PENDING\] Epoch moved under the Add for \S+ in \S+ - invitation still pending, next sweep retries$/,
  // THE SWEEP'S TALLY, guarded on `totalWelcomes > 0`, so it prints only when Welcomes really went
  // out. `notable` for that reason: it is never routine.
  /^\[PENDING\] \d+ Welcome\(s\) sent\.$/,
  // -- A COMMIT RACE LOST AND ANSWERED (#2416 Add, #2414 Remove; CC and SETTLE, 2026-10-25) --------
  //
  // The expected, necessary outcomes of a race, taken VERBATIM from the two pull requests and
  // anchored end to end: an Add abandoned before its stage (the reasons are the whole of
  // `AddAbortReason`), a refused commit rebuilt on the tree that won (`rebuildableRefusal` returns
  // only `epoch-moved` or `seat-claim-overtaken`), the commit log read after a `concurrent_commit`,
  // and a Remove that found its target already gone. NOTABLE: nothing failed, and a reader following
  // a race wants each step. The `epoch`-carrying ones reached `notable` already through the generic
  // rule, by accident of a word - these say it on purpose. The two `concurrent_commit` WARNINGS (the
  // log could not be applied, or not read) are pinned too: the sync watchdog owns what they leave,
  // and the line is the evidence of handing it over.
  /^\[PENDING\] Add of \S+ to [0-9a-f]{8}\.\.\. abandoned before its stage \((?:tree-unconfirmed|not-a-member-device|invitation-withdrawn|removed-meanwhile|premise-unreadable)\) - nothing committed$/,
  // A member's invitation abandoned before its stage says so in its ONE outcome line (TOK-2's fix,
  // `narrateBulkAddition`): the refusal its `AddAbortedError` maps to, and the error itself. A person
  // who left during a rebuild is a race and notable everywhere; a refused ADMISSION (`not-admitted`,
  // an ask settled first) is forgiven only in the rows that play it, at info
  // (`admissionMemberNarration`).
  /^\[GROUP\] an invitation added nobody \((?:tree-unconfirmed|commit-race-lost)\) in [0-9a-f]{8}\.\.\.(?: \(the invitation lost at epoch \d+, re-planned\))?: AddAbortedError: The Add in [0-9a-f]{8}\.\.\. was abandoned before its stage \((?:tree-unconfirmed|premise-unreadable)\): .+$/,
  /^\[GROUP\] an invitation added nobody \(removed-meanwhile\) in [0-9a-f]{8}\.\.\.(?: \(the invitation lost at epoch \d+, re-planned\))?: AddAbortedError: The Add in [0-9a-f]{8}\.\.\. was abandoned before its stage \(removed-meanwhile\): \S+(?:, \S+)* left the roster or the tree while the Add was (?:rebuilt|kept)$/,
  /^\[\w+\] Tree of [0-9a-f]{8}\.\.\. not confirmed at the server's epoch, cannot say whether \S+ is a member - nothing added$/,
  /^\[COMMIT_RACE\] [0-9a-f]{8}\.\.\. .+ was refused \((?:epoch-moved|seat-claim-overtaken), now epoch \d+\) - rebuilding on the tree that won$/,
  /^\[COMMIT\] [0-9a-f]{8}\.\.\. refused concurrent_commit at epoch \d+: read the commit log, \d+ commit\(s\) applied, now epoch \d+$/,
  /^\[COMMIT\] [0-9a-f]{8}\.\.\. refused concurrent_commit at epoch \d+: the commit log is ahead \(\d+\) and could not be applied \(now \d+\) - left to the sync watchdog: .+$/,
  /^\[COMMIT\] [0-9a-f]{8}\.\.\. refused concurrent_commit at epoch \d+: the commit log could not be read - nothing to rebuild on: .+$/,
  /^\[REMOVE_MEMBER\] [0-9a-f]{8}… [0-9a-f]{8} holds no leaf at epoch \d+ - nothing to commit$/,
  /^\[REMOVE_MEMBER\] [0-9a-f]{8}… [0-9a-f]{8} removed from the tree, now epoch \d+$/,
  /^\[REMOVE_MEMBER\] [0-9a-f]{8}… the Remove of [0-9a-f]{8} was refused \((?:epoch-moved|seat-claim-overtaken), now epoch \d+\) - re-reading the tree$/,
  // -- THE `[QUEUE]` WELCOME BUFFER AND THE FRAMES LEFT BEHIND, read whole (2026-08-25) ----------
  //
  // Read the same way `[PENDING]` above was: every line of the site placed in one pass, because a
  // run finds spellings ONE AT A TIME and each one costs a PASS-DIRTY before it is placed. GRP pass
  // 5 landed the first two of these in `unexplained` on GRP-1; the other five were placed with them
  // rather than left for the next five passes to discover.
  //
  // The site is `mlsPerGroupScheduler.ts` (the buffer) and `BaseMlsService.refetchFramesLeftBehind`
  // (the frames the server still holds). Everything here is a frame that arrived before the group
  // could read it - which is routine on a Welcome, and a finding in a check that joined nobody.
  //
  // Deliberately ruleless, so they stay `unexplained` and break `clean`: the four `console.error`
  // siblings (`Error processing message`, `Welcome failed for group=... - NOT ACKed`, and the two
  // bulk-ingest observer failures) already break it as `errors`, which is the bucket that names a
  // loss. Nothing below is allowed to forgive them.
  //
  // A frame arriving while its Welcome is still in flight. The buffer is what stops it being
  // decrypted against a group the client does not hold yet, so this is the mechanism working -
  // `notable` because it can only happen while a join is open, and a check that opened none has a
  // finding here.
  // One line per window since 2026-10-14 (it was one per frame); the count is on the release line.
  /^\[QUEUE\] Buffering messages for group \S+ behind its Welcome - the count is reported when the Welcome ends$/,
  // THE THREE WAYS THAT WINDOW CLOSES, and they are the complete set: `Welcome complete` and
  // `Welcome failed` from the handler, `stranded buffer` from the sweep that refuses to leave a
  // bucket nobody will drain. One rule, because all three mean "the buffer gave its frames back";
  // the `reason` word is what says which, and it is kept in the line rather than in three rules.
  //
  // `notable`, not benign, for the count: a re-queue of N frames is N messages that did not render
  // when they arrived, and the number is the thing worth reading.
  /^\[QUEUE\] (?:Welcome complete|Welcome failed|stranded buffer): re-queued \d+ buffered message\(s\) for \S+$/,
  // THE OTHER HALF OF THAT LEDGER - A FRAME BEING SET ASIDE, which is where the re-fetch below gets
  // its list from. `UnackedReason` has exactly two values and each is noted at its own site, but
  // only ONE of the two lines had a rule: `unknown-group`'s read `[BUFFER] welcome_request sent
  // for unknown group ...` and was claimed INCIDENTALLY by the generic `/...|welcome_request/i`
  // keyword above, on the strength of a word (the line now says `recovery started`, since it announced
  // a send that had not happened, and has its own rule below). `absent-conversation`'s carries no such word, so the
  // identical event in the other half of the same type stayed `unexplained` - GRP-7 pass 3 and
  // GRP-8 pass 5, 2026-08-25, both `PASS-DIRTY` with their assertions held.
  //
  // `notable`, matching the re-fetch that discharges it: the frame is DEFERRED, not lost, and what
  // discharges it is an event rather than a clock (`refetchFramesLeftBehind` replaced a 15-second
  // timer for exactly that reason). A frame that is never discharged is not this line's to report -
  // `[History] permanently undecryptable` is `SEVERE` and names a real loss.
  /^\[MLS\] Message for absent conversation \S+ - retry after restore$/,
  /^\[BUFFER\] recovery started for unknown group \S+$/,
  // THE FRAMES EARLIER DRAINS LEFT UNACKNOWLEDGED, asked for again now that the reason they could
  // not be read is gone. Triggers and reasons are enumerated rather than left to `\S+`: the reasons
  // are the whole of `UnackedReason` (`unackedFrames.ts`), joined by ` + ` when one pull serves
  // several, and the triggers are the five call sites of `refetchFramesLeftBehind`. A new one
  // appearing must land in `unexplained` - it did on 2026-10-25 (GAP-1, alpha.3): `conversation rows
  // seeded`, the boot re-fetch #2408 added, plus two keyed sites the list had never named.
  /^\[QUEUE\] (?:conversations restored|welcome processed|conversation rows seeded|conversation [0-9a-f]{8}… now exists|key group [0-9a-f]{8}\.\.\. identified): re-fetching for \d+ group\(s\) left behind as (?:unknown-group|absent-conversation|behind-refused-backlog|unscoped-distribution-group)(?: \+ (?:unknown-group|absent-conversation|behind-refused-backlog|unscoped-distribution-group))* \[[^\]]*\]$/,
  // THE SAME RE-FETCH DECLINING TO RUN, because the socket is closed and the reconnect pull covers
  // it. `notable` deliberately: the fetch that was owed did NOT happen, and the thing that makes
  // that safe is a pull in another mechanism entirely. It already reached `stateChanges` through
  // the generic reconnect rule, which is an accident of the word - the rule here is the intent.
  /^\[QUEUE\] (?:conversations restored|welcome processed|conversation rows seeded|conversation [0-9a-f]{8}… now exists|key group [0-9a-f]{8}\.\.\. identified): socket closed, the reconnect pull covers it$/,
  // THE POST-WELCOME COOLDOWN DECLINING TO DO HARM. A `welcome_request` arrived for a device we
  // served seconds ago; it is still decrypting the Welcome and its history bundle, and kicking now
  // would evict a freshly-added leaf into `UseAfterEviction` on its first send. So it skips.
  //
  // `notable` rather than benign: reaching it means a device asked to be let into a group it was
  // already being let into, and in a check that invited nobody that is the finding. Landed in
  // `unexplained` on GRP-4, 2026-08-24.
  /^\[WELCOME_REQ\] \S+ Welcome sent \d+s ago - still joining, skip$/,
  // THE REST OF THE GUARDS AT THAT SITE, ENUMERATED ONCE. `handleWelcomeRequest` has NINETEEN log
  // lines under this one tag and a run finds them one at a time, which is how GRP-4 spent two
  // passes reporting a different spelling of "the guard held". So the site was read whole
  // (actions.ts:753-975 plus sessionAuth.ts:987) and every line placed deliberately:
  //
  //   notable      - the six below plus `Welcome -> `, `leaf in MLS tree - remove + re-add in one commit` (claimed
  //                  by the generic `re-?add` rule) and `re-add suspended`. A guard that held.
  //   unexplained  - the ten that are a refusal, an abort, an error, or the >30-day KeyPackage
  //                  FALLBACK. Deliberately ruleless, and pinned that way in classify-selftest.mjs
  //                  so a later prefix rule cannot forgive them: a fallback reached is a signal
  //                  that the primary path failed, and a device left unserved is a finding.
  //
  // Enumerated rather than taken as a `^\[WELCOME_REQ\]` prefix, for exactly that reason.
  /^\[WELCOME_REQ\] Request from self \(\S+\.\.\.\) - ignored$/,
  /^\[WELCOME_REQ\] No ready conversation for \S+\.\.\. - deferring$/,
  /^\[WELCOME_REQ\] \S+\.\.\. not ready yet - deferred$/,
  /^\[WELCOME_REQ\] Already in progress for \S+ - skip$/,
  /^\[WELCOME_REQ\] Lock busy for \S+ - another device in progress, skip$/,
  /^\[WELCOME_REQ\] \S+ already a member of \S+\.\.\. - skip$/,
  // A DESTRUCTIVE ACTION CORRECTLY REFUSED - the durable rule working, not a fault. The purge is
  // gated on knowing the server list is trustworthy, and `fetchOk=false` says it is not, so nothing
  // is deleted. Reported rather than silenced: outside a deliberate cut, a client that cannot fetch
  // its own group list is a finding, and `ignoringOfflineCut` is what forgives it inside one.
  /^\[SYNC\] WASM purge skipped - server list unreliable/,
  // THE FALSE-LOSS RACE HAPPENING AND BEING HANDLED. A history page is assembled by checking each
  // row against `seenCipherHashes` and only THEN decrypted; live delivery can read one of those very
  // frames in between. This line is the re-ask at the verdict catching exactly that, and saying so:
  // "not a loss". It is the SUCCESS path of the fix that closed WP-FALSELOSS-1 (`2ff864f9`), so it
  // must never break `clean` - but it is not routine either, because it needs a real race to fire,
  // and seeing it is how we know the fix is live on the device that logged it.
  //
  // NOT widened to `^\[History\]`: the sibling verdict of the SAME branch - "frame never read here
  // and unreadable for good" - is SEVERE, and a prefix rule would forgive the loss along with the
  // non-loss. The two are one `if` apart in `history.ts` and opposite in meaning.
  /^\[History\] frame already read live while this page was decrypting/,
  // AN OUTBOX FLUSH SKIPPED BECAUSE LEADERSHIP WAS NOT DECIDED YET - see backlog, P2. `isTabLeader`
  // is `false` until the Web Lock resolves, and `runFlush` reads that as "another tab is the
  // leader", so a flush in the boot gap is delegated to a leader that may not exist and nothing is
  // rescheduled. Observed on A1 (2026-08-15, after a reload) and on W1 (READ pass 4, at its `goto`).
  //
  // FORGIVING THIS DOES NOT FORGIVE A GENUINE LEADERSHIP FAILURE, which was the stated reason for
  // leaving it unclassified after the first sighting. A tab that really lost the election also emits
  // `[TAB] Another tab is active`, `[TAB] Race election` or `[TAB] Promoted to leader` - none of them
  // classified anywhere here, so all three still land in `unexplained` and break `clean`. The
  // absence of those lines beside this one is precisely what identified the boot gap.
  // Since 2026-11-10 the follower says it ONCE per page (`saidFollowerHandsOver`, outbox.ts), in
  // this wording; the old one is kept for logs of earlier builds.
  /^\[OUTBOX\] Flush skipped - follower tab/,
  /^\[OUTBOX\] Follower tab - every flush is asked of the leader tab/,
  // THE RESUME DECLINING ON A SOCKET THAT DISAGREES WITH OUR FLAG - and ONLY then. Both answering
  // `true` is the ordinary case (a tab hidden and shown again over a live socket) and sits in
  // `BENIGN`; `socket=false` or `socket=null` beside `flag=true` means our own state lagged the
  // socket's, and a resume that declines to reconnect on stale state is how a client sits offline
  // while believing otherwise. The two spellings are one line apart in the log and a world apart in
  // meaning, which is the whole reason it prints both answers (WP-RECONNECT-2).
  /^\[LIFECYCLE\] Resume: already connected \(flag=true, socket=(false|null)\)/,
  // A GOVERNANCE REFUSAL, in the app's own words - the community would be left with no
  // administrator. NOTABLE rather than BENIGN and rather than an error: it is the rule working, so
  // it must not break `clean` in the check that provokes it (COMM-19), and it must never be silent
  // anywhere else, because an unprovoked one means somebody tried to leave and could not.
  //
  // Matched on the distinctive half of the sentence rather than the whole, which is prose the
  // product may reword; the CODE behind it (`WORKSPACE_WOULD_HAVE_NO_ADMIN`) never reaches the log.
  /se retrouverait sans administrateur|would be left with no administrator/i,
];

/**
 * Attaches every observation domain. Call before the action, not after.
 *
 * `Page` is enabled for one reason: `Page.frameNavigated` on the main frame is the only DOCUMENT
 * REPLACEMENT event that arrives exactly once per navigation, and {@link ignoringNavigation} needs
 * to count them. `Runtime.executionContextsCleared` looks like the same thing and is not - measured
 * on 2026-08-15, three navigations produced three `frameNavigated` and SIX `executionContextsCleared`.
 */
export async function watch(cx, label) {
  await cx.send('Runtime.enable');
  // THE iPHONE'S WEBVIEW SPEAKS WEBKIT'S PROTOCOL, which has no `Log` domain: its console arrives as
  // `Console.messageAdded`, translated at the read by `fromWebKit`. Asked of the PAGE, not of a port
  // or a device name, because the page is what knows which engine it runs on.
  const ua = await evaluate(cx, 'navigator.userAgent').catch((err) => {
    console.log(
      `[watch] ${label}: user agent unreadable (${String(err?.message ?? err).slice(0, 120)}) - attaching as Chromium`
    );
    return '';
  });
  await cx.send(isWebKitAgent(ua) ? 'Console.enable' : 'Log.enable');
  await cx.send('Network.enable');
  await cx.send('Page.enable');
  // WHAT THE PAGE SAID BEFORE THIS WINDOW OPENED IS SET ASIDE, NOT DROPPED. A revived seat is
  // watched only once its PIN is cleared (`reviveSeat`), and the unlock is what starts the history
  // catch-up - so the first lines of that catch-up, the ones a lost seen-mark turns into a false
  // `frame never read here` accusation (KILL-2), were logged before `watch()` and discarded here.
  // The window itself is unchanged (the classifier never reads this); `consoleSinceAttach` does.
  // FIRST WATCH ONLY, CONSOLE ONLY: see `firstGapOf`.
  cx.beforeWindow ??= firstGapOf(cx);
  cx.events.length = 0;
  // THE ARCHIVE `report` FILLS AS IT DRAINS. Classifying consumes `cx.events` on purpose - a
  // second report must cover only what happened since the first - but the RAW log has to survive
  // it, or `consoleLines` answers nothing to whoever asks after the verdict. COMM-25 printed
  // "0 console lines" for a run that had driven W1 through four navigations, because it prints
  // the log after gating and every other runner happens to print it before.
  cx.consumed = [];
  // THE APPLICATION'S OWN ORIGINS, for attributing console lines (see `consoleorigin.mjs`). Read off
  // the tab at arm time; an unreadable or non-http origin leaves `home` EMPTY, which attributes
  // nothing - an observer that cannot say where it stands must not forgive anyone.
  const here = await evaluate(cx, 'location.origin').catch(() => null);
  const own = originOfUrl(typeof here === 'string' ? here : '');
  const home = new Set(own ? [own, ...TAURI_ORIGINS] : []);
  const since = Date.now();
  // ON DEV EVERY WINDOW RECORDS THE BUILD IT OPENED ON (R4, 2026-10-24): a pre-release redeploys
  // dev under a running row, and `gate()` compares this with the build at the end - see
  // `estateWindow` in `deploy.mjs`. Read from Node, not the page, so it adds nothing to the
  // network events the report classifies. DECIDED BY THE CONFIGURED ESTATE, NOT THE PAGE'S ORIGIN
  // (R4 review): a native client's page is a Tauri scheme, and it stands on dev all the same.
  // The local estate is asked about restarts instead.
  const estateBuild =
    configuredEstate()?.estate === 'dev' ? await readEstateBuild(DEV_SITE) : undefined;
  return { cx, label, since, home, estateBuild };
}

/**
 * EVERY console line the page emitted since `watch()`, unfiltered and unclassified.
 *
 * This exists as a shared export because its absence produced a false observation on 2026-08-11: a
 * probe reached for `report(...).lines`, which `report` has never returned - it returns `notable`,
 * `warnings`, `errors`, `unexplained`, never `lines`. The filter therefore ran over `undefined`,
 * reported "0 history lines", and was nearly written up as a fact about the application.
 * `heal-w2.mjs` had the correct implementation all along, privately, where nothing else could
 * reach it.
 *
 * Use this whenever a verdict needs the RAW log. `report` is the CLASSIFIER; a verdict must never
 * be computed over a projection of its own evidence.
 */
export function consoleLines(cx) {
  return consoleEntries(cx).map((e) => e.text);
}

/**
 * EVERY OBSERVED CLIENT'S WHOLE CONSOLE, one text per label, for a row that did not PASS.
 *
 * `gate` records only what a classifier picked out (`dirtOf`), and a CLEAN client records nothing at
 * all - so a FAIL whose cause sits in routine lines could not show where it failed. DUP-6 on alpha.4
 * was exactly that: a side message never shown on W1 during a held commit, and W1's record empty.
 * `recordObserved` writes these to files beside the ledger and names them in the row.
 *
 * @param {Record<string, {cx?: object} | null | undefined>} observers label -> watcher
 * @returns {Record<string, string>} label -> `level text` lines, one per console entry
 */
export function consoleDump(observers) {
  const out = {};
  for (const [label, o] of Object.entries(observers ?? {}))
    if (o?.cx)
      out[label] = consoleEntries(o.cx)
        .map((e) => `${e.level} ${e.text}`)
        .join('\n');
  return out;
}

/**
 * {@link consoleLines} WITH THE LEVEL each line was printed at: `error`, `warning`, `info`, ... A
 * rule like "`[ADMISSION]` at ERROR" (`invariantverdict.mjs`) is about the level, and a client's
 * `console.error` carries no `ERROR` word in its text, so the text alone cannot answer it.
 *
 * @returns {{text: string, level: string}[]}
 */
export function consoleEntries(cx) {
  return entriesOf((cx.consumed ?? []).concat(cx.events)).map(({ text, level }) => ({
    text,
    level,
  }));
}

/**
 * The page's console as the rig FIRST found it, `level text` lines: what it said between `client()`
 * (which enables `Runtime` at once) and the first `watch()` on that connection.
 *
 * Only that first gap, and only console events. A revived seat's history catch-up starts at its PIN
 * unlock, before the row can watch it - that is the gap this keeps. A later `watch()` on the same
 * connection opens a window after one the rig already read, so nothing is set aside again: a cx is
 * watched again and again (about 180 call sites) and must not carry every window it ever had.
 */
function firstGapOf(cx) {
  return entriesOf(cx.events);
}

/**
 * EVERY console line the page emitted since the rig connected, as `level text` lines: the gap
 * before the first `watch()` ({@link firstGapOf}) followed by the current window - which
 * {@link consoleEntries} reads without that gap, on purpose, since it is outside the classified window.
 *
 * For a question about the WHOLE life of a page rather than about a window: a revived seat's
 * catch-up starts at its PIN unlock, before the row can watch it (KILL-1..3, `revivedAccusations`).
 *
 * ONE CALL IS ONE LINE. `Log.entryAdded` and `Runtime.consoleAPICalled` surface the same call
 * twice within a millisecond, which would count one accusation twice; the copies are collapsed on
 * the sentence within {@link SAME_CALL_MS}, as the timeline does, and a genuine repeat later is kept.
 *
 * @returns {string[]}
 */
export function consoleSinceAttach(cx) {
  const entries = (cx.beforeWindow ?? []).concat(entriesOf((cx.consumed ?? []).concat(cx.events)));
  const last = new Map();
  const out = [];
  for (const e of entries) {
    const key = stripStamp(e.text);
    const prev = last.get(key);
    if (prev !== undefined && e.at !== null && Math.abs(e.at - prev) < SAME_CALL_MS) continue;
    if (e.at !== null) last.set(key, e.at);
    out.push(`${e.level} ${e.text}`);
  }
  return out;
}

/** How close two surfacings of one sentence must be to be one console call (the timeline's bound). */
const SAME_CALL_MS = 250;

/**
 * The console entries among raw CDP (or WebKit) events: the text, the level it was printed at, and
 * when (`at`, epoch ms, null when the event carries no clock).
 */
function entriesOf(events) {
  return events
    .map(fromWebKit)
    .filter((e) => e.method === 'Runtime.consoleAPICalled' || e.method === 'Log.entryAdded')
    .map((e) =>
      e.method === 'Log.entryAdded'
        ? {
            text: String(e.params.entry.text ?? '').slice(0, 260),
            level: e.params.entry.level,
            at: Number.isFinite(e.params.entry.timestamp) ? e.params.entry.timestamp : null,
          }
        : {
            text: e.params.args
              .map((a) => a.value ?? a.description ?? '')
              .join(' ')
              .slice(0, 260),
            level:
              e.params.type === 'warning'
                ? 'warning'
                : e.params.type === 'error'
                  ? 'error'
                  : 'info',
            at: Number.isFinite(e.params.timestamp) ? e.params.timestamp : null,
          }
    );
}

/**
 * Waits, within a bound, for the client to SAY something.
 *
 * READING `consoleLines` THE INSTANT A GESTURE RETURNS IS A RACE, and COMM-19 lost it: a refusal
 * travels to the server and back AFTER the click that provoked it, so the sentence explaining it
 * lands a few hundred milliseconds later. The check read once, found nothing, and recorded "the
 * refusal was never explained" about a client whose log carried the explanation - and the record
 * proved it, because `badHttp` held the 400 the sentence was about.
 *
 * The bound is the point. An ABSENCE is only a finding against a window a reader can argue with,
 * which is the same rule the campaign applies to a message that did not arrive.
 *
 * @param {((line: string) => boolean)|null} [alsoMatch] a second answer that ends the wait too - for a
 *   question two layers may answer, one of which writes a line `needle` cannot name (GAP-2)
 * @returns the first matching line, or null once the window closes - both are assertable
 */
export async function awaitLine(cx, needle, timeoutMs = 15000, alsoMatch = null) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const hit = consoleLines(cx).find(
      (l) => l.includes(needle) || (alsoMatch !== null && alsoMatch(l))
    );
    if (hit) return hit;
    if (Date.now() > deadline) return null;
    await new Promise((r) => setTimeout(r, 500));
  }
}

/**
 * THE ONE NAMED ENVIRONMENT EXCEPTION OF THE 1.4.1 CAMPAIGN (2026-10-25): Cloudflare's JavaScript
 * detections inject an inline `/cdn-cgi/challenge-platform/` script (`__CF$cv$params`) at the end of
 * every HTML document of the DEV zone. The enforced `script-src` refuses it - correctly, it is not
 * ours - and Chrome logs one `Executing inline script violates ... 'script-src ...'` error per
 * document. That is a property of the dev edge, not of the build: the zone toggle is the owner's
 * one-off, and until it is flipped every row on dev would read `PASS-DIRTY` for it alone.
 *
 * NARROW BY CONSTRUCTION, because an exception wider than its cause hides the next defect:
 * - the dev estate only - the line's document must be on {@link DEV_SITE};
 * - that sentence only (`script-src`, blocked inline), with the blocked script's hash present;
 * - never a hash of one of the APP's own inline scripts in the current document (the build's inline
 *   scripts are the same on every load, so a refused app script is caught by its hash);
 * - only while the current document really carries the injected script (probed, never assumed);
 * - at most ONE per document the window saw (`documentsReplaced + 1`) - beyond that, none at all.
 * Any other console error or CSP refusal stays dirt. Every forgiveness is RECORDED on the report
 * (`environmentException`) and listed by `gate` in the verdict detail.
 */
export const DEV_EDGE_CSP_EXCEPTION = {
  name: 'dev-edge-cloudflare-challenge-inline-script',
  reason:
    "Cloudflare's JS detections inject an inline /cdn-cgi/challenge-platform/ script on the dev zone; " +
    'the enforced script-src refuses it, once per document (owner toggle pending)',
  sentence:
    /^Executing inline script violates the following Content Security Policy directive 'script-src /,
  marker: '/cdn-cgi/challenge-platform/',
};

/** The hash Chrome names for a refused inline script - read off the FULL text, before it is cut. */
export function cspBlockedHashOf(entry) {
  if (entry?.source !== 'security') return {};
  const m = /a hash \('(sha256-[A-Za-z0-9+/=]+)'\)/.exec(entry.text ?? '');
  return m ? { cspBlockedHash: m[1] } : {};
}

/**
 * Which error lines {@link DEV_EDGE_CSP_EXCEPTION} forgives - pure, so the selftest pins it.
 *
 * @param {object[]} errors the report's error lines (`{text, url, source, cspBlockedHash}`)
 * @param {number} documentsReplaced main-frame navigations the window saw
 * @param {{injected: number, appHashes: string[]}|null} page the current document's inline scripts:
 *   how many carry the marker, and the hashes of the others; null when it could not be read
 * @returns {{kept: object[], forgiven: object[], refused: string|null}}
 */
export function devEdgeCspDecision(errors, documentsReplaced, page) {
  const devOrigin = new URL(DEV_SITE).origin;
  const onDev = (u) => {
    try {
      return new URL(u).origin === devOrigin;
    } catch {
      return false;
    }
  };
  const candidates = errors.filter(
    (l) =>
      l.source === 'security' &&
      DEV_EDGE_CSP_EXCEPTION.sentence.test(l.text) &&
      l.cspBlockedHash &&
      onDev(l.url)
  );
  if (candidates.length === 0) return { kept: errors, forgiven: [], refused: null };
  const none = (why) => ({ kept: errors, forgiven: [], refused: why });
  if (!page) return none('the current document could not be read');
  if (page.injected !== 1)
    return none(`the current document carries ${page.injected} injected scripts, not 1`);
  const forgiven = candidates.filter((l) => !page.appHashes.includes(l.cspBlockedHash));
  if (new Set(forgiven.map((l) => l.cspBlockedHash)).size !== forgiven.length)
    return none('one blocked hash refused twice');
  if (forgiven.length > documentsReplaced + 1)
    return none(`${forgiven.length} refusals for ${documentsReplaced + 1} documents`);
  return { kept: errors.filter((l) => !forgiven.includes(l)), forgiven, refused: null };
}

/** The current document's inline scripts, as {@link devEdgeCspDecision} reads them. */
const INLINE_SCRIPTS = `(async () => {
  const b64 = async (t) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))));
  let injected = 0;
  const appHashes = [];
  for (const s of document.querySelectorAll('script:not([src])')) {
    if (s.textContent.includes(${JSON.stringify(DEV_EDGE_CSP_EXCEPTION.marker)})) injected++;
    else appHashes.push('sha256-' + (await b64(s.textContent)));
  }
  return JSON.stringify({ injected, appHashes });
})()`;

/** Applies {@link DEV_EDGE_CSP_EXCEPTION} to a window's error lines, probing the page only when owed. */
async function devEdgeCspException(cx, errors, documentsReplaced) {
  if (!errors.some((l) => l.cspBlockedHash)) return { kept: errors, record: null };
  let page = null;
  try {
    page = JSON.parse(await evaluate(cx, INLINE_SCRIPTS));
  } catch (e) {
    // A blind probe forgives NOTHING: the refusals stay dirt, and this line says why.
    console.log(
      `[watch] ${DEV_EDGE_CSP_EXCEPTION.name}: the page could not be read - ${String(e?.message ?? e)}`
    );
  }
  const d = devEdgeCspDecision(errors, documentsReplaced, page);
  if (d.refused) console.log(`[watch] ${DEV_EDGE_CSP_EXCEPTION.name} NOT applied: ${d.refused}`);
  return {
    kept: d.kept,
    record: d.forgiven.length
      ? {
          name: DEV_EDGE_CSP_EXCEPTION.name,
          reason: DEV_EDGE_CSP_EXCEPTION.reason,
          forgiven: d.forgiven.length,
        }
      : null,
  };
}

/** Drains what was observed and classifies it. */
export async function report(w) {
  const { cx, label, since, home = new Set(), estateBuild } = w;
  // Contexts created in an EARLIER drained window are still where their lines' origins come from.
  const ctxOrigins = contextOrigins((cx.consumed ?? []).concat(cx.events));
  const reqs = new Map();
  /** `Network.loadingFailed` events for a requestId this window never saw start - see the case. */
  let untrackedFailures = 0;
  const console_ = [];
  const ws = [];
  // WHICH SOCKET CLOSED, by its PATH: `webSocketClosed` carries only a requestId, so a call's own
  // signalling socket ending with the call and the gateway dropping read the same. The created event
  // names the URL; only its pathname is kept - the call socket carries its token in the query.
  const wsPaths = new Map();
  for (const ev of (cx.consumed ?? []).concat(cx.events)) {
    if (ev?.method !== 'Network.webSocketCreated') continue;
    try {
      wsPaths.set(ev.params.requestId, new URL(ev.params.url).pathname);
    } catch {
      wsPaths.set(ev.params.requestId, '?');
    }
  }
  /** Socket handshakes that completed in the window - informational, never gating. */
  const wsOpen = [];
  const exceptions = [];
  /** epoch_ms - monotonic_ms, read off the one event carrying both clocks. Null until one is seen. */
  let monoToWallOffset = null;
  /** Top-level documents replaced during the window - i.e. navigations. See {@link ignoringNavigation}. */
  let documentsReplaced = 0;

  for (const raw of cx.events) {
    // The iPhone's console line, in the shape every case below reads (`webkit-console.mjs`).
    const e = fromWebKit(raw);
    const p = e.params;
    switch (e.method) {
      case 'Page.frameNavigated':
        // Main frame only: an iframe navigating replaces no document this check's socket belongs to.
        if (!p.frame.parentId) documentsReplaced++;
        break;
      case 'Network.requestWillBeSent':
        reqs.set(p.requestId, { url: p.request.url, method: p.request.method });
        if (monoToWallOffset === null && p.wallTime && p.timestamp)
          monoToWallOffset = p.wallTime * 1000 - p.timestamp * 1000;
        break;
      // A RESPONSE WHOSE REQUEST WAS NEVER SEEN IS STILL AN ANSWER, and `if (r)` threw it away.
      //
      // MUT-11/channel's first run is the proof: `dirt_W1.errors` carried "the server responded with
      // a status of 415" and `badHttp` was EMPTY, so the one bucket built to name the URL said
      // nothing while the console shouted the status. Any request whose `requestWillBeSent` fell
      // outside this window - armed late, retried by a worker, replayed from cache - lands here with
      // an id `reqs` never heard of, and was silently dropped. `p.response.url` carries the URL, so
      // there is no reason at all not to record it; `seenRequest: false` keeps it distinguishable
      // from a normally-tracked one rather than pretending the pair was complete.
      case 'Network.responseReceived': {
        const r = reqs.get(p.requestId);
        if (r) r.status = p.response.status;
        else
          reqs.set(p.requestId, {
            url: p.response.url,
            method: p.response.requestHeaders?.[':method'] ?? '???',
            status: p.response.status,
            seenRequest: false,
          });
        break;
      }
      // Nothing equivalent is possible for a failure: `Network.loadingFailed` carries no URL at all,
      // so an untracked one can only be COUNTED - reported below, and deliberately outside `clean`,
      // because a number with no URL cannot be classified and a gate that cannot be acted on is a
      // gate that gets ignored. It is there to say the window has a blind spot, not to fail a run.
      case 'Network.loadingFailed': {
        const r = reqs.get(p.requestId);
        if (r) r.failed = p.errorText;
        else untrackedFailures++;
        break;
      }
      case 'Network.webSocketFrameError':
      case 'Network.webSocketClosed':
        ws.push({
          mono: p.timestamp,
          text: `${e.method} ${JSON.stringify(p).slice(0, 140)}${wsPaths.has(p.requestId) ? ` path=${wsPaths.get(p.requestId)}` : ''}`,
        });
        break;
      // A SOCKET THAT (RE)OPENED, recorded OUTSIDE the gate. A close with no open after it and a
      // close followed by a reconnection are different findings, and before this the second half was
      // invisible by construction (GRP-3's unexplained live close, backlog 2026-08-25). The handshake
      // RESPONSE rather than `webSocketCreated`, because only the response carries a `timestamp` and
      // an undated open cannot be placed against the close it answers. Never part of `clean`: a
      // socket opening is the healthy half, and the gate already judges the close.
      case 'Network.webSocketHandshakeResponseReceived':
        wsOpen.push({
          mono: p.timestamp,
          text: `${e.method} status=${p.response?.status ?? '?'} ${p.requestId}`,
        });
        break;
      case 'Runtime.exceptionThrown': {
        // WHERE IT WAS THROWN IS PART OF THE REPORT. `description` carries a stack only when the
        // thrown value is an Error with one; an exception raised from a script the native side
        // evaluated has neither, and A1's `Cannot read properties of undefined (reading
        // 'runCallback')` (MUT-18, 2026-08-16) was therefore three sightings of a line that could
        // not be attributed to any script at all. The frame says whether it is the app's bundle or
        // something injected into the page, which is the whole question.
        const d = p.exceptionDetails ?? {};
        const frame = d.stackTrace?.callFrames?.[0];
        const where = frame
          ? `${frame.functionName || '(anonymous)'} @ ${frame.url || '(no url)'}:${frame.lineNumber + 1}:${frame.columnNumber + 1}`
          : d.url
            ? `${d.url}:${(d.lineNumber ?? 0) + 1}:${(d.columnNumber ?? 0) + 1}`
            : 'no script frame - evaluated into the page from outside it';
        exceptions.push(`${String(d.exception?.description || d.text).slice(0, 300)} [${where}]`);
        break;
      }
      case 'Runtime.consoleAPICalled':
        console_.push({
          at: p.timestamp,
          level: p.type,
          text: p.args
            .map((a) => a.value ?? a.description ?? '')
            .join(' ')
            .slice(0, 300),
          origin: originOfConsoleEvent(e, ctxOrigins),
        });
        break;
      case 'Log.entryAdded':
        // Keep `url`: a browser "Failed to load resource" line names the status but not the
        // resource, so without it a benign avatar 404 is indistinguishable from a real one.
        //
        // AND KEEP `networkRequestId`, WHICH IS THE JOIN TO THE REQUEST ITSELF. `url` alone cannot
        // name the METHOD, and a status with no request is evidence for nothing - see `renderLine`.
        //
        // `source` IS WHAT SAYS THE URL IS A REQUEST AND NOT A SCRIPT. A worker's own `console.log`
        // arrives here too, and its `url` is the WORKER FILE - so rendering it beside the sentence
        // dressed an ordinary application line as an HTTP failure. Measured on HEAL-NEW-2, where
        // four `[RUST::WARN] Past-epoch application frame` lines came back wearing
        // `<- ??? /_app/immutable/workers/mlsCrypto.worker-*.js`; the `???` was the tell, because
        // there was no request to name. Only `source === 'network'` is about a resource.
        console_.push({
          at: p.entry.timestamp,
          level: p.entry.level,
          text: p.entry.text.slice(0, 300),
          url: p.entry.url,
          requestId: p.entry.networkRequestId,
          source: p.entry.source,
          origin: originOfConsoleEvent(e, ctxOrigins),
          ...cspBlockedHashOf(p.entry),
        });
        break;
    }
  }
  // Archived rather than discarded, so the raw log outlives its own classification. Concatenated
  // rather than spread: a long run holds tens of thousands of events and `push(...events)` is an
  // argument list, which is a stack overflow waiting for the busiest run of the campaign.
  cx.consumed = (cx.consumed ?? []).concat(cx.events);
  cx.events.length = 0;

  // MONOTONIC -> WALL, so a socket event can be dated at all. Network events carry CDP's
  // `MonotonicTime` (seconds from an arbitrary origin) while console events carry epoch
  // milliseconds, and `requestWillBeSent` is the only event that carries BOTH - so it is the only
  // place the offset can be read. Without this, `Network.webSocketClosed` has no wall time and the
  // instant a socket died cannot be compared to anything the app said about it.
  const monoRef = monoToWallOffset;
  const wall = (mono) => (monoRef === null || mono === undefined ? null : mono * 1000 + monoRef);
  for (const w of ws) w.at = wall(w.mono);
  for (const w of wsOpen) w.at = wall(w.mono);

  // De-duplicate: Log.entryAdded and consoleAPICalled surface the same line twice.
  //
  // THE URL IS PART OF THE IDENTITY OF A NETWORK LINE, AND LEAVING IT OUT FORGAVE THE WRONG
  // REQUEST. Chrome writes the SAME sentence - "Failed to load resource: the server responded with
  // a status of 404" - for every resource that fails, so a key built from the text alone collapsed
  // ten different requests into one line carrying the FIRST one's url. `isBenignUrl` then judged
  // all ten on that url: a benign avatar 404 arriving first silently forgave a 404 from anywhere
  // else on the page. Two network lines are the same event only when they are about the same
  // resource.
  //
  // AND ONLY FOR A NETWORK LINE. A worker's `console.log` also carries a url - the worker file - so
  // keying every line on it would stop collapsing the `Log.entryAdded` / `Runtime.consoleAPICalled`
  // pair this dedup exists for, which is the one thing it must keep doing.
  const seen = new Set();
  const dedupedLines = console_.filter((l) => {
    const k = `${l.level}|${l.source === 'network' ? l.url : ''}|${stripStamp(l.text)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  // A LINE ANOTHER ORIGIN EMITTED IS NOT THIS APPLICATION'S, whatever tab it surfaced in (the IdP's
  // own console during a login). Removed from the classification and REPORTED - count and origins -
  // never dropped silently. See `consoleorigin.mjs`; it replaces a per-row `IDP_CONSOLE_NARRATION`.
  const foreignLines = dedupedLines.filter((l) => isForeignOrigin(l.origin, home));
  const lines = dedupedLines.filter((l) => !foreignLines.includes(l));
  const foreignOrigins = {};
  for (const l of foreignLines) foreignOrigins[l.origin] = (foreignOrigins[l.origin] ?? 0) + 1;

  /**
   * The clock a line was stamped with, removed - so an `^`-anchored pattern matches the SENTENCE.
   *
   * TWO STAMPS, AND ONLY ONE WAS REMOVED. The app writes both: `[HH:MM:SS]` from the in-app log
   * panel and a full ISO instant from `Log.d`. Every `^`-anchored rule silently failed against the
   * second kind, which is the same class of silence the comment on `t` was written about - one list
   * matched a different text than the others. Found on 2026-08-20, when
   * `[CHANNEL] history visibility set to joined` stayed `unexplained` with a rule in `BENIGN` that
   * named it exactly, and turned a COMM-12 run where all ten assertions held into PASS-DIRTY.
   */
  const strip = stripStamp;
  /**
   * A console line about a request whose failure is understood - path AND status both.
   *
   * The status has to be read out of the TEXT here, because a `Log.entryAdded` carries the url as a
   * field and the status only inside "the server responded with a status of 404". The blocked and
   * aborted variants carry no status at all: they are Chrome's own reaction to the 404 body being
   * `nosniff`, so they are forgiven on the same path - and nothing else is. A 502 from the same
   * endpoint reads as an error, which is the point of the change.
   */
  const isBenignUrl = (u, text = '') => {
    if (!u) return false;
    try {
      const { pathname } = new URL(u);
      return BENIGN_HTTP.some(
        (b) =>
          b.path.test(pathname) &&
          (b.status.some((s) => text.includes(String(s))) ||
            /ERR_BLOCKED_BY_ORB|ERR_ABORTED/.test(text))
      );
    } catch {
      return false;
    }
  };
  /**
   * A console line, rendered WITH the request the browser said it was about.
   *
   * A STATUS WITH NO REQUEST IS EVIDENCE FOR NOTHING. HEAL-NEW-15's gate on `038c7e8d` demoted the
   * row partly on a `415 Unsupported Media Type` that no bucket named: `badHttp` did not hold it,
   * `knownBadHttp` did not hold it, and Chrome's own sentence carries the status and nothing else.
   * A dirt line whose subject cannot be recovered can be neither explained nor fixed, so it demotes
   * every future run of the row for as long as it goes unnamed - which is the one shape of dirt an
   * ignore list must never be allowed to swallow.
   *
   * NOTHING HERE IS NEW EVIDENCE. `Log.entryAdded` has always carried `url`, and `networkRequestId`
   * joins the line to the request `reqs` already holds - so the METHOD is there too. Both were being
   * thrown away at render time, one line after the comment saying why `url` was kept.
   *
   * IT RENDERS, IT DOES NOT CLASSIFY. Every list is still matched against `l.text`, so no rule,
   * needle or `^` anchor sees the suffix.
   *
   * AND IT IS SCOPED TO `source === 'network'`, WHICH IS THE ONLY URL THAT IS A REQUEST. A worker's
   * own `console.log` arrives with the WORKER FILE as its url, and a first cut rendered four
   * `[RUST::WARN] Past-epoch application frame` lines on HEAL-NEW-2 as
   * `<- ??? /_app/immutable/workers/mlsCrypto.worker-*.js` - an application sentence dressed as an
   * HTTP failure, which is the exact opposite of naming a request.
   */
  const renderLine = (l) => {
    if (l.source !== 'network' || !l.url) return l.text;
    const r = l.requestId ? reqs.get(l.requestId) : null;
    return `${l.text} <- ${r?.method ?? '???'} ${l.url}`;
  };
  let errors = lines.filter(
    (l) => (l.level === 'error' || l.level === 'assert') && !isBenignUrl(l.url, l.text)
  );
  /**
   * EVERY LIST IS TESTED AGAINST THE SAME TEXT, and it used not to be.
   *
   * `BENIGN` was matched on `strip(l.text)` while `NOTABLE`, `SEVERE`, `DECRYPT_CLASSIFIED` and
   * `STATE_CHANGE` were matched on the raw line - so every `^`-anchored pattern in those four lists
   * silently never matched a line the app had timestamped, which is most of them.
   * `/^\[OUTBOX\] \d+ entr(y|ies) still queued/` had been in `NOTABLE` since it was written and
   * landed in `unexplained` on all three passes of 2026-08-14 for exactly this reason. The same
   * silence in `SEVERE` would be a lost frame nobody classified, which is the one thing this file
   * exists to prevent.
   */
  const t = (l) => strip(l.text);
  const warnings = lines.filter((l) => l.level === 'warning' || l.level === 'warn');
  const notable = lines.filter(
    (l) =>
      !REFUSED_FOR_LACK_OF_ROW_NARRATION.some((r) => r.test(t(l))) &&
      NOTABLE.some((r) => r.test(t(l)))
  );
  const classified = lines.filter(
    (l) => DECRYPT_CLASSIFIED.some((r) => r.test(t(l))) && !SEVERE_BUT_EXPECTED.test(t(l))
  );
  const severe = lines.filter(
    (l) =>
      !SEVERE_BUT_EXPECTED.test(t(l)) &&
      (SEVERE.some((r) => r.test(t(l))) ||
        // A raw failure nothing judged. See DECRYPT_CLASSIFIED: the demotion holds only while the
        // classifier is shown to be running, or the gate would go quiet on the one case it is for.
        (classified.length === 0 && RAW_DECRYPT_FAILURE.test(t(l))))
  );
  const stateChanges = lines.filter(
    (l) => STATE_CHANGE.some((r) => r.test(t(l))) && !notable.includes(l)
  );
  const unexplained = lines.filter(
    (l) =>
      !BENIGN.some((r) => r.test(t(l))) &&
      !isBenignUrl(l.url, l.text) &&
      !errors.includes(l) &&
      !warnings.includes(l) &&
      !notable.includes(l) &&
      !stateChanges.includes(l)
  );

  // THE ONE NAMED ENVIRONMENT EXCEPTION ({@link DEV_EDGE_CSP_EXCEPTION}), applied to `errors` alone
  // and recorded on the report whenever it forgave anything, so `gate` can list it in the verdict.
  const devEdge = await devEdgeCspException(cx, errors, documentsReplaced);
  errors = devEdge.kept;

  const http = [...reqs.values()].filter(
    (r) =>
      !/\.(js|css|woff2?|png|svg|jpg|jpeg|ico|webp)(\?|$)/.test(r.url) &&
      !r.url.startsWith('data:') &&
      !r.url.startsWith('blob:')
  );
  // A STATUS IS AN ANSWER, AND A REQUEST THAT GOT ONE IS JUDGED ON IT - which is what the comment
  // below has always claimed and what this line did not do: `r.failed ||` short-circuited before the
  // status was ever consulted, so a response that ARRIVED and whose body load was then cancelled was
  // filed as a failure. It reported `GET /api/users/<id>/avatar -> 200` in `badHttp` and broke
  // MSG-7's fifth pass on 2026-08-14 - a 200 called bad by the instrument, the whole run non-zero
  // behind it. `r.failed` still counts for a request that never got a status at all.
  const failing = http.filter((r) => (r.status ? r.status >= 400 : r.failed));
  // A transport failure (`r.failed`, no status) on a benign path is Chrome's ORB refusing the 404
  // body it was handed; anything carrying a status is judged on that status, so a 502 from the same
  // endpoint goes to `badHttp` where a path-only rule used to swallow it.
  const badHttp = failing.filter((r) => !isBenignFailure(new URL(r.url).pathname, r.status ?? 404));
  const knownBadHttp = failing.filter((r) => !badHttp.includes(r));

  // A NAVIGATION'S OWN SOCKET TEARDOWN IS FORGIVEN HERE, NOT AT THE CALL SITE. See
  // {@link ignoringNavigation} for the mechanism and the proof of its bound; what belongs in THIS
  // comment is why it is the default rather than an opt-in like `ignoringOfflineCut`.
  //
  // The two are not the same kind of correction. An offline cut is something only the CHECK knows it
  // did - `report` sees a dead socket and cannot tell a deliberate cut from a real one, so it must be
  // told. A navigation is different: `Page.frameNavigated` is IN THIS WINDOW's own event stream, so
  // `report` counts it itself and needs nothing from the caller. A correction derivable from the
  // evidence should not depend on the caller remembering to ask for it.
  //
  // Measured 2026-08-15: of 39 scripts that navigate inside a watch window, exactly ONE (read.mjs)
  // asked. MSG and TYPE came out clean only because their windows happen to OPEN AFTER the
  // navigation - a property of how they were written, not a rule anyone stated - while `fwd.mjs`
  // watches first and collected one `webSocketClosed` per run for doing what the check told it to.
  // Leaving this opt-in means every future check re-learns that by being wrong once.
  //
  // The bound is unchanged, so nothing is weakened: closes beyond `documentsReplaced` still break
  // `clean`, which is WP-RECONNECT-2's shape.
  return applyNavigationForgiveness({
    label,
    // WHEN THIS WINDOW OPENED, carried through so {@link gate} can ask whether production was
    // redeployed under it. The check itself must not have to remember to pass a start time: it is
    // already in `watch()`'s handle, and a correction derivable from the evidence should not depend
    // on the caller asking for it - the same argument as the navigation forgiveness below.
    since,
    // The build a DEV window opened on (`watch()`), for the same question asked of a deployed estate.
    estateBuild,
    ...(devEdge.record ? { environmentException: devEdge.record } : {}),
    // `unexplained` BREAKS CLEAN, and that is the campaign's actual bar rather than a stricter one:
    // "tout doit etre explique, limite tu devrais savoir exactement avant de le voir". A line nobody
    // has classified is by definition a line whose meaning nobody knows, so a verdict formed over it
    // is a verdict formed over an unknown - and the two defects this gate exists to catch (WP-LOSS-1,
    // WP-FALSELOSS-2) both sat in a bucket that was printed and counted for nothing.
    //
    // It is not a trap for new app logs either: the fix for a line landing here is to READ it once
    // and put it in `BENIGN` with the reason, which is the triage this campaign is for. What it
    // forbids is doing that implicitly, by never looking.
    clean:
      errors.length === 0 &&
      badHttp.length === 0 &&
      exceptions.length === 0 &&
      ws.length === 0 &&
      severe.length === 0 &&
      unexplained.length === 0,
    severe: severe.map(renderLine),
    errors: errors.map(renderLine),
    exceptions,
    badHttp: badHttp.map((r) => `${r.method} ${r.url} -> ${r.status ?? r.failed}`),
    knownBadHttp: knownBadHttp.map((r) => `${r.method} ${r.url} -> ${r.status ?? r.failed}`),
    ...(untrackedFailures ? { untrackedFailures } : {}),
    wsEvents: ws.map((w) => `${hhmmss(w.at)} ${w.text}`),
    ...(wsOpen.length ? { wsOpened: wsOpen.map((w) => `${hhmmss(w.at)} ${w.text}`) } : {}),
    documentsReplaced,
    warnings: warnings.map(renderLine),
    notable: notable.map(renderLine),
    stateChanges: stateChanges.map(renderLine),
    unexplained: unexplained.map((l) => `${l.level}: ${renderLine(l)}`),
    httpCount: http.length,
    consoleCount: lines.length,
    // OUT OF THE GATE, NOT OUT OF THE RECORD: foreign-origin lines, counted per origin.
    ...(foreignLines.length
      ? { foreignConsole: { count: foreignLines.length, origins: foreignOrigins } }
      : {}),
    // EVERY line and every socket event, in one sequence, each DATED. See {@link timelineOf}.
    //
    // BUILT FROM `console_`, NOT FROM `lines` - the de-duplicated copy. The dedup exists so a line
    // surfaced twice by `Log.entryAdded` and `consoleAPICalled` is classified once, and it strips
    // the `[HH:MM:SS]` prefix before comparing, so it also collapses the SAME line emitted at two
    // DIFFERENT times. That is fatal here: WP-OUTBOX-1 turns on whether `[OUTBOX] Flush skipped -
    // offline` fired a second time ten seconds after the first, and the classifier had thrown the
    // second one away as a duplicate of the first. A repeat is not noise - it is often the entire
    // finding.
    timeline: timelineOf(
      console_.map((l) => ({ ...l, text: renderLine(l) })),
      [...ws, ...wsOpen]
    ),
  });
}

/** `HH:MM:SS.mmm` of an epoch instant, or `--:--:--.---` when the event carried no usable clock. */
export function hhmmss(at) {
  if (!at) return '--:--:--.---';
  const d = new Date(at);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

/**
 * THE ONE SEQUENCE, DATED - console lines and socket events interleaved in the order they happened.
 *
 * Written after WP-RECONNECT-2 could not be read from its own capture on 2026-08-14. The record held
 * a 98-second hole between `[WS] Disconnected. Code: 1006` and `Connection lost. Retrying in 1s...`,
 * and NEITHER end of it could be dated:
 *
 *   - the app timestamps its `appendLog` lines and NOT its `console.warn` ones, so `[WS] Disconnected`
 *     carried no clock and had to be placed by bucket order - which is an inference, not a
 *     measurement, and it flipped the diagnosis when questioned. Whether the close arrived at the
 *     START of the hole or at its END is the whole question, and the log could not say;
 *   - `Network.webSocketClosed` DOES date it, authoritatively and independently of anything the app
 *     believes - and `ignoringOfflineCut` deleted the entire `wsEvents` bucket as "the cut". The one
 *     event that answered the question was discarded by the classifier for being expected.
 *
 * CDP has carried both clocks all along. Console events are epoch milliseconds; network events are
 * monotonic seconds, converted through the offset read off `requestWillBeSent`. Nothing here is new
 * evidence - it is evidence that was already arriving and was being thrown away.
 */
export function timelineOf(lines, ws) {
  const merged = [
    ...lines.map((l) => ({ at: l.at ?? null, kind: l.level, text: l.text })),
    ...ws.map((w) => ({ at: w.at ?? null, kind: 'ws', text: w.text })),
  ].sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));

  /**
   * COLLAPSE THE DOUBLE-SURFACING, KEEP THE GENUINE REPEAT - and the difference between them is
   * TIME, not text. `Log.entryAdded` and `Runtime.consoleAPICalled` report one `console.log` twice,
   * within a millisecond of each other; the same line emitted again ten seconds later is a second
   * event and is frequently the whole finding (WP-OUTBOX-1). The classifier's own dedup cannot tell
   * them apart because it compares text with the clock stripped off, which is why the timeline does
   * its own.
   */
  const SAME_EVENT_MS = 250;
  const lastSeen = new Map();
  const out = [];
  for (const e of merged) {
    const key = `${e.kind}|${stripStamp(e.text)}`;
    const prev = lastSeen.get(key);
    if (prev !== undefined && e.at !== null && e.at - prev < SAME_EVENT_MS) continue;
    if (e.at !== null) lastSeen.set(key, e.at);
    out.push(`${hhmmss(e.at)} [${e.kind}] ${e.text}`);
  }
  return out;
}

/**
 * The longest interval in a timeline during which the client said NOTHING, and what bracketed it.
 *
 * A hole is the shape a stalled recovery makes: the app is not failing, not retrying and not
 * logging, and no bucket of a classifier can show that because a hole is made of absent lines. This
 * turns it into a value a check can assert on.
 */
export function longestSilence(timeline) {
  const dated = timeline
    .map((t) => ({ at: Date.parse(`1970-01-01T${t.slice(0, 12)}Z`), text: t }))
    .filter((t) => Number.isFinite(t.at));
  let worst = { ms: 0, after: null, before: null };
  for (let i = 1; i < dated.length; i++) {
    const ms = dated[i].at - dated[i - 1].at;
    if (ms > worst.ms) worst = { ms, after: dated[i - 1].text, before: dated[i].text };
  }
  return worst;
}

/**
 * THE TAG WHITELIST IS GONE, AND IT WAS HIDING THE CAMPAIGN'S OWN PRIMARY EVIDENCE.
 *
 * This used to pass `*:S` plus nineteen literal tags, with a comment stating exactly the risk it was
 * running: *"a tag missing here is a line that can never arrive - and a check whose verdict lives on
 * that line can never pass"*. It was right, and it was describing itself.
 *
 * `adb`'s tag filters are EQUALITIES, not prefixes, and the Rust half of this application does not
 * log under `CanariRust` at all - the logger emits the MODULE PATH as the tag. Measured 2026-08-16
 * against a stored capture: `mines_app_lib::commands::mls`, `mls_core::state`, `mls_core::messaging`,
 * `openmls::schedule`, `openmls::tree::sender_ratchet`, `openmls::framing::private_message_in` and a
 * dozen more were all being silenced, because `mines_app_lib:D` matches the tag `mines_app_lib` and
 * nothing else. Among the silenced lines, in that one capture:
 *
 *     E/openmls::framing::private_message_in   SecretReuseError                          x3
 *     E/openmls::framing::private_message_in   Ciphertext generation out of bounds 280   x1
 *     E/openmls::framing::private_message_in   Ciphertext generation out of bounds 281   x2
 *
 * which are the two markers of the false-loss class this whole campaign exists to detect - named
 * verbatim in `logcatNotable`'s own predicate, on a tag that predicate could never be handed. So the
 * phone was blind to its own MLS core on every check that read it, and the web half's CDP console
 * cannot cover it: the Rust log does not go there. (Those particular sightings pre-date the fix and
 * are not a live defect. The blind spot was.)
 *
 * CAPTURE WIDE, CLASSIFY PRECISELY - the same shape the server observer already has. A whitelist
 * decides what may be seen BEFORE anything is known about it, which is the wrong end: `logcatReport`
 * partitions by ownership afterwards, where a Rust module path is recognisable by its shape and
 * everything else is counted rather than judged. Nothing can be silenced by an omission any more.
 */

/**
 * The phone's adb serial, RESOLVED rather than hard-coded, and BY THE ONE RESOLVER since 2026-09-04.
 *
 * Its DHCP lease changes between sessions (it has already moved subnet once), so a literal address
 * turns every logcat call into `LOGCAT UNAVAILABLE` - and a check whose verdict lives on a logcat
 * line then fails for a reason that has nothing to do with the app.
 *
 * **IT USED TO BE A SECOND RESOLVER WITH THE OPPOSITE POLICY, AND THAT WAS A SILENT WRONG-SUBJECT
 * BUG.** The copy that stood here ignored `ANDROID_SERIAL` and returned `lines[0]`, preferring the
 * wireless entry; `phone.mjs` honours `ANDROID_SERIAL` and REFUSES to choose between two phones. So
 * with a Pixel 6a attached beside the Mi 9T, `useDevice('A2')` bound every gesture to the Pixel
 * while this function read the Mi 9T's logcat, and the row would have gathered its evidence from a
 * device the run was not about without a single line saying so. Both now call `serial.mjs`, which
 * exists as its own module because `watch.mjs` cannot import `phone.mjs` - that would drag in the
 * gitignored `names.mjs` and make two gated self-tests unimportable on CI.
 *
 * **RESOLVED AT USE, NOT AT IMPORT.** It was a module-level `const`, evaluated the moment anything
 * imported this file - so a binding made afterwards by `useDevice()` could not be seen, which is
 * precisely the case the fix is for. It is read per call now, and cached for nothing.
 */
import { serial as resolveSerial } from './serial.mjs';

/**
 * The serial to read logs from, or `null` with the reason - NEVER a throw.
 *
 * A GESTURE THAT CANNOT TELL WHICH PHONE IT DRIVES MUST STOP; AN OBSERVER MUST NOT. `serial()`
 * throws on "no device" and on "two devices and nothing says which", both correct for an atom about
 * to act. Here the caller is gathering evidence for a row that is already running, and a crashed
 * observer destroys the measurement it exists to collect - so the refusal is returned as the report
 * line, which says the same thing to the same reader without ending the run.
 */
function logcatSerial() {
  try {
    return { serial: resolveSerial(), why: null };
  } catch (e) {
    return { serial: null, why: String(e?.message ?? e) };
  }
}

export async function logcatSince(sinceMs) {
  const { execFileSync } = await import('node:child_process');
  const { serial: A1_SERIAL, why } = logcatSerial();
  if (!A1_SERIAL) return [`LOGCAT UNAVAILABLE: ${why ?? 'no adb device attached'}`];
  // logcat -T wants "MM-DD hh:mm:ss.mmm" in the DEVICE's local time, not ISO and not UTC.
  const d = new Date(sinceMs - 1500);
  const p2 = (n) => String(n).padStart(2, '0');
  const stamp = `${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}.000`;
  try {
    // No tag filter, and a buffer sized for it: an unfiltered window over a long check runs to tens
    // of thousands of lines (28 464 in the capture this was measured against), and `execFileSync`
    // does not truncate on overflow - it THROWS, which this function reports as `LOGCAT UNAVAILABLE`.
    // A silent instrument would have been bad; one that fails loudly at a size it should handle is
    // just a wrong constant.
    const out = execFileSync('adb', ['-s', A1_SERIAL, 'logcat', '-d', '-T', stamp], {
      encoding: 'utf8',
      timeout: 25000,
      maxBuffer: 128 * 1024 * 1024,
    });
    return out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('---------'));
  } catch (e) {
    return [`LOGCAT UNAVAILABLE: ${String(e.message).slice(0, 160)}`];
  }
}

// `logcatNotable` LIVED HERE AND IS DELETED - the keyword filter every phone check used to call.
//
// It answered "does this line contain a scary word", which is not the question: a line is either
// EXPECTED AND NAMED or it is a finding, and a filter can only ever produce a subset of the first
// kind. Measured against a real 2 627-line capture, its predicate marked 43 lines that are not this
// application at all - 39 from the WebView's Chrome-Sync subsystem, four from a DIFFERENT app's
// WorkManager - while the six that mattered (`SecretReuseError` x3, `Ciphertext generation out of
// bounds` x3) were unreachable behind the tag whitelist above it. Wrong in both directions at once.
//
// Its five call sites now use {@link logcatReport}. Deleted rather than deprecated: a filter left
// exported is a filter the next phone check will reach for, and it reads as an alternative to the
// classifier rather than as the thing the classifier replaced.

/** What a DELIBERATE network cut makes a healthy client say. Nothing here is a defect on its own. */
const OFFLINE_NOISE =
  /ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_(REFUSED|RESET|CLOSED)|Failed to fetch|NetworkError|server unreachable \((transport failure[^)]*|\d+ request deadlines in a row|login without a token|token still unavailable)\)/i;

/**
 * The app's OWN reaction to a cut, which is a different set of lines from the browser's.
 *
 * A client whose socket has just died retries, and the retry fails while the emulation is on: that
 * is the reconnect logic working exactly as designed. These are forgiven only under
 * {@link ignoringOfflineCut} - outside a deliberate cut, `[WS] Gateway connection failed` is one of
 * the more serious things this campaign can see, and it must stay an error there.
 */
// NOT anchored on the word "failed": that line carries the whole socket URL, token included, and
// `report` truncates at 300 characters - so the verb never survives to be matched. Matching the
// SUBJECT instead is both shorter and immune to the truncation.
const CUT_REACTION =
  /\[presence\] the poll got no answer - the map stays as it was|WebSocket connection to '?wss?:|\[WS\] WebSocket error|\[WS\] Gateway connection failed|Connection lost\. Retrying|\[OUTBOX\] \S+ transient failure|Gateway inaccessible: (?:Error: )?WebSocket connection failed/i;

/**
 * WHAT A COLD START SAYS, AND WHY IT IS FORGIVEN PER ROW RATHER THAN GLOBALLY BENIGN.
 *
 * An app relaunched from nothing re-registers its push token and drains whatever the push layer
 * cached for it while the process was gone. Both are the correct behaviour and neither is a defect -
 * but neither may be waved through everywhere either, because OUTSIDE a deliberate kill they mean
 * something quite different: a token registering in a window where nobody restarted anything is a
 * process that died on its own, and an FCM pre-injection with no cold start behind it is the push
 * cache replaying a frame the socket should already have delivered. Both are findings there.
 *
 * So they are needles, not rules: a check that KILLS the app hands them to
 * {@link ignoringExpectedLog} and owns the forgiveness, and every other phase keeps them as dirt.
 * DEL-7 is the first caller; COMM-18, LIFE and NOTIF each own a cold start and will be the next.
 *
 * The injection count is deliberately part of the shape (`Injection done: N/M`). It is the only
 * evidence in the capture that the frame the check queued for a dead device actually arrived, so a
 * pattern that dropped the numbers would forgive the line AND destroy the reason it was worth
 * reading - which is how a forgiveness turns into a blindfold.
 *
 * The per-message line begins with a U+2713 check mark, matched as `.` on purpose: this file is
 * ASCII, and a literal glyph here would be one an editor or a re-encode could silently mangle into a
 * pattern that matches nothing - a forgiveness that has stopped forgiving looks exactly like new
 * dirt.
 */
export const COLD_START_NARRATION = [
  /\[Push\] FCM token registered successfully/,
  /\[FCM_CACHE\] \d+ message\(s\) to pre-inject from the FCM cache/,
  /\[FCM_CACHE\] . id=\S+ group=\S+ type=\S+/,
  /\[FCM_CACHE\] Injection done: \d+\/\d+ message\(s\) injected/,
  // The fourth line of the same sequence, and the only one the list was missing: `sessionAuth`'s
  // startup catch-up merges whatever the cache injected into the in-memory conversations, and it is
  // logged ONLY when that count is non-zero - so it appears exactly on the cold start that had a
  // push waiting, which is what DEL-7 arranges. Found on A1 there, 2026-09-05.
  /\[FCM_CACHE\] \d+ message\(s\) merged in memory at login/,
  // THE REST OF WHAT A KILLED APP SAYS ON ITS WAY BACK, added 2026-09-05 when COMM-18 finally
  // reached its landing and could be read past. Each is a sentence only a process that did not exist
  // a moment ago can produce, and each is TRUE: the push token is unchanged so nothing is
  // re-registered; the refresh rides the stored credential because the access token died with the
  // process; there is no device key in the vault because this account did not ask to stay signed in,
  // which is why the row has to answer the PIN at all; and the MLS client is built from disk.
  /\[Push\] Token and locale unchanged, skip backend registration/,
  /^\[A\] refresh carries=stored credential$/,
  /\[PIN\] No device key in vault - auto-login impossible/,
  /^Initialising MLS\.\.\.$/,
];

/**
 * WHAT AN EVICTED DEVICE SAYS WHEN IT COMES BACK, forgiven per row for the same reason a cold start
 * is.
 *
 * A DEVICE CANNOT LEAVE A TREE IT WAS THROWN OUT OF. A revoke is committed by a REMAINING member -
 * the leaver cannot remove themselves - so the evicted device never processes the commit that
 * removes it and necessarily keeps the local group. The next time it opens the salon it holds a
 * group the server names no row for, which is precisely the state this line reports, and rejoining
 * is the only correct answer. There is no overlap to delete: the two paths are one client's memory
 * and another client's commit, and nothing this side can make them meet.
 *
 * SO IT IS A HEAL, AND IT STILL DOES NOT PASS UNNOTICED. Outside a revoke it means a device was
 * evicted by something nobody asked for, which is the loudest thing in this list and a finding in
 * every phase that did not revoke anything. COMM-22 revokes its peer six times as its entire
 * subject, so it hands these needles over and owns them; everywhere else they stay dirt.
 *
 * The device count is part of the shape on purpose. `0 device(s) for this user` is the eviction; a
 * NON-zero count beside the same sentence would mean the server routes this user somewhere while
 * denying this device, which is a different defect and must not be forgiven by a pattern written
 * for this one.
 */
export const EVICTED_REJOIN_NARRATION = [
  // Both scope shapes, for the reason given over the in-flight rule in `BENIGN`.
  /^\[GRAINE\] (?:community [0-9a-f]{8}|salon [0-9a-f]{8} of [0-9a-f]{8}): this device holds the distribution group but the group holds NO row for it \(0 device\(s\) for this user\) - the local group is stale, rejoining$/,
];

/**
 * A MEMBER REMOVED AND ADDED BACK, SAID BY THE MEMBER: the Welcome of the re-add withdraws the removal
 * notices it disproves (`eviction.ts`). The subject of GRP-8, which removes and re-adds the same member
 * on purpose - and applied there alone, because a re-admission nobody asked for is a finding.
 */
export const READMISSION_NARRATION = [
  /^\[EVICT\] [0-9a-f]{8}… - re-admitted, \d+ removal notice\(s\) withdrawn: the Welcome disproves them$/,
];

/**
 * WHAT A CLIENT WITH NO MLS STATE SAYS ON ITS FIRST BOOT - forgiven per row, never in `BENIGN`.
 *
 * A HEAL ROW MINTS DEVICES, AND A MINTED DEVICE HAS NO STATE BY CONSTRUCTION. Every sentence here
 * is the visible end of that one fact, and every one of them is a FINDING on a device that was
 * supposed to have state - which is why the list is opt-in and why a row names it rather than the
 * classifier claiming it for the whole campaign.
 *
 * THE `RUST::WARN` IS GONE, AND THIS IS WHAT ITS ABSENCE MEANS. `lib.rs` used to warn whenever a
 * device key arrived with no encrypted state beside it, which on a device just wiped to factory and
 * re-enrolled is the expected pair - the wipe took the state, the enrolment brought the key - and a
 * genuine loss anywhere else. The WASM could not tell the two apart, so this list forgave the line
 * per row. Since 2026-08-31 the caller states which case it is (`stateWasExpected`), the warning
 * fires only where a state was genuinely expected, and a needle for it here would match nothing.
 * **If that line ever appears on a row in this list again, it is a FINDING** - it would mean a
 * device whose id pre-existed the boot came up without its state.
 *
 * THE `[DOM]` LINE IS THE BROWSER'S, NOT THE APP'S. Chrome emits it at `verbose` against any form
 * carrying a password field, which the login and PIN screens do. Nothing in this repository can
 * silence it and nothing in this repository caused it.
 *
 * THE `[PIPELINE]` NEEDLE KEEPS ITS TRAILING CHARACTER AS `.`, for the reason `COLD_START_NARRATION`
 * gives over its check mark: the app writes a U+2026 ellipsis, this file is ASCII, and a literal
 * glyph is one a re-encode can mangle into a needle that matches nothing.
 *
 * THE OUTBOX PAIR IS PINNED TO ONE ELECTION. It reads singular on purpose - one deferral, one
 * decision - because that is what the fix of 2026-08-29 made it: a shape that started matching
 * twenty lines at once again would mean the shared wait had come undone, and this list is not what
 * should hide it. Nothing here forgives `Flush skipped`, which is a different claim entirely.
 */
/**
 * CHROME'S OWN HINT AGAINST ANY FORM CARRYING A PASSWORD FIELD - the browser's line, not the app's.
 *
 * Emitted at `verbose` on the login screen and on the PIN gate, and nothing in this repository can
 * silence it: the documented remedy is a username field beside the password one, which on the PIN
 * gate would invite a password manager to store an END-TO-END ENCRYPTION secret the product
 * promises is never transmitted anywhere. Explaining it is the right disposition and demoting it is
 * not, so it stays a needle a row NAMES rather than a rule the classifier applies to everyone.
 *
 * Exported on its own because two lists want it and a second copy of a regex is a second thing to
 * keep in step: `FRESH_CLIENT_NARRATION` includes it below, and any row that merely raises a
 * password field - `pinrows.mjs --row 11` is the first - takes this one needle and nothing else.
 */
export const BROWSER_PASSWORD_FORM_HINT =
  /^\[DOM\] Password forms should have \(optionally hidden\) username fields for accessibility/;

/**
 * THE CLIENT BUILDING ITS MLS STATE, which is what answering the encryption gate CAUSES.
 *
 * Benign in exactly one population: a check that has just brought a client through the PIN, or has
 * deliberately emptied its device key vault so it must. Anywhere else this line is the finding - a
 * client rebuilding a store nobody asked it to rebuild - which is why it is a needle a row names and
 * not a rule in the classifier.
 *
 * Exported alongside `FRESH_CLIENT_NARRATION`, which includes it, so the PIN rows can name this one
 * without also excusing an OIDC login and an outbox election they never provoked.
 */
export const MLS_CLIENT_INITIALISING = /^Initialising MLS\.\.\.$/;

export const FRESH_CLIENT_NARRATION = [
  // ` pkce=<method>` is `auth.ts`'s own spelling since the login took PKCE (`startOidcLogin`);
  // without it the needle matched nothing on DEV-1, 2026-10-25. Only S256: any other method is a
  // login that skipped PKCE, and it stays dirt.
  /^\[A\] login returnTo=\S+ uri=\S+ flow=\S+(?: pkce=S256)?$/,
  BROWSER_PASSWORD_FORM_HINT,
  MLS_CLIENT_INITIALISING,
  /^\[OUTBOX\] Flush deferred - tab leadership undecided; waiting for the election\.$/,
  /^\[OUTBOX\] Leadership decided as (?:leader|follower) after \d+ ms\.$/,
  /^\[PIPELINE\] Recovery attempt finished for [0-9a-f]{8}.$/,
];

/**
 * WHAT A MEMBER'S DEVICE SAYS ABOUT AN INVITATION-LINK ASK - the ADM rows' subject, on every member
 * (#2358, decided 2026-10-23: a new person is admitted only by a member). Read on ADM-1..4 of
 * `1.4.1-alpha.4` (2026-10-25), where every one of them was `unexplained` on W1 and W2.
 *
 * The ask arrives (`[JOIN_ASK]`, `[JOIN_REQUEST] asks to join`, and the forwarded `[WELCOME_REQ]`),
 * then leaves the screen when it is answered here or elsewhere (`admitted` / `declined`, with or
 * without "the ask leaves this screen"), and a Decline given HERE says the seat is withdrawn. A list
 * the ADM rows name, never a classifier rule: on a device of a conversation nobody asked to join,
 * these lines are the finding. `atLevels` throughout, so the same words at `warn` stay dirt.
 *
 * SCOPED TO THE ROW'S GROUP AND TO THE ENDINGS IT PLAYS (coordinator review, 2026-10-26). An ask
 * about another group, or a Decline in a row that never declines, stays dirt.
 *
 * @param {string} group the row's group id
 * @param {{admitted?: boolean, declined?: boolean}} [ends] the endings the row plays
 */
export function admissionMemberNarration(
  group,
  { admitted = false, declined = false, addRefused = false } = {}
) {
  const g = groupPrefixRe(group);
  return [
    atLevels(
      ['log', 'info'],
      new RegExp(
        String.raw`^\[(JOIN_ASK|WELCOME_REQ)\] \S+ has no leaf in ${g} - a new person is not added automatically, a member's approval is asked$`
      )
    ),
    atLevels(
      ['log', 'info'],
      new RegExp(
        String.raw`^\[JOIN_REQUEST\] \S+ asks to join ${g} - a member's answer is awaited$`
      )
    ),
    ...(admitted
      ? [
          atLevels(
            ['log', 'info'],
            new RegExp(
              String.raw`^\[JOIN_REQUEST\] \S+ admitted in ${g}( - the ask leaves this screen)?$`
            )
          ),
        ]
      : []),
    ...(declined
      ? [
          atLevels(
            ['log', 'info'],
            new RegExp(
              String.raw`^\[JOIN_REQUEST\] \S+ declined in ${g}( - the ask leaves this screen)?$`
            )
          ),
          // The one line that names no group: the Decline given on THIS screen. Kept to the declining rows.
          atLevels(['log', 'info'], /^\[JOIN_REQUEST\] \S+ declined - their seat is withdrawn$/),
        ]
      : []),
    // AN ADD THE GATE REFUSED WHOLE (#2505), narrated by the member who approved it: the refusal, the
    // Add abandoned before its stage, and the answer that did not happen because the ask was settled.
    // Read on alpha.5 ADM-3 (2026-10-26), where the Decline won. Only the `not-admitted` /
    // `removed-meanwhile` reasons: any other reason is a different outcome and stays dirt.
    ...(addRefused
      ? [
          atLevels(
            ['log', 'info'],
            new RegExp(
              String.raw`^\[COMMIT_RACE\] ${g} the gate refused to admit every person the Add offered \([^)]+\) - nobody added$`
            )
          ),
          // The invitation's ONE outcome line (`narrateBulkAddition`) when a Decline won the race and a
          // seat generation was carried: per group, at info only - at warn it is the client-side read
          // failure and stays dirt.
          atLevels(
            ['info'],
            new RegExp(
              String.raw`^\[GROUP\] an invitation added nobody \(removed-meanwhile\) in ${g}: AddAbortedError: The Add in ${g} was abandoned before its stage \(not-admitted\): the gate refused to admit \S+(?:, \S+)*$`
            )
          ),
          // ...and the approver's Add stopped because the ask was settled first (another member declined, or the asker withdrew).
          atLevels(
            ['info'],
            new RegExp(
              String.raw`^\[GROUP\] an invitation added nobody \(removed-meanwhile\) in ${g}: AddAbortedError: The Add in ${g} was abandoned before its stage \(removed-meanwhile\): the ask of \S+ was settled before the Add was built$`
            )
          ),
          atLevels(
            ['log', 'info'],
            new RegExp(
              String.raw`^\[JOIN_REQUEST\] approve of \S+ in ${g} did not happen - the server settled the ask meanwhile \(the Add did not happen \(removed-meanwhile\)\)$`
            )
          ),
        ]
      : []),
  ];
}

/**
 * WHAT THE JOINER'S DEVICE SAYS WHILE IT WAITS for `group`: the placeholder the waiting conversation
 * is drawn from, and how it ends. `admitted` adds "no longer awaits a member", `declined` adds
 * "never-admitted ... removing". Read on ADM-1..4 of `1.4.1-alpha.4` (2026-10-25). Only the row's
 * joiner is given it.
 *
 * @param {string} group the row's group id
 * @param {{admitted?: boolean, declined?: boolean}} [ends] the endings the row plays
 */
export function admissionJoinerNarration(group, { admitted = false, declined = false } = {}) {
  const g = groupPrefixRe(group);
  return [
    atLevels(['log', 'info'], new RegExp(String.raw`^\[DISCOVERY\] Placeholder ${g} created\.$`)),
    atLevels(
      ['log', 'info'],
      new RegExp(String.raw`^\[DISCOVERY\] "${g}" awaits a member admission$`)
    ),
    ...(admitted
      ? [
          atLevels(
            ['log', 'info'],
            new RegExp(String.raw`^\[DISCOVERY\] "${g}" no longer awaits a member$`)
          ),
        ]
      : []),
    ...(declined
      ? [
          atLevels(
            ['log', 'info'],
            new RegExp(
              String.raw`^\[DISCOVERY\] never-admitted "${g}" is no longer listed - the ask was declined or expired - removing$`
            )
          ),
        ]
      : []),
  ];
}

/** A group as the admission lines print it: its first eight hex, then an ellipsis (one or three dots). */
const groupPrefixRe = (group) => String.raw`${String(group).slice(0, 8)}(?:\u2026|\.\.\.)`;

/**
 * RM-6's manager panel narrating its own refused privacy flip: the server's `REMOVAL_EXCEEDS_ACTOR`,
 * by that code and at `debug` only. Any other code, or the same words at `warn`, stays dirt (alpha.4
 * rerun, 2026-10-25). Only RM-6's manager is given it (`archive/salon.mjs`).
 */
export const PRIVACY_REFUSED_EXCEEDS_ACTOR_NARRATION = [
  atLevels(
    ['debug'],
    /\[channelSettings\.handleTogglePrivacy failed\] ChannelApiError: \{"code":"REMOVAL_EXCEEDS_ACTOR",/
  ),
];

/**
 * WHAT ONE OF THE OWNER'S DEVICES SAYS WHEN IT VETS A DEVICE THE ROW MINTED: `[TRUST] KeyPackage for
 * <owner>:<device> vetted: pinned`, at `debug`, for exactly the `deviceIds` given.
 *
 * Two readers, one line. The OWNER (W1) vets every device a DEV row mints for it - read on DEV-2 of
 * `1.4.1-alpha.6` (2026-10-26) - and a MINTED seat vets its sibling when a row mints two (DEV-4 of
 * `1.4.1-alpha.4`, on W6). The caller passes the minted ids the seat may vet: its own id never, and
 * nothing else.
 *
 * SCOPED TO THE DEVICE, NOT THE TAG (coordinator, 2026-10-26). The client prints the user id's first
 * eight characters and the device id as the log redactor leaves it (`web-<8 hex>…-<tail>`), so the
 * needle is built from the minted id itself: a vetting of another device, of another user's device,
 * or any outcome but `pinned` stays dirt. Throws on an id of another shape rather than forgive by tag.
 *
 * @param {string[]} deviceIds the minted device ids this seat may vet, as `mintdevice.mjs` printed them
 */
export function mintedKeyPackageVettedNarration(deviceIds) {
  return deviceIds.map((id) => {
    // `<kind>-<user id>-<two-part tail>`; the user id is the account's hex id, whatever its length.
    const m = /^(web|tauri)-([0-9a-f]{8})([0-9a-f-]+)-([0-9a-z]+-[0-9a-z]+)$/.exec(String(id));
    if (!m)
      throw new Error(
        `mintedKeyPackageVettedNarration: a minted device id of an unexpected shape (${String(id).slice(0, 14)}...)`
      );
    const [, kind, user8, rest, tail] = m;
    return atLevels(
      ['debug'],
      new RegExp(
        String.raw`^\[TRUST\] KeyPackage for ${user8}:${kind}-${user8}(?:…|\.\.\.|${rest})-${tail} vetted: pinned$`
      )
    );
  });
}

/**
 * WHAT THE OWNER'S OTHER DEVICES SAY WHEN ONE MORE OF THEIRS ENROLS - the DEV rows' subject, on W1.
 *
 * `deviceEventAudience` (`deviceTrust.ts`) sends the owner's own new device to `owner-alert`: the
 * trust consumer hands the signed commit's device event to the notices, the notices sort it, and the
 * owner is told once, at first sight. All three are the mechanism DEV-1 asserts on screen, logged as
 * the coding standard requires; on a device whose owner enrolled NOTHING they are the finding, which
 * is why they are a list the DEV rows name and never a classifier rule.
 *
 * EVERY NEEDLE IS `atLevels`: the same words at `warn` or `error` stay dirt. `+0 undecided` is pinned:
 * an event the notices could not decide is the odd case and stays unexplained.
 */
export const OWNER_DEVICE_NOTICE_NARRATION = [
  atLevels(['debug'], /^\[TRUST\] \d+ device event\(s\) handed to the notices \(drain end\)$/),
  atLevels(['debug'], /^\[DEVICE_NOTICE\] \d+ device event\(s\) to sort \(\+0 undecided\)$/),
  atLevels(['log'], /^\[DEVICE_NOTICE\] a new device was added to this account \(first-sight\)$/),
];

/**
 * WHAT A CONTACT'S DEVICE SAYS WHEN THE OWNER ENROLS ONE MORE - the DEV rows' subject, on W2.
 *
 * `contact-line`: the line is written in EVERY 1:1 and group the contact shares with the owner
 * (`writeContactLines`), once per conversation, and a held group with no stored row owes none. Those
 * are the lines DEV-1 counts in the pane. The trust handoff and the sort are the same two as the
 * owner's. `atLevels` throughout; `[DEVICE_NOTICE] tree of ... unreadable, its line stays owed` is a
 * `warn` in the product and in no list, so a contact line left owed still breaks `clean`.
 */
export const CONTACT_DEVICE_NOTICE_NARRATION = [
  atLevels(['debug'], /^\[TRUST\] \d+ device event\(s\) handed to the notices \(drain end\)$/),
  atLevels(['debug'], /^\[DEVICE_NOTICE\] \d+ device event\(s\) to sort \(\+0 undecided\)$/),
  atLevels(['log'], /^\[DEVICE_NOTICE\] contact line written in [0-9a-f]{8}\.\.\.$/),
  atLevels(['debug'], /^\[DEVICE_NOTICE\] [0-9a-f]{8}\.\.\. has no stored row - no line owed$/),
];

/**
 * A FRESHLY MINTED DEVICE'S FIRST SESSION, from the wipe to its first join - read on DEV-1 and DEV-2
 * (`1.4.1-alpha.3`, 2026-10-25), where every line below was `unexplained` on the minted W3.
 *
 * Each is EXPECTED (the mint caused it) and NECESSARY (the coding standard's entry or decision log):
 * - the wipe's reload: the origin was cleared (`newdevice.mjs`), so the old socket ends (`[A] ws-`), the
 *   refresh cookie is gone and the PIN prompt is declined for it, and the login is attempted;
 * - the PKCE callback, verifier present and challenged - `challenged=no` or `pkce=none` stays dirt;
 * - the first page read before the PIN: the home feed's lives and progressive mount, and the posts
 *   page left unstored because the device key is not in hand yet;
 * - the PIN unlock a new device owes its member: the keypad, the salt asked ahead, the call view held
 *   under the lock and released, the vault already non-persistent;
 * - the external join WAITING for this device's own KeyPackage and woken when the round settles - the
 *   commit gate refuses an activation without one, so the wait is the design (its 404 read is NOT
 *   here: it is the backlog's P3 and stays dirt until the read answers 200);
 * - discovery: a device with no state renders each of the account's groups as a placeholder;
 * - the first community drain absorbing every seed offered (`N/N`, nothing already held), and an
 *   empty salon page drawn as nothing;
 * - the account's pending invitations already fulfilled by its other devices, closed with a vouch.
 */
export const FRESH_DEVICE_SESSION_NARRATION = [
  atLevels(['log'], /^\[A\] ws-$/),
  atLevels(
    ['log'],
    /^\[platform\] PIN prompt declined - refresh credential already proven dead\.$/
  ),
  atLevels(['debug'], /^\[LOGIN\] Attempt starting, checking client version\.$/),
  atLevels(['log'], /^\[A\] callback pkce=verifier challenged=yes$/),
  atLevels(['debug'], /^\[LIVE\] list$/),
  atLevels(['debug'], /^\[LIVE\] feed card: \d+ open live\(s\)$/),
  atLevels(['debug'], /^\[progressive-mount\] all \d+ mounted$/),
  atLevels(
    ['debug'],
    /^\[POSTS\] first page not stored - the device key is not in hand for this account$/
  ),
  atLevels(['log'], /^\[PIN\] Asking the salt while the keypad is up\.$/),
  atLevels(['log'], /^\[PIN\] Keypad shown \(open\) - the unlock is owed to the member$/),
  atLevels(['log'], /^\[PIN\] Salt asked while the keypad was up\.$/),
  atLevels(['debug'], /^\[CallView\] held under the PIN lock$/),
  atLevels(['debug'], /^\[CallView\] PIN lock gone$/),
  atLevels(['debug'], /^\[VAULT\] persistence already off - every slot kept$/),
  atLevels(
    ['log'],
    /^\[MLS\] externalJoin [0-9a-f]{8}\.\.\. waits for the server to hold this device's KeyPackage \((?:absent|first publication running, not read), a round is running\): the commit gate refuses an activation without one$/
  ),
  atLevels(
    ['log'],
    /^\[MLS\] externalJoin [0-9a-f]{8}\.\.\. woken by a settled key package round - reading the fact again$/
  ),
  atLevels(['log'], /^\[DISCOVERY\] Placeholder [0-9a-f]{8}… created\.$/),
  // EVERY SEED OFFERED, ABSORBED, by the backreference: `2/3` is a loss in the same sentence.
  atLevels(
    ['debug'],
    /^\[GRAINE\] absorbed (\d+)\/\1 seed\(s\) \(0 already held; endorsements verified: \d+ from the tree, \d+ from the server's published keys\) from [0-9a-f]{8}… in community [0-9a-f]{8} - salon\(s\) (?:none|[0-9a-f]{8}(?:, [0-9a-f]{8})*)$/
  ),
  atLevels(
    ['debug'],
    /^\[GRAINE\] drain over - re-reading \d+ salon\(s\) once for the seeds it brought$/
  ),
  atLevels(
    ['log'],
    /^\[PENDING\] (?:web|tauri)-[0-9a-f]{8}…-[0-9a-z]+-[0-9a-z]+ already in tree for [0-9a-f]{8}… - invitation fulfilled, vouching$/
  ),
];

/**
 * A FRESHLY MINTED DEVICE RESTORING ITS HISTORY, and saying how much of it no author proof covers -
 * read on alpha.5's DEV-2 (2026-10-26), fifteen lines on the minted W3, one per conversation restored.
 * Given to the MINTED seat of a fresh-device row only: on a device that was not just minted, a
 * restore of unproven messages is not this row's story and stays dirt. The product follow-up (one
 * summary per restore, and whether these messages should carry proofs) is the lead's, after the stable.
 */
export const FRESH_DEVICE_RESTORE_NARRATION = [
  // A hidden page's batch of rows that are not arrivals (the mint's own tab is in the background).
  atLevels(
    ['log', 'info'],
    /^\[NOTIF\] Batch into "[0-9a-f]{8}…" added \d+ while hidden, none of them an inbound message - nothing to raise\.$/
  ),
  atLevels(
    ['log', 'info'],
    /^\[AUTHORSHIP\] \d+ restored message\(s\) in [0-9a-f]{8}… relayed by [0-9a-f]{8} carry no author proof - kept, marked unverified$/
  ),
];

/**
 * A REVOKED DEVICE SIGNING ITSELF OUT - DEV-2 and DEV-3's subject on the revoked W3, read on DEV-2
 * (`1.4.1-alpha.3`, 2026-10-25). `clearAuthUnderway` ends every per-account store in turn and each one
 * says what it forgot; on any device that was NOT revoked these lines are a sign-out nobody asked for.
 *
 * NOT HERE, DELIBERATELY: `[A] logout✓<status>`. A revoked device signs out ONCE (the wipe's `clearAuth`; the
 * session-expired redirect is told `alreadySignedOut`) and a needle cannot count, so the line is forgiven by
 * {@link revokedLogoutOnce} ONLY while the live console holds exactly one (`devrows.mjs`); a
 * second one stays dirt AND fails the row's counting assertion.
 */
export const REVOKED_SIGN_OUT_NARRATION = [
  atLevels(['debug'], /^\[TRUST\] device-event consumer removed$/),
  atLevels(['debug'], /^\[outboxBlob\.clear\]$/),
  atLevels(
    ['info'],
    /^\[Push\] endPushRegistration noop \(no push registration on this platform\)$/
  ),
  atLevels(['info'], /^\[RESTORE\] generation \d+ retired \(running=false, queued asks=0\)$/),
  atLevels(
    ['log'],
    /^\[MEDIA\] signed out: staging of \d+ and replies of \d+ conversation\(s\) forgotten$/
  ),
  atLevels(['log'], /^\[OUTBOX\] signed out: \d+ control refusal\(s\) unbound from memory$/),
  atLevels(['log'], /^\[WORKSPACE-SNAPSHOT\] \d+ saved community list\(s\) erased$/),
  atLevels(['log'], /^\[WORKSPACE-SNAPSHOT\] signed out: \d+ community\(ies\) forgotten$/),
  // The MLS client torn down and its socket released (alpha.5 DEV-2): the revocation's own teardown.
  atLevels(
    ['log', 'info'],
    /^\[WS\] MLS client destroyed - its socket is released and no open may follow$/
  ),
  atLevels(
    ['log', 'info'],
    /^\[WS\] Paused - disconnect sent, socket released until the next foreground\.$/
  ),
  // The pending fetch ended by this device's own revocation (the server deleted the backlog): a designed end.
  atLevels(
    ['info'],
    /^\[PENDING\] Pending fetch ended after \d+ message\(s\): this device was revoked by its owner, nothing remains to drain$/
  ),
  // The session-expired handler was told the reset already signed out: it redirects and signs out no more.
  atLevels(
    ['log', 'info'],
    /^\[AUTH\] Session expired - the revoked-device reset already signed out; redirecting to \S+\.$/
  ),
  // Its requests refused once the session ended, the renewal latched dead, the purge that needs the
  // server's list skipped (alpha.5 DEV-2/3/6).
  atLevels(
    ['log', 'info'],
    /^\[AUTH\] 401 on GET \/api\/\S+ - renewing the token and sending the same request once more$/
  ),
  atLevels(
    ['log', 'info'],
    /^\[A\] refresh\u2717latched \(cookie already proven dead by this device revocation - not asking again\)$/
  ),
  atLevels(['log', 'info'], /^\[SYNC\] WASM purge skipped - the server list could not be fetched$/),
];

/**
 * THE REQUESTS A REVOKED DEVICE HAS REFUSED, read on alpha.5's DEV-2, DEV-3 and DEV-6: its own
 * KeyPackage gone (404), the revocation check and its last reads answered 401 once its session ended.
 * Given to the revoked seat only, beside `MINT_REFUSALS`.
 */
export const REVOKED_REFUSALS = [
  {
    path: /^\/api\/mls\/devices\/[0-9a-f]{64}\/web-[0-9a-f]{64}-[0-9a-z]+-[0-9a-z]+\/key-package$/,
    status: [404],
  },
  {
    path: /^\/api\/mls\/devices\/[0-9a-f]{64}\/web-[0-9a-f]{64}-[0-9a-z]+-[0-9a-z]+\/revoked$/,
    status: [401],
  },
  {
    path: /^\/api\/mls\/messages\/[0-9a-f]{64}\/web-[0-9a-f]{64}-[0-9a-z]+-[0-9a-z]+(\?|$)/,
    status: [401],
  },
  { path: /^\/api\/channels\/unread-counts$/, status: [401] },
];

/**
 * The ONE sign-out line of a revoked device, forgiven only where it is COUNTED as one - and counted
 * when the classifier ASKS, not from a snapshot: `readLines` is read at each match, so a second logout
 * arriving after the row's own verdict is still counted and the first is no longer forgiven.
 *
 * @param {() => string[]} readLines the seat's console lines, read live
 */
export function revokedLogoutOnce(readLines) {
  const re = /^\[A\] logout✓\d+ \d+ms$/;
  return atLevels(['log', 'info'], {
    test: (s) => re.test(s) && signOutCount(readLines()) === 1,
    toString: () => String(re) + ' (counted once)',
  });
}

/** How many sign-outs a console holds: `[A] logout✓<status>` AND `[A] logout✗` (refused or lost), the sign-outs the app sent. */
export function signOutCount(lines) {
  return lines.filter((l) => /\[A\] logout[✓✗]/.test(l)).length;
}

/**
 * WHAT THE AUTH STORE SAYS WHILE A DEVICE ERASES ITSELF - two lines, and only for a revoked device.
 *
 * `alog('clear')` and `alog('ws-')` are `auth.ts`'s own account of `clearAuth()` and of the live
 * socket coming down, which are the first two steps of `wipeRevokedDevice`. On the observer of a
 * device that was just revoked they ARE the wipe working, and they are named nowhere else: on any
 * other client, a session clearing itself and a socket dropping is the finding.
 *
 * IT FORGIVES NO OUTCOME. `[RESET] could not clear` and `[RESET] ... SURVIVED the wipe` are in no
 * list, here or anywhere, so the one thing this rung exists to catch still breaks `clean`.
 */
export const AUTH_TEARDOWN_NARRATION = [/^\[A\] clear$/, /^\[A\] ws-$/];

/**
 * A CONTENT-FREE DEBUG TAG NAMING A READ, which this project's own logging standard requires.
 *
 * `debug: [blocks.listBlockedUsers]` is a function-entry log on the blocks store, emitted wherever a
 * view that reads the block list mounts - so it appears on EVERY observer, the actor included, and
 * it carries no value that could be a finding. `CLAUDE.md` mandates a log at function entry; a rule
 * that then counted one as dirt would be asking the code to break its own standard.
 *
 * IT IS PINNED TO THE BARE TAG. Anything the store logs WITH a payload - a count, a failure, a user
 * - has a different spelling and is not forgiven here.
 */
export const BLOCK_LIST_READ_NARRATION = [/^\[blocks\.listBlockedUsers\]$/];

/** The overlay stack registering and releasing the panels a check opens, and a navigation closing them. */
export const OVERLAY_STACK_NARRATION = [
  /^\[overlayStack\] (?:register|release) \w+#\d+, depth \d+$/,
  /^\[historyOverlay\] a navigation closes \d+ open overlay\(s\)$/,
];

/** The drain's checkpoint of progress markers: a boot step, said once per ingest. */
export const BULK_INGEST_CHECKPOINT =
  /^\[MLS\] Bulk ingest checkpoint landed - committing its progress markers\.$/;
/**
 * THE DECISIONS A WEB SEAT LOGS AT DEBUG WHILE IT COMES UP, read on ADM-11 and ADM-12 against dev
 * (2026-12-22), where W6 was PASS-DIRTY on them with no warn and no error. Each is the entry or
 * decision log the coding standard asks for, said per boot or per socket (re)open, and each names the
 * decision it took: the place-seen baseline a place moved to (`placeSeen.svelte.ts`), the live-list
 * and sibling-call signals heard with or without a reader mounted (`liveListSignal.ts`,
 * `siblingCallSignal.ts`), and the sibling-in-a-call check run at session start (`callPresence.ts`).
 * None is the end of a defect: none carries a failure, and each failure of the same tags is a `warn`
 * with other words (`copy not saved`, `a reader ... threw`, `could not be told`) that stays dirt.
 * `atLevels(['debug'])`, so the same words at another level stay dirt too.
 */
export const STARTUP_DECISION_NARRATION = [
  atLevels(['debug'], /^\[NAV\] place-seen \S+: baseline (?:null|\d+) -> \d+ \(total \d+\)$/),
  atLevels(
    ['debug'],
    /^\[liveListSignal\] (?:(?:frame|socket-open): (?:no feed card is mounted here, nothing asked|the feed card reads the list)|another tab heard a change of the live list)$/
  ),
  atLevels(
    ['debug'],
    /^\[siblingCallSignal\] (?:(?:frame|socket-open|another tab heard a sibling call change|the return to the foreground): (?:nobody follows the sibling check here, nothing asked|the sibling check runs)|(?:frame|socket-open) while hidden: asked on the return to the foreground|back in the foreground: a change was heard while hidden, asked)$/
  ),
  atLevels(['debug'], /^\[callPresence\] checking whether a sibling device is in a call$/),
  // THE STARTUP OF A WEB SEAT, read on ADM-11 / ADM-12 against dev (2026-12-22, 176 unexplained lines on
  // W6): each is a debug decision or a one-time capability record the coding standard asks logged, and
  // none carries a failure (a thrown round is a `warn` with other words, `a round threw`, that stays dirt):
  //  - a batch gate (`users/batch`, `avatar-presence`) opening a round, releasing the ids queued during
  //    it, or reset with the ids staying queued;
  //  - the opened state of a community read, and the first sight of a group queueing its tree read
  //    (the read's own outcome, `N member(s) read after ...`, is classified in the boot list);
  //  - the web host's chosen MLS capability, logged ONCE per document with the engine facts.
  atLevels(
    ['debug'],
    /^\[BatchGate\] [\w/-]+: (?:round of \d+ id\(s\)|\d+ id\(s\) queued during the round leave together|reset, \d+ queued id\(s\) stay)$/
  ),
  atLevels(['debug'], /^\[STATE\] reading the opened state of community [0-9a-f]{8}$/),
  atLevels(['debug'], /^\[GROUP_LABEL\] [0-9a-f]{8}\.\.\. first sight - the tree read is queued$/),
  // PINNED to the one capability a Chromium or Firefox web seat must choose, at the one level the
  // line is emitted at (`appendLog` -> console.log): `tab-election` on an engine that HAS a
  // SharedWorker is a defect accused where it fails (mlsHostCapability.ts), so it stays dirt.
  atLevels(
    ['log'],
    /^\[MLS-HOST\] capability=shared-worker \(SharedWorker and Web Locks present, compiled in\); build=\S*; facts=\{.*\} engine=".*"$/
  ),
];

/**
 * WHAT A SEAT SAYS OF ITSELF WHILE IT COMES UP AND A ROW OPENS PANELS, for the salon rows (RM-4 to RM-6)
 * to name instead of widening the shared classifier: the startup decisions of a web seat
 * ({@link STARTUP_DECISION_NARRATION}) and the overlay stack registering and releasing the panels the
 * row opens ({@link OVERLAY_STACK_NARRATION}). RM-5 ended PASS-DIRTY on exactly these on every seat
 * (read 2026-12-23, `1.12.2-alpha.7`) while its assertions passed in all three orders. Each line is
 * pinned to its own sentence and level; an `error` or `warn` of the same tags stays dirt.
 */
export const SEAT_BOOT_NARRATION = [
  // PINNED TO `debug`, the level the overlay stack says them at; the shared list is level-free because
  // other rows spread it, so the level is added here, for the salon rows only.
  ...OVERLAY_STACK_NARRATION.map((re) => atLevels(['debug'], re)),
  ...STARTUP_DECISION_NARRATION,
];

/**
 * WHAT ANY PAGE LOAD SAYS ABOUT ITSELF, so a row that RELOADS a client names it instead of widening
 * the classifier. Each is a function-entry or restore log the project's standard requires and none
 * carries a value that could be a finding: the brand's fit measurement, the text-zoom measurement,
 * the notification-preference fetch, the Graine key-group registry being restored before the drain
 * (the boot step of the v2 reader - its COUNT is not asserted here), and the two unread-count reads.
 *
 * THEY ARE PINNED TO THEIR OWN SENTENCES and applied only by a row that provoked a reload
 * (`graineauth.mjs` reloads W2 on purpose to re-read history). A client that did not reload and
 * says one of these has booted without being asked, which is a finding.
 */
export const PAGE_BOOT_NARRATION = [
  /^\[CanariBrand: name (?:fits|does not fit) in \d+px\]$/,
  /^\[textZoom: font \d+px over a \d+px rem box -> --text-zoom [\d.]+\]$/,
  /^\[notificationPreferences\.fetch\]$/,
  /^\[GRAINE\] key-group registry restored before the drain - \d+ group\(s\)/,
  // The salon unread counts (2026-10-08) are read from the server at every boot, once when the
  // communities load and once when the live stream opens. Seen first on GRAINE-AUTH-6, 2026-10-13.
  /^\[UNREAD\] (?:communities loaded|live stream back): \d+ salon\(s\) unread on the server, \d+ count\(s\) moved here$/,
  // THE REST OF A RELOADED PAGE'S DECISIONS, read on GRAINE-AUTH-1, -2 and -6 (2026-10-22), each a
  // decision the coding standard requires logged: the restored list, the snapshot replacing it, the
  // counts request joined, the avatars not asked for, the route preloads, the drain's checkpoint and
  // the view's first page. `[STRAY]` is forgiven ONLY with nothing refused and nothing unanswered.
  /^\[RESTORE\] kept \d+ salon row\(s\) the community load owns$/,
  /^\[RESTORE\] \d+ conversation row\(s\) seeded - history follows$/,
  /^\[WORKSPACE-SNAPSHOT\] the list on screen is the server's now \(\d+ community\(ies\)\)$/,
  /^\[UNREAD\] communities loaded: joined the counts request already in flight$/,
  /^\[AvatarPresence\] \d+ of \d+ have no photo - not requested$/,
  /^\[RoutePreload\] \{"pathname":"\/[a-z]*","first":true\}$/,
  BULK_INGEST_CHECKPOINT,
  /^\[STRAY\] compared \d+ tree\(s\): \d+ roster\(s\) in one read, 0 refused, 0 not answered \(nobody removed in them\)$/,
  /^\[CHAT_VIEW\] channel_ messages \d+ \(hasNewMessage=(?:true|false), response=[a-z/-]+\)$/,
  // THREE MORE, read on the first live FLOOR draw on dev (1.4.1-alpha.3, 2026-10-25): the device
  // notices kept across the reload, the trust consumer taking over device events, and the at-rest
  // format the session's first checkpoint is sealed in (`legacy` until the blob-header writer may
  // follow its reader - the format is the reading, so it is pinned by name and any other is dirt).
  /^\[DEVICE_NOTICE\] \d+ unseen new-device alert\(s\) restored$/,
  /^\[TRUST\] device-event consumer registered$/,
  /^\[MLS\] web checkpoint seal format: legacy \(WASM ChaCha20\)$/,
  // THE BOOT'S OWN DECISIONS, read on GRAINE-AUTH-1, -2 and -6 against `dev.78988dd` (2026-11-15),
  // where every reload was PASS-DIRTY on them. Each is the decision log the coding standard asks for,
  // said once per boot (or once per key group), and none carries a value that could be a finding:
  // the tab-commit drain's three states, the guidance and birthday reads (`seenHelps`, `birthdays`:
  // what the device held and what the server answered), the router and publish queue coming up, the
  // avatar token and own-photo presence, the peer names read from the device, the boot's community
  // read, the tab leader link, the boot pull, the drain gate per key group (not yet drained, then
  // drained - the pair is the gate working), the unread census inputs, the admission vouchers
  // waiting for that drain, and the window waking on its first gesture. An ERROR or WARN of the same
  // tags (`[seenHelps] ... refused`, `[birthdays] ... could not`) is not matched and stays dirt.
  /^\[TAB-COMMIT\] drain \((?:executors registered|this tab is unavailable|this tab is ready)\)$/,
  /^\[seenHelps\] local copy: \d+ seen, \d+ owed, confirmed by an earlier answer - drawn now$/,
  /^\[seenHelps\] server answered: \d+ seen, \d+ owed$/,
  /^\[birthdays\] own birthday: device copy (?:true|false), asking the server$/,
  /^\[birthdays\] own birthday read: (?:set|none), change opens \S+$/,
  /^\[birthdays\] today \(\d{4}-\d\d-\d\d\): \d+ celebrant\(s\)$/,
  /^\[router\] ready - deferred one-shot inputs may be taken$/,
  /^\[PUBLISH-QUEUE\] started$/,
  /^\[AvatarUrl\] avatar token adopted$/,
  /^\[ownProfilePhoto\] presence for the signed-in account: (?:true|false)$/,
  /^\[PEER-NAMES\] \d+ name\(s\) read from the device, no network$/,
  /^\[BOOT_READS\] asking \d+ communities in \d+ request\(s\)$/,
  /^\[TAB\] leader link published: connected$/,
  /^\[PENDING\] boot pull issued - the restore seeded the conversation rows$/,
  /^\[QUEUE\] group [0-9a-f]{8} not known drained: pulled=(?:true|false) pulling=(?:true|false) owed=(?:true|false) socket=(?:true|false) idle=(?:true|false)$/,
  /^\[QUEUE\] group [0-9a-f]{8} drained \(pull ended\) - waking \d+ waiter\(s\)$/,
  /^\[RESTORE\] [0-9a-f]{8} unread \d+ of \d+ held, read point: (?:saved|seed|own|none)$/,
  /^\[RESTORE\] unread census: \d+ conversation\(s\) counted from the upgrade's local read seed, \d+ with a badge, \d+ unread in all, \d+ removed or pending \(they take no mark\)(?:, badged: [0-9a-f]{8}(?: [0-9a-f]{8})*)?$/,
  /^\[GRAINE\] \d+ admission voucher\(s\) not observed yet: key group [0-9a-f]{8} is not drained on this device$/,
  /^\[GRAINE\] key group [0-9a-f]{8} drained - observing the admission vouchers of community [0-9a-f]{8}$/,
  /^\[CHANNEL\] channel_[0-9a-f]{8} stored page drawn \(\d+ row\(s\)\) before the server page$/,
  /^\[CHAT_VIEW\] channel_ entry settled: pinned=(?:true|false) isNearBottom=(?:true|false) newestVisible=(?:true|false) rows=\d+ fromBottom=\d+$/,
  /^\[nav\] gotoAppPath -> \/[a-z]*$/,
  /^\[ATTENTION\] a gesture after idleness - this window is attended again$/,
  // THE BOOT OF A RELOADED WEB SEAT, read on OFF-2 against dev (2026-12-03), where every reload was
  // PASS-DIRTY on them with no warn and no error among 166 lines: the mail tab coming up for an account
  // with no school address, the IndexedDB stores opening, the ledgers and nicknames restored, the
  // profile batch, the admin counts re-asked when the socket opens, the Graine history requests that
  // wait (or are not asked) because no other device is online, the group labels drawn, the restore's
  // census, and the key-group versions. Each is a decision the coding standard asks logged; an ERROR
  // or WARN of the same tags is not matched and stays dirt.
  /^\[MAIL(?:-STORE|-WATCH)?\] (?:transport: the relay at \S+ \(screen\)|load eligibility|eligibility from the account's own address: \w+|the mail tab is shown \(no school address on this device: the sign-in asks for it\)|warm up|resume requested \(state \w+\)|nothing is remembered: the mailbox stays signed out|following the new-mail notification facts)$/,
  /^\[idbConnection\.open\] \{"db":"CanariDB\w*(?:_[0-9a-f]{8}\.\.\.)?","version":\d+\}$/,
  /^\[LEDGER\] opened the ledgers the MLS state carries for [0-9a-f]{8}\.\.\. - \d+ key\(s\)$/,
  /^\[NICKNAME\] (?:\d+ nickname\(s\) of \d+ conversation\(s\) restated for the notifications|\d+ salon placement\(s\) changed)$/,
  /^\[USER\] profile batch: \d+ id\(s\), \d+ asked again after the cache expired$/,
  /^\[adminQueueCounts\] (?:link back: counts asked again|socket-open: no badge is drawn, nothing asked|the socket opened: counts asked again)$/,
  /^\[GRAINE\] the history of community [0-9a-f]{8} (?:is not asked: no other member, and none of our other devices on its key group is online to receive the request|waits for a device: \d+ member\(s\) answered "I hold nothing" from every device online, and each has another device on the key group, offline - asked at the next start)$/,
  /^\[GRAINE\] the history of community [0-9a-f]{8} waits for a member to come online - \d+ member\(s\) could answer and none has a device online$/,
  /^\[GRAINE\] retention sweep dropped 0 seed\(s\) whose messages are gone \(held=\d+, live=\d+\)$/,
  /^\[GROUP_LABEL\] [0-9a-f]{8}\.\.\. (?:\d+ member\(s\) read after first sight|tree not read after first sight - this device does not hold it; the label stays generic)$/,
  /^\[KEY_GROUP_VERSIONS\] \d+\/\d+ community version\(s\) known, \d+ private salon version\(s\)$/,
  /^\[NOTIF_PREF\] bound to the account - its persisted set until the server answers$/,
  /^\[SEEN_TREND\] \d+ post\(s\) drawn from the device copy, \d+ aged out, \d+ withheld and \d+ kept row\(s\)$/,
  /^\[postNotifStore\] \d+ notification\(s\) drawn from the device, no network$/,
  /^\[CHANNEL\] history of every salon declared stale \(0 load\(s\) in flight\)$/,
  /^\[keyboardViewport\] baseline \d+ -> \d+ \(settled\)$/,
  /^\[RESTORE\] unread census: \d+ conversation\(s\) counted from the upgrade's local read seed, \d+ with a badge, \d+ unread in all, \d+ removed or pending \(they take no mark\)(?:, badged: [0-9a-f]{8}(?: [0-9a-f]{8})*)? - the history replay of \d+ conversation\(s\) took \d+ ms on screen, \d+ ms hidden$/,
  /^\[CHAT_VIEW\] [0-9a-f]{8} entry settled: pinned=(?:true|false) isNearBottom=(?:true|false) newestVisible=(?:true|false) rows=\d+ fromBottom=\d+$/,
  /^\[chat\.entry\] short thread: asking for older history \(window \d+\)$/,
  /^\[HISTORY_GRANT\] client floor [\d.]+ - "[^"]+" offered$/,
  ...STARTUP_DECISION_NARRATION,
];

/**
 * WHAT MINTING A GROUP AND ADDING SOMEONE SAYS, on the creator and on the newcomer, read on OFF-2 against
 * dev (2026-12-03): the "Nouvelle discussion" gesture (overlays, the group created and inviting the
 * people chosen, selected from the group-create), the name statement the creator sends, the join push
 * per device (and, per OTHER device of the same accounts that is offline, "no push ... the newcomer
 * asks for its register at its next connection"), and on the newcomer the Welcome's own narration: the
 * register it owes then receives, the invitations fulfilled, the name taken from the join push, the
 * selection, and the notification for a message already read. Every line is a decision or a hand-off
 * the coding standard asks logged. IT FORGIVES NO OUTCOME: a Welcome that never lands, a refused
 * commit and any warn or error of the same tags have other spellings and stay dirt.
 */
export const GROUP_MINT_NARRATION = [
  /^\[overlayStack\] (?:register|release) \w+#\d+, depth \d+$/,
  /^\[GROUP\] created a named group; inviting the \d+ person\(s\) chosen$/,
  /^\[SELECT\] [0-9a-f]{8}\.\.\. from=(?:group-create|tap)$/,
  /^\[GROUP_NAME\] (?:creation's name statement for [0-9a-f]{8}…: sent - the row dated|name of [0-9a-f]{8}… dated \d+ taken from [0-9a-f]{8}'s join push|stating the group's name silently: [0-9a-f]{8} in [0-9a-f]{8}…)$/,
  /^\[JOIN_PUSH\] [0-9a-f]{8}\.\.\. (?:join push -> \S+ \(addressable when its Welcome was answered\)|no push to \S+ - the server answered its Welcome offline; the newcomer asks for its register at its next connection)$/,
  /^\[REGISTER\] [0-9a-f]{8}\.\.\. (?:owes its register - the next reconciliation asks for it|register received \(join push\) - no longer asked)$/,
  /^\[PENDING\] \S+ already in tree for [0-9a-f]{8}… - invitation fulfilled, vouching$/,
  /^\[NOTIF\] Inbound in [0-9a-f]{8}… at \d+ is already read here - nothing raised\.$/,
  /^\[REGISTER\] Answered \S+'s register in [0-9a-f]{8}… \(\d+ nickname\(s\), sealed\)$/,
  /^\[CATCHUP_WRITES\] close: \d+ reaction\(s\) and \d+ conversation save\(s\) to write$/,
];

/**
 * WHAT A CHECK THAT CREATES A SALON, POSTS IN IT AND GRANTS A MEMBER ACCESS SAYS, per seat, so
 * COMM-8 names the narration it PROVOKES instead of widening the shared classifier.
 *
 * Read on COMM-8 against `dev.78988dd` (2026-11-15), `PASS-DIRTY` since the row existed. Every line
 * is a decision or a hand-off the coding standard asks the app to log, with the ids shrunk the way
 * the app shrinks them: the overlay stack registering and releasing the panels the check opens, the
 * new salon being joined and its view settling, the first send held until the salon is loaded and
 * released the moment it is (the pair is the gate working), the unsent ledger forgetting what the
 * server holds, the access list loaded and edited, the grant echoed back, the admission of the
 * grantee (one Welcome per device, so `no join push` for a key group is the other door being
 * correctly shut), the history/seed answer and the drain re-reading once for what it brought.
 *
 * IT FORGIVES NO OUTCOME: a refused admission, a withheld seed, a Welcome that never lands and any
 * `warn`/`error` of the same tags have other spellings and stay dirt; and COMM-8 still asserts the
 * absence of the seed on the excluded client by name.
 */
export const SALON_SESSION_NARRATION = [
  /^\[nav\] gotoAppPath -> \/[a-z]*$/,
  ...OVERLAY_STACK_NARRATION,
  /^Joined channel [0-9a-f]{8}…$/,
  /^\[CHAT_VIEW\] channel_ entry settled: pinned=(?:true|false) isNearBottom=(?:true|false) newestVisible=(?:true|false) rows=\d+ fromBottom=\d+$/,
  /^\[CHAT_VIEW\] channel_ messages \d+ \(hasNewMessage=(?:true|false), response=[a-z/-]+\)$/,
  /^\[SEND\] channel send [0-9a-f]{8}\.\.\. HELD: salon [0-9a-f]{8} is not loaded on this device yet$/,
  /^\[SEND\] channel send [0-9a-f]{8}\.\.\. released: its salon is loaded$/,
  /^\[CHANNEL\] page of [0-9a-f]{8} decoded after its salon entry was decided$/,
  /^\[SALON-UNSENT\] \d+ entr\(y\/ies\) forgotten: the server holds them$/,
  // The sender's own row going out and settling under the server's id. A `failed` or `removed` echo
  // is another spelling and stays dirt.
  /^\[SALON-ECHO\] [0-9a-f]{8}… (?:sending|settled as [0-9a-f]{8}…)$/,
  /^\[channelSettings\.loadChannelAccess\] channel_[0-9a-f]{8}…$/,
  /^\[channelSettings\.addAllowedUser\] \{"channelId":"channel_[0-9a-f]{8}…","userId":"[0-9a-f]{8}…"\}$/,
  /^\[CHANNEL\] #[0-9a-f]{8}… updated - canWrite=(?:true|false|unchanged) writePolicy=\w+$/,
  /^\[GRAINE\] ADMIT salon grantee [0-9a-f]{8} to [0-9a-f]{8} \(community [0-9a-f]{8}\)$/,
  /^\[JOIN_PUSH\] [0-9a-f]{8}\.\.\. is a key group - no join push to \S+$/,
  /^\[GRAINE\] answered [0-9a-f]{8}…:\S+ with \d+ seed\(s\) in \d+ page\(s\)$/,
  // ALL ABSORBED OR ALL ALREADY HELD, never a shortfall: \`absorbed 2/3 (0 already held)\` is the shape
  // of an answer whose seeds were refused (the app's own comment over the line says so).
  /^\[GRAINE\] absorbed (?:(\d+)\/\1 seed\(s\) \(\d+ already held|0\/(\d+) seed\(s\) \(\2 already held)(?:; endorsements verified: \d+ from the tree, \d+ from the server's published keys)?\) from \S+ in community [0-9a-f]{8} - salon\(s\) .+$/,
  /^\[GRAINE\] drain over - re-reading \d+ salon\(s\) once for the seeds it brought$/,
  /^\[QUEUE\] Welcome for key group [0-9a-f]{8}\.\.\. - not announced to the conversation layer$/,
  /^\[WELCOME\] [0-9a-f]{8}\S* is a KEY-DISTRIBUTION group \(server row\) - installing it as a seed carrier$/,
  // The GRANTEE's side of the same admission: its device is told a Welcome is owed and does NOT open
  // a second door by external commit. The sibling saying the owed-ness could not be READ is not
  // matched and stays dirt.
  /^\[GRAINE\] salon [0-9a-f]{8} of [0-9a-f]{8}: a Welcome is owed to this device \((?:welcome-queued|add-in-flight)\) - not joining by external commit, the admitter's Welcome is the door$/,
];

/**
 * WHAT GRP-3 (a member removed from a group) SAYS ABOUT ITS OWN SETUP AND ITS REMOVAL, per row.
 *
 * Read on GRP-3 against `dev.78988dd` (2026-11-15). The group is created with a member whose seven
 * devices all take the Add, so each device is announced, pushed its history (`join push ->`, one per
 * Welcome delivered: a push is a per-device act, not a repeat) and then found already in the tree by
 * the pending-invitation sync, which vouches and retires the row (`already in tree`, the line the
 * 2026-09-15 fix made fire ONCE per device instead of on every sync). The Remove itself is narrated
 * on the acting device (`removed from the group (committed)`) and writes the notice under the id
 * every member's device writes. The overlay stack is the panel the check opens, and the group view
 * settling is the group form of the `channel_` line.
 *
 * NOTHING HERE FORGIVES AN OUTCOME: a push that was NOT DELIVERED, a Welcome pushed twice, a refused
 * Remove and any warn/error have other spellings and stay dirt. GRP-3 still asserts the removed
 * device's eviction and the absence of a way back by name.
 */
export const GROUP_REMOVAL_ROW_NARRATION = [
  ...OVERLAY_STACK_NARRATION,
  BULK_INGEST_CHECKPOINT,
  /^\[JOIN_PUSH\] [0-9a-f]{8}\.\.\. join push -> [0-9a-f]{8}…:\S+$/,
  /^\[PENDING\] \S+ already in tree for [0-9a-f]{8}… - invitation fulfilled, vouching$/,
  /^\[REMOVE_MEMBER\] [0-9a-f]{8} removed from the group \(committed\)$/,
  /^\[NOTICE\] memberRemoved written on the acting device in [0-9a-f]{8}… as [0-9a-f]{8} - the id every member's device writes$/,
  /^\[CHAT_VIEW\] [0-9a-f]{8} entry settled: pinned=(?:true|false) isNearBottom=(?:true|false) newestVisible=(?:true|false) rows=\d+ fromBottom=\d+$/,
];

/**
 * A seat whose served tree holds no leaf of its account is not joined from outside: a member's Add is
 * its door (admission fix-forward, slice 3). The ONE line ADM-12's new person narrates for that decision.
 */
export const NEW_PERSON_NOT_BUILT =
  /^\[MLS\] externalJoin [0-9a-f]{8}\.\.\. the served tree holds no leaf of this account - not built: a new person enters a group conversation by a member's Add \(admission fix-forward, slice 3\)$/;

/**
 * WHAT A FRESHLY MINTED DEVICE'S FIRST SESSION SAYS (HEAL-NEW-0, the W3 mint), per row.
 *
 * Read on HEAL-NEW-0 against `dev.78988dd` (2026-11-15). A device with no state boots, shows the PIN
 * keypad and asks the salt, publishes its first KeyPackage, finds the groups it is already a leaf of
 * and the ones it must wait to be Added to, restores what its sibling relays and mounts the feed.
 * Every line is a decision the coding standard asks the app to log, and each is the ONLY trace of
 * why the device is in the state it is in:
 *  - the commit gate refusing an external join until the server holds this device's KeyPackage, and
 *    the wake when the round settles (`externalJoin ... waits`, `woken`, `round waits`); the tree
 *    holding the account's OTHER device is "a member's Add is its door", not a join built here;
 *  - a restored message marked unverified because its author's device has no leaf and no pin yet:
 *    the sentences are pinned to THAT cause (`no leaf in the tree and no pin - no trusted key`),
 *    any other reason an authorship cannot be proven stays dirt, and a FORGED proof is refused
 *    elsewhere with its own line;
 *  - the history of a community not asked because nobody could answer (info, with its reason);
 *  - the PIN keypad's own sequence, the overlay gate it registers, and the call view held under it;
 *  - the feed and its video player mounting (`[LIVE]`, `[VideoPlayer]`, `[media-seg]`,
 *    `[progressive-mount]`), the device panel listing, the placeholder of a group discovered.
 * The boot's own lines come with it (`PAGE_BOOT_NARRATION`), the mint being a boot.
 */
export const FRESH_DEVICE_FIRST_SESSION_NARRATION = [
  ...PAGE_BOOT_NARRATION,
  ...OVERLAY_STACK_NARRATION,
  /^Initialising MLS\.\.\.$/,
  /^\[PIN\] (?:Asking the salt while the keypad is up\.|Salt asked while the keypad was up\.|Keypad shown \(open\) - the unlock is owed to the member)$/,
  /^\[overlayStack\] (?:register|release) gate PinModal \(Modal\)(?:, z \d+)?$/,
  /^\[CallView\] (?:held under the PIN lock|PIN lock gone)$/,
  /^\[VAULT\] persistence already off - every slot kept$/,
  /^\[POSTS\] first page not stored - the device key is not in hand for this account$/,
  /^\[LIVE\] feed card: \d+ open live\(s\)$/,
  /^\[VIDEO\] network link changed: now \w+$/,
  /^\[VideoPlayer\] (?:mounted as feed|load \d+ started|intrinsic \d+x\d+ in a \d+x\d+ box)$/,
  /^\[media-seg\] open: \d+ bytes, \d+ segment\(s\) of \d+$/,
  /^\[media-seg\] stream \S+ \(video\/mp4; codecs="[^"]+"\) through MediaSource, paced \(\d+ head, \d+ s ahead\)$/,
  /^\[media-seg\] stream \S+: holding at segment \d+ \(paced\)$/,
  /^\[progressive-mount\] all \d+ mounted$/,
  /^\[DevicePanel\] Found \d+ device\(s\)$/,
  /^\[DISCOVERY\] Placeholder [0-9a-f]{8}… created\.$/,
  /^\[GRAINE\] the history of community [0-9a-f]{8} is not asked: no other member, and none of our other devices on its key group is online to receive the request$/,
  /^\[MLS\] externalJoin [0-9a-f]{8}\.\.\. waits for the server to hold this device's KeyPackage \((?:absent|first publication running, not read), a round is running\): the commit gate refuses an activation without one$/,
  /^\[MLS\] externalJoin [0-9a-f]{8}\.\.\. woken by a settled key package round - reading the fact again$/,
  /^\[MLS\] externalJoin [0-9a-f]{8}\.\.\. the tree holds this account's other device and not this one - not built, a member's Add is its door$/,
  // THE SAME DECISION FOR A NEW PERSON (admission fix-forward, slice 3): a seat whose tree holds no leaf of
  // its account is not joined from outside; a member's Add is its door. Read on ADM-12's W9 (2026-12-22).
  NEW_PERSON_NOT_BUILT,
  /^\[MLS\] fresh key package round waits for the round in flight to settle$/,
  /^\[AUTHORSHIP\] restored (?:deletion of )?[0-9a-f]{8} not provable (?:here|now): \S+ has no leaf in the tree and no pin - no trusted key$/,
  /^\[AUTHORSHIP\] \d+ restored message\(s\) in [0-9a-f]{8}… relayed by [0-9a-f]{8} carry no author proof - kept, marked unverified$/,
];

/**
 * WHAT CREATING A GROUP SAYS ABOUT ITSELF, and both lines are load-bearing rather than chatter.
 *
 * `[blocks.isBlockedWith] <payload>` is the function-entry log this project's own standard requires
 * (`CLAUDE.md`: a log at function entry, at decisions, at error branches), emitted because every
 * creation path ASKS the server whether the target is blocked before opening a conversation nobody
 * wanted. Its payload is the ANSWER, which is the useful half - so unlike
 * {@link BLOCK_LIST_READ_NARRATION} this one cannot be pinned to a bare tag, and it is pinned to
 * the tag at the START of the sentence instead.
 *
 * `[SYNC] bulk.addedDeviceIds: <ids>` names exactly which devices got into the staged commit,
 * immediately before the Welcomes go out. That is the single most useful line in the phase this
 * campaign spends the most time on, and a rule that counted it as dirt would be asking the code to
 * stop saying the thing worth saying.
 *
 * `[NOTICE] memberAdded written on the acting device ...` (#2412, `visibleNotices.ts`) is the adder
 * writing its own "X was added" line under the frame's id, so no member reads it as relayed. A
 * `debug` line, and only at `debug`: met on FLOOR-2's first alpha.4 PASS (2026-10-25).
 *
 * The block question is also exported alone (`ADD_BLOCK_QUESTION_NARRATION`): an Add refused at the
 * add lock asks it and then builds nothing, so the lock loser of a race is forgiven that line only.
 *
 * IT IS NOT A WIDER CLASSIFIER. Every check that forgives these is a check that CREATED A GROUP, so
 * it provoked them; a check that did not create one and sees them has found something, and gets no
 * forgiveness from here.
 */
export const ADD_BLOCK_QUESTION_NARRATION = /^\[blocks\.isBlockedWith\]/;

export const GROUP_CREATION_NARRATION = [
  ADD_BLOCK_QUESTION_NARRATION,
  /^\[SYNC\] bulk\.addedDeviceIds: /,
  atLevels(
    ['debug'],
    /^\[NOTICE\] memberAdded written on the acting device in [0-9a-f]{8}… as [0-9a-f]{8} - the id every member's device writes$/
  ),
];

/**
 * WHAT A REMOVE SAYS ABOUT ITSELF ON THE DEVICE THAT MADE IT - forgiven only to a seat whose gesture
 * WAS a Remove (`raceForgiveness`), met on CC-2's first alpha.4 PASS (2026-10-25).
 *
 * `[REMOVE_MEMBER] <id> removed from the group (<outcome>)` (`useConversations.svelte.ts`) ends the
 * gesture, and only two outcomes are a removal that happened: `committed`, and `already-out` - the
 * other racer's commit took the leaves first, which is what CC-3 asks for. `unconfirmed` and
 * `not fully removed` stay dirt. `[NOTICE] memberRemoved written on the acting device ...` is the
 * remover's own line (#2412), at `debug` only, like its Add twin above.
 */
export const REMOVE_NARRATION = [
  atLevels(
    ['log'],
    /^\[REMOVE_MEMBER\] [0-9a-f]{8} removed from the group \((?:committed|already-out)\)$/
  ),
  atLevels(
    ['debug'],
    /^\[NOTICE\] memberRemoved written on the acting device in [0-9a-f]{8}… as [0-9a-f]{8} - the id every member's device writes$/
  ),
];

/**
 * WHAT A LARGE-GROUP ROW (`archive/big.mjs`) MAKES ITS SEATS SAY - forgiven to the BIG rows only,
 * at `debug` only, read on the alpha.5 BIG-1/BIG-2 runs (2026-10-26, coordinator's list).
 *
 * ANY SEAT: a bulk Add lands as one batch, and the drain that ingests it commits its progress
 * markers once its checkpoint is sealed. `PAGE_BOOT_NARRATION` forgives the same words to a seat
 * that reloaded; a BIG row produces them on seats that did not.
 *
 * A1 ONLY (`bigRowNarration`): the phone opening the row's conversation sets its edge-swipe
 * exclusions and clears them on leaving, and its share targets follow the conversation list when a
 * new group arrives - ALL of them present (`N of N`); one missing stays dirt. A browser seat draws
 * none of these, so on one they are a finding. The same words at warn or error are never forgiven.
 */
export const BIG_ANY_SEAT_NARRATION = [
  atLevels(
    ['debug'],
    /^\[MLS\] Bulk ingest checkpoint landed - committing its progress markers\.$/
  ),
];

/** The phone's own lines in a BIG row - see `BIG_ANY_SEAT_NARRATION`. */
export const BIG_A1_NARRATION = [
  atLevels(['debug'], /^\[GESTURE\] (?:left|right)-edge exclusion (?:over \d+\.\.\d+ px|cleared)$/),
  atLevels(['debug'], /^\[ShareTargets\] (\d+) of \1 present \(conversations changed\)$/),
];

/** The BIG-row narration a seat is given: every seat the bulk-ingest line, A1 its own lines too. */
export const bigRowNarration = (device) =>
  device === 'A1' ? [...BIG_ANY_SEAT_NARRATION, ...BIG_A1_NARRATION] : [...BIG_ANY_SEAT_NARRATION];

/**
 * AN ADD CANCELLED BECAUSE ANOTHER DEVICE HOLDS THE GROUP'S ADD LOCK (`groupCreation.ts`,
 * `notAdded('add-lock-busy')`) - forgiven per row, on the seat that lost CC-1's lock race and
 * nowhere else. Anywhere else an Add the lock cancelled is a lost gesture and stays dirt.
 */
export const ADD_LOCK_REFUSED_NARRATION = [
  /^\[GROUP\] an invitation added nobody \(add-lock-busy\) in [0-9a-f]{8}\.\.\.$/,
];

/**
 * THE APP NARRATING A DELETION IT LEARNT OF - the peer-side half of the DEL phase's whole subject.
 *
 * In a phase whose every row deletes a group on purpose, this line is the mechanism reporting
 * success. In any other phase a group disappearing underneath a check is a finding, so it is NAMED
 * here and applied NOWHERE - which is what every list in this section is, and is not the same thing
 * as classifying it: nothing in `BENIGN` claims it, so a runner that does not ask for it still sees
 * it as dirt.
 *
 * IT MOVED HERE FROM `del.mjs` ON 2026-09-05, when the second file of the same phase needed it.
 * `del1.mjs` owns DEL-1 alone, produces the identical sentence on the identical peer, and had no
 * forgiveness of any kind - so DEL-1 recorded `PASS-DIRTY` on its own subject. A per-phase needle
 * living inside ONE of a phase's two runners is a needle the other cannot use.
 *
 * IT NAMES A REAL PERSON, so the needle matches the SHAPE and no display name enters the repository:
 * the accounts behind W1 and W2 are the campaign's own, and `idcheck.mjs` refuses a commit that
 * carries one. `[INFO]` is deliberately not in the pattern either - the level is not what makes the
 * line expected, and anchoring on it would let a re-levelled line reappear as dirt.
 */
export const PEER_DELETED_NARRATION = /Group deleted by .+ - conversation marked removed$/;

/**
 * THE ONE SENTENCE A DELIVERY CROSSING IS ALLOWED TO SAY, and it says it once per session.
 *
 * A row is offered by the live socket AND by the pending pull, and an acknowledgement cannot land
 * before a pull already in flight - so a device is handed the same row twice, decrypts it once, and
 * acknowledges it again. Three of the four shapes that produces are crossings nothing can prevent.
 * They used to print per occurrence; FWD-2 measured that at 23 of 25 back-to-back forwards, which
 * is a rate rather than an event, so the app now says the whole sentence ONCE per shape and counts
 * the rest (`BaseMlsService.REPEAT_MEANS`). A check that reloads a client still meets that first
 * one, and it has no opinion about delivery plumbing.
 *
 * IT IS KEYED ON THE ACCUSING PHRASE'S ABSENCE, AND ON NOTHING AT THE END OF THE LINE. The fourth
 * shape - a LIVE frame for a row already acknowledged, which no crossing explains and which would
 * be the server publishing a row twice - opens its explanation with `THE SERVER PUBLISHED THE SAME
 * ROW TWICE`, immediately after the dash, so a negative lookahead there is exact. The first attempt
 * anchored on the routine branch's trailer instead and forgave nothing at all: this observer
 * TRUNCATES a captured line, and the trailer is precisely the part that gets cut.
 */
export const DELIVERY_CROSSING_NARRATION = [
  /^\[QUEUE\] delivery .* arrived twice - (?!THE SERVER PUBLISHED)/,
];

/**
 * THE REFUSAL A CLIENT THAT HAS JUST DELETED ITS OWN COOKIES GETS BACK, forgiven per row.
 *
 * Any runner that mints a device - `newdevice.mjs`, and every row that calls it - clears the Canari
 * origin and logs the browser back in through the IdP. The boot that follows asks for a refresh with
 * no refresh cookie to present, and `401` is the correct answer: it is the wipe WORKING, and the one
 * observation in the capture that says so.
 *
 * PINNED TO `401`, so it can swallow nothing else. A `500` from core-service on the same path is a
 * dead auth service and stays dirt; so does a `403`. And it is opt-in for the reason every list here
 * is: outside a mint, a `401` on `/api/auth/refresh` is a session that died under a user.
 */
export const MINT_REFUSALS = [{ path: /^\/api\/auth\/refresh(\?|$)/, status: [401] }];

/**
 * WHAT THE OIDC CALLBACK SAYS WHEN IT WORKS - the sound of the login primitive doing its job.
 *
 * EVERY NEEDLE NAMES A SUCCESS SPELLING, which is what stops the list swallowing a failure: the
 * status line is pinned to `200` and the state check to `matches: true`, so a `500` from
 * core-service or a mismatched OIDC state stays dirt and stays the finding.
 *
 * The whole documented trail is here on purpose. `ignoringExpectedLog` reports the needles that
 * matched NOTHING, so a dry needle in this list says the callback took a path it usually does not -
 * which is worth seeing, and is destroyed by a list trimmed to what one run happened to emit.
 */
/**
 * THE IDENTITY PROVIDER'S OWN CONSOLE, which is not this application's and never was.
 *
 * `login.mjs` drives the real login, so the observed TAB navigates to Authentik and back - and a
 * console observer follows the tab, not the origin. Everything Authentik's own front end says while
 * it renders its password stage therefore lands in this rig's `unexplained` bucket, attributed to
 * Canari. HEAL-REVOKE-9 collected ten such lines on its first run, and every row that logs in
 * collects them: it is not that row's noise, it is the shape of the instrument.
 *
 * NAMED RATHER THAN PATTERN-MATCHED ON "authentik", because a needle wide enough to cover a foreign
 * application is a needle wide enough to cover ours the day a message of ours mentions it. These are
 * the sentences that IdP prints, and `ignoringExpectedLog` reports any that stop matching.
 *
 * THIS IS A DISPOSITION AND NOT THE FIX. The fix is to attribute a console line to the ORIGIN that
 * emitted it and classify anything that is not `SITE` (or `tauri.localhost`) as foreign - the phone
 * report already has exactly that idea for other Android apps, and the browser report has no notion
 * of it at all. That change rewrites the classifier every runner shares, so it ages a large part of
 * the ledger and belongs between rungs. Filed in `backlog.md`.
 */
/**
 * WHAT A DEVICE HOLDING NO MLS STATE SAYS WHILE IT BUILDS ONE - true of a WIPED device and of a
 * FRESH MINT alike, which is the whole reason this list is separate from both.
 *
 * IT WAS FILED UNDER THE WRONG NAME FOR ONE RUN. Both needles were written against HEAL-REVOKE-2,
 * where the observer was a device that had just been revoked, and they went into
 * `REVOKED_RETURN_NARRATION` on that reading. HEAL-REVOKE-3 mints a REFERENCE device minutes later
 * and produced every one of them again, on a client that has never been revoked - so the shared
 * cause is not revocation, it is an empty store. A disposition filed under a cause it does not have
 * is a disposition that will be missing on the next observer that needs it, and this is what that
 * looks like: five unexplained lines on a device doing exactly the right thing.
 *
 * - `[PENDING] Group ... absent locally -> recovery requested`. The device is a member of a group
 *   with another device still waiting to be added, and cannot perform the Add because it holds no
 *   MLS state for that group. `actions.ts` names the branch in as many words - *"after a recovery
 *   forgetGroup, the conversation stays active but the group has left WASM: calling addMember would
 *   loop on `Group not found`"* - so asking for re-admission IS the mechanism, not a fallback around
 *   one. A finding anywhere a device is supposed to already hold what it is being asked to serve.
 * - `[GRAINE] community ...: the local group is stale, rejoining`. The device holds a community's
 *   key-distribution group the server lists no row for it in. On a device with no state that is the
 *   external join arriving before the roster does, and rejoining is the repair.
 *
 * NEITHER FAILURE SIBLING IS HERE. `[PENDING] Group ... recovery request failed:` has a different
 * spelling and is in no list, so the outcome this seam exists to produce can still break `clean`.
 */
export const NO_LOCAL_STATE_NARRATION = [
  /^\[PENDING\] Group [0-9a-f]{8}… absent locally -> recovery requested$/,
  /^\[GRAINE\] community [0-9a-f]{8}: this device holds the distribution group but the group holds NO row for it \(\d+ device\(s\) for this user\) - the local group is stale, rejoining$/,
];

/**
 * WHAT A DEVICE THAT WAS REVOKED SAYS WHILE IT COMES BACK - the HEAL-REVOKE rung's own subject.
 *
 * Every line here is a revoked device behaving correctly, and each is a finding anywhere else:
 *
 * - the login refusing with `device_revoked`, which is the row's premise. It is deliberately still
 *   `console.error` in the product (see `isExpectedLoginOutcome`, which exempts it): that path WIPES
 *   local state, and an erasure deserves a line that accuses. So the product is right to shout and
 *   this rung is right to expect it, which is exactly what a per-row disposition is for.
 * - the in-app diary's echo of the same sentence.
 * - the two refresh lines: a revoked device's cookie IS dead, and the platform saying it will not
 *   ask again is the credential latch working rather than a session being lost.
 *
 * TWO NEEDLES THAT LIVED HERE FOR ONE RUN ARE NOW IN `NO_LOCAL_STATE_NARRATION`, and the correction
 * is worth more than the lines. They were written against HEAL-REVOKE-2 as things a REVOKED device
 * says; HEAL-REVOKE-3 mints a reference device minutes later and produced all of them again, on a
 * client that has never been revoked in its life. They were never about revocation - they are about
 * holding NO MLS STATE, which a wiped device and a fresh mint are equally.
 *
 * NOT NAMED HERE, DELIBERATELY: `[QUEUE] delivery ... arrived twice`. That is a real defect with its
 * own backlog entry, it also dirties TAB-3b, and forgiving it on this rung would hide the one thing
 * in this window that is not the row's subject. A row that stays `PASS-DIRTY` on a filed defect is
 * reporting honestly; a row made clean by widening a needle is not.
 */
export const REVOKED_RETURN_NARRATION = [
  /^\[INIT\] Login failed \(device_revoked\):/,
  /^Error: Cet appareil a .* r.voqu.\./,
  /^\[platform\] PIN prompt declined - refresh credential already proven dead\.$/,
  /^\[A\] refresh.latched \(cookie already proven dead - not asking again\)$/,
  /^\[LOGIN\] Attempt starting, checking client version\.$/,
];

export const IDP_CONSOLE_NARRATION = [
  /^authentik\(early\): version \S+$/,
  /^%c\[(DEBUG|INFO|WARN)\]%c \((controller\/locale|ws|api\/[^)]+|flow\/[^)]+)\):%c/,
  /^authentik\/stages\/\w+: (started|cleared) focus observer$/,
  /^authentik\/stages\/redirect: redirecting to url from server \S+$/,
  /^Skipping focus, (target is not visible \S+|no target ?)$/,
];

export const OIDC_LOGIN_NARRATION = [
  /^\[auth\] handleOidcCallback isDesktop: (true|false)$/,
  /^\[auth\] savedState present: true matches: true$/,
  /^\[auth\] redirectUri: \S+ coreUrl: \S+$/,
  /^\[auth\] POSTing to core-service \/api\/auth\/oidc\/callback/,
  /^\[auth\] core-service response status: 200$/,
  // `(miconnect)` names the provider the token came from, the product's spelling on 1.4.1 (DEV-1,
  // 2026-10-25); the bare form is the older client's.
  /^\[auth\] got access_token(?: \(miconnect\))?, saving user: \S+$/,
  /^\[auth\] handleOidcCallback complete$/,
  /^\[callback\] starting handleOidcCallback, code length: \d+$/,
  /^\[callback\] handleOidcCallback resolved, user: \S+$/,
  /^\[callback\] goto -> \S+$/,
  /^\[callback\] goto resolved$/,
];

/**
 * WHAT THE DEVICE PANEL SAYS WHEN A RUNNER DRIVES IT - `purge-devices.mjs`'s own trail.
 *
 * A mint abandons the id it replaced and a revocation row deletes a device on purpose, and both go
 * through the product's panel rather than the database. These five sentences are that panel
 * narrating a click the runner performed.
 *
 * ITS THREE `console.error` AND TWO `console.warn` SPELLINGS ARE NOT NAMED HERE, deliberately: a
 * panel that failed to delete is the finding, and this list may only forgive the panel succeeding.
 * Outside a runner-driven purge, `[DevicePanel] Deleted device ...` is somebody's device
 * disappearing, which is why it is a needle and never a `BENIGN` rule.
 */
export const DEVICE_PANEL_NARRATION = [
  /^\[DevicePanel\] Loading devices and sessions for user: \S+$/,
  /^\[DevicePanel\] \d+ live session\(s\)$/,
  /^\[DevicePanel\] Found \d+ device\(s\)$/,
  /^\[DevicePanel\] Deleting device \S+$/,
  // `deviceRowRemoval.ts` (#2450) says the eight first characters and nothing else: the old
  // `(groups cleaned: N, keyPackages: N)` tail is gone, and its needle forgave nothing on alpha.5.
  /^\[DevicePanel\] Deleted device \S+$/,
];

/**
 * WHAT THE CAMERA TAB AND A REEL'S PUBLISH SAY WHEN THEY WORK, forgiven by the REEL rows alone.
 *
 * Every line is a `console.debug` the reels code writes on its success path: the camera opening
 * and being given back, the cap read from the server, the capture's transitions, the take, the
 * re-encode, the upload and the publish. Measured on the Mi 9T on 2026-10-02, where they were the
 * whole of REEL-1's and REEL-2's `unexplained`. A failure spelling - `the reel limits could not be
 * read`, `failed at`, `cancelled by the member` after a publish - is NOT here: it is the finding.
 * The feed the reel lands on adds a line of its own (`[media-seg]` streaming a feed video) and the
 * caption field one (`KeyboardHeightMemory`).
 */
export const REEL_NARRATION = [
  /^\[camera\] opening (environment|user)$/,
  /^\[camera\] opened (environment|user): .+$/,
  /^\[camera\] released$/,
  /^\[reel-capture\] cap \d+ ms$/,
  /^\[reel-capture\] \w+ -> \w+ on \w+$/,
  /^\[reel-capture\] the take was dismissed$/,
  /^\[reel-recorder\] recording \S+$/,
  /^\[reel-recorder\] take: \d+ bytes, \S+$/,
  /^\[reel-publish\] publish pressed$/,
  /^\[reel-publish\] start: \w+, \S+, \d+ bytes$/,
  /^\[reel-publish\] published \S+$/,
  /^\[reel-publish\] the sheet was dismissed$/,
  /^\[video-prep\] start: .+$/,
  /^\[video-prep\] plan: \d+x\d+, \d+ kb\/s, [\d.]+ s$/,
  /^\[video-prep\] done in \d+ ms: \d+ -> \d+ bytes, .+$/,
  /^\[media\] encryptAndUpload: .+, \d+ bytes, .+$/,
  /^\[media-seg\] stream \S+ \(.+\) through MediaSource$/,
  /^\[VIDEO\] viewer opens with (the app's|its own) sound$/,
  /^\[KeyboardHeightMemory\] portrait: \d+px$/,
];

/**
 * NO LIST FOR THE WIPE'S OWN NARRATION, and the absence is the measurement.
 *
 * A HEAL-REVOKE row provokes three sentences by revoking a device - `[SECURITY] Revoked device
 * detected`, and `wipeDeviceToFactory`'s `[RESET]` bookends - and one was written for them on
 * 2026-08-29 before anything was asked. `NOTABLE`'s `/forget|revoke|reset|corrupt/i` already claims
 * all three, so they have never reached `unexplained` and have never dirtied a run: the list would
 * have forgiven nothing and reported three dry needles on every row of the rung forever, which is
 * the same false signal an unexplained line is, pointed the other way.
 *
 * `classify-selftest.mjs` pins the four lines this reasoning rests on - the three that are `notable`
 * and gate nothing, and `[RESET] N store(s) SURVIVED the wipe`, which is `console.error` and breaks
 * `clean` where HEAL-REVOKE-1's open P1 would speak.
 */

/**
 * THE PHONE'S NATIVE HALF, CLASSIFIED - the third surface, which had a `grep` where the other two
 * have classifiers.
 *
 * It replaces `logcatNotable`, a keyword filter, and a filter is not an observation: it answered
 * "does this line contain a scary word", never "is every line here expected". Measured 2026-08-16
 * against a real 2 627-line capture, that predicate marked 43 lines that are not this app at all - 39
 * from the WebView's own Chrome-Sync subsystem (`get_updates_processor.cc`, `syncer_proto_util.cc`)
 * and four `Could not create Worker com.linkedin.android.litrackingcomponent...`, which is A DIFFERENT
 * APP's WorkManager job landing in the same buffer. Gating a verdict on that would have made the
 * phone permanently dirty, and dirt that is always there is dirt nobody reads.
 *
 * SO THE PARTITION IS BY OWNERSHIP FIRST, SEVERITY SECOND. Only lines this application emitted can
 * break `clean`; everything else is COUNTED by tag, so the blind spot is visible in the record
 * instead of being silently forgiven. A number beside a tag says "this is here and it is not ours";
 * dropping it entirely would say nothing at all.
 *
 * `Tauri/Console` IS DELIBERATELY EXCLUDED, and counted so the exclusion is legible. Those lines are
 * the app's TypeScript console, which `watch(a1)` already captures over CDP with a stack frame and
 * the network events around it - strictly more than logcat's flattened copy. Classifying them twice
 * would double every web-side finding and let the two halves disagree. What CDP CANNOT see is the
 * native side - `CanariRust`, `CanariFCM`, the keystores, the workers, a `AndroidRuntime` crash -
 * which is exactly what this covers, and the reason a phone check that only watched CDP had observed
 * half its client.
 *
 * The `EXPLAINED` list is measured, not imagined: every entry was read off a real capture, and
 * anything native that matches none of them lands in `unexplained` verbatim, which breaks `clean`.
 * That is the same contract as the server observer - a line is either expected AND named here, or it
 * is a finding.
 *
 * @param {string[]} lines raw logcat, as {@link logcatSince} returns it
 * @param {string} label which client this is, for the record
 */
export function logcatReport(lines, label = 'A1') {
  /**
   * Tags this application's own code writes - Kotlin by NAME, Rust by SHAPE.
   *
   * The Kotlin half is a list because it is one. The Rust half cannot be: `env_logger` emits the
   * MODULE PATH as the tag, so the set is every module of this binary and of every crate it links -
   * `openmls::tree::sender_ratchet`, `mls_core::state`, `hyper_util::client::legacy::connect::http`.
   * Enumerating that is a list that goes stale on a `cargo update`, which is how the old tag
   * whitelist silenced the MLS core for months.
   *
   * `::` IS THE DISCRIMINATOR, and it was checked against the population rather than assumed: over a
   * 28 464-line unfiltered capture of the whole device, no Android tag contains `::` and every tag
   * that does belongs to this binary. Bare snake_case is deliberately NOT used even though
   * `tokio_tungstenite` wants it - `audio_hw`, `usf_sensor_hal`, `wpa_supplicant` and `word_detector_0`
   * are all platform tags of the same shape, and a discriminator that cannot separate them would
   * hand this app the platform's failures.
   */
  const OURS_BY_NAME =
    /^(CanariRust|CanariFCM|CanariWorker|CanariApp|CanariBoot|CanariNotifAction|CanariOutboxRetry|MlsDeviceKeyStore|NativeCacheKey|PushSecretKeystore|KeyboardMedia|MainActivity|mines_app_lib|tokio_tungstenite|RustStdoutStderr|Tauri\/Plugin)$/;
  const RUST_MODULE = /^[a-z][a-z0-9_]*(::[a-z0-9_]+)+$/;
  const isOurs = (tag) => OURS_BY_NAME.test(tag) || RUST_MODULE.test(tag);

  /**
   * Every native shape seen on a healthy run, each named. Ordered only for readability - the first
   * match wins, and none of these overlap.
   */
  const EXPLAINED = [
    ['lifecycle', /^(onPause|onResume|onCreate|onDestroy|onNewIntent): /],
    // The keyboard opening or closing, and ONLY when it actually moved: the line sits behind
    // `if (view.paddingBottom != ime)` in `MainActivity.applyKeyboardInsets`, so it is a decision
    // being recorded rather than a tick. MSG-8 types into the composer, which is what raises it.
    ['ime-inset', /^IME inset: \d+ -> content padding$/],
    ['keystore-read', /^retrieve: success alias=/],
    // The install's native cache key (`NativeCacheKey.ensure`, every process start): found, or made
    // once on the first start of an install - and that one creation is the only `store:` it causes.
    ['native-cache-key', /^ensure: (present|created)$/],
    ['native-cache-key-store', /^store: success alias=canari_native_cache_key$/],
    ['keystore-health', /^checkKeystoreHealth: Keystore operational/],
    ['push-secret', /^processPendingPushSecret: /],
    ['installer', /^recordInstallerPackage: /],
    ['fcm-token', /^FCM token synced/],
    ['fcm-received', /^onMessageReceived: type=/],
    ['fcm-foreground-skip', /^App in foreground -> MLS handled by the foreground/],
    // `decryptProtoWithCommits` is the same success reached AFTER the catch-up applied the commits
    // the phone missed - NOTIF-2 was the first row to print it (2026-09-27), as its two siblings
    // below already spell both names.
    [
      'fcm-decrypt',
      /^(tryDecrypt|decryptProto|decryptProtoWithCommits): (MLS state loaded|success)/,
    ],
    // ── the channel-push path, which had no rule at all until 2026-09-21 ────────────────────────
    // Seven lines of it were NOTIF-18's whole native dirt, and not one of them belongs to that row:
    // any push for a salon message raises them, so they are named here rather than forgiven per-row.
    // Every pattern is copied from its `Log.` call site in `CanariFirebaseMessagingService.kt`, not
    // from the capture - a rule written from one observation matches one observation.
    //
    // The route line carries a `→` between the type and the group. It is matched as `\S+` rather
    // than spelt, so this file stays ASCII and the rule survives that arrow being normalised.
    ['fcm-channel-route', /^type=channel \S+ groupId=\S+ - background channel notification$/],
    // `session` is `\S*` and not `\S+`: `senderSessionId` defaults to the empty string at the call
    // site, so the old rule stopped matching in exactly the case worth catching. `missing=` is
    // REQUIRED - the call site emits it unconditionally since 2026-09-24, and a rule that tolerated
    // its absence would go on matching a build that had quietly lost the discriminator.
    [
      'fcm-channel-generic',
      /^handleChannelMessage: no seed\/ciphertext -> generic notification channel=\S+ session=\S* missing=\S+$/,
    ],
    // What that generic banner leaves out: the author and the mention the server named, which only an
    // open proves. Explained, because the blind banner it rides on is already `notable` on its own.
    [
      'fcm-channel-blind-no-author',
      /^handleChannelMessage: blind banner -> no author, no mention \(server named sender=\S* mentioned=(true|false)\) channel=\S+$/,
    ],
    // The generic banner above, COUNTED: the phone tells `/api/mls/push/blind-banner` once the
    // banner is up. Only a 2xx is explained - a refused report is a blind banner the fleet never saw.
    [
      'fcm-channel-blind-reported',
      /^reportBlindBanner: HTTP 20[01] channel=\S+ missing=\S+ held=(true|false) refused=\S+$/,
    ],
    [
      'fcm-channel-redraw',
      /^handleChannelMessage: seed landed while the generic banner was going up -> redrawing channel=\S+ index=\d+$/,
    ],
    // No title and no body since 2026-10-22: a release log line carries no content (nativeLogContent.test.ts).
    [
      'fcm-channel-notify',
      /^handleChannelMessage: notification posted showsMessage=(true|false) bodyChars=\d+ mentionsMe=(true|false) speaker=(Named|Unnamed|Unproven) hasAvatar=(true|false)$/,
    ],
    // The salon line's speaker could not be NAMED, for a reason a banner ordinarily meets: a v1 row
    // (which proves no author), a name the app has not resolved
    // yet, no name file yet, another account's file. The FAULTS (`unreadable`, `no-names`,
    // `no-sender-id`, `no-account`) are WARN on the phone and deliberately match nothing here.
    [
      'fcm-channel-speaker-unnamed',
      /^\[SALON_AUTHOR\] author UNNAMED reason=(v1-session|not-in-name-book|no-name-file|other-account) author=\S* channel=\S+ -> 'someone' and a '\?' disc$/,
    ],
    [
      'fcm-channel-names-unread',
      /^\[SALON_AUTHOR\] display_names\.json names nobody reason=(no-name-file|other-account) channel=\S+$/,
    ],
    // The seed arriving on its own push, and being stored. `decryptProto: graine key material` is a
    // DIFFERENT branch from the `success` one above - that one decrypted a message, this one
    // recognised key material and decrypted nothing - so it needs its own rule rather than a wider
    // alternation, which would let a failed message decrypt pass as a seed.
    // BOTH READERS, since the catch-up keeps key material too (channel-encryption section 18): the
    // prefix names which one - the direct decrypt, or the one run after applying missing commits.
    [
      'fcm-graine-material',
      /^(decryptProto|decryptProtoWithCommits): graine key material, \d+ seed\(s\)$/,
    ],
    // A COMMIT APPLIED, NOTHING TO DRAW - `parseNativeDecrypt` on `control-frame`, which Rust returns
    // only AFTER the frame was processed. Every roster change pushes one to each device, and NOTIF-19
    // makes one on purpose. The frame that could NOT be decrypted is another line and stays out.
    [
      'fcm-control-frame',
      /^(decryptProto|decryptProtoWithCommits): control frame applied - state advanced, nothing to render$/,
    ],
    ['fcm-silent-nothing', /^Silent push group=[0-9a-f]+ shows nothing - nothing to render in it$/],
    // THE PROMISED REDRAW KEPT: the seed a held banner waited on landed, and the banner is redrawn.
    [
      'fcm-channel-drain',
      /^drainPendingChannelFrames: \d+ banner\(s\) waiting on this key material -> redrawing$/,
    ],
    ['fcm-graine-absorb', /^absorbGraineSeeds: stored \d+ seed\(s\) group=[0-9a-f]+$/],
    // WHERE THE SEED CAME FROM (channel-encryption section 19): the mirror, or the frame the message
    // carried. Both are the primary path now. What is NOT here, deliberately: `openSeedFrame: no
    // frame on this push` (a sender older than section 19 - on this rig every client is current, so
    // it is a regression), the ABSENT and UNKNOWN localities, a frame that yielded no key material,
    // and a frame holding no seed for its own message. Each is a defect upstream on a current rig.
    [
      'fcm-seed-source',
      /^handleChannelMessage: seed source=(mirror|frame) channel=\S+ session=\S+ index=\d+$/,
    ],
    // The frame sealed one commit ahead of a key group this phone holds - the join that rotated the
    // session happened while it was shut, which is NOTIF-20's own shape. The catch-up is the answer.
    [
      'fcm-seed-frame-catchup',
      /^openSeedFrame: seed frame refused group=[0-9a-f]+ locality=LOCAL -> commit catch-up$/,
    ],
    // THE BACKGROUND WELCOME (channel-encryption section 20, NOTIF-21 2026-09-28): a killed phone
    // added to a group joins it from the push - the route, the join, and the seat promoted. Plus
    // the two re-queues that put a frame behind its own group's Welcome on the one push lane
    // (`WELCOMES_ON_LANE`): each is the frame WAITING for a join that is proven queued, not a
    // failure, and the refusal line that would have preceded the old sleep does not appear.
    ['fcm-welcome-route', /^isWelcome=true -> groupId=\S+ qId=\S+ - background join$/],
    ['fcm-welcome-joined', /^processReceivedWelcomeBackground: \S+ group joined group=\S+$/],
    ['fcm-membership-active', /^markMembershipActive: HTTP 20[01] group=\S+$/],
    [
      'fcm-requeue-behind-welcome',
      /^tryDecrypt refused group=[0-9a-f]+: its Welcome is queued behind this frame -> re-queued after it$/,
    ],
    [
      'fcm-channel-requeue-behind-welcome',
      /^handleChannelMessage: the Welcome into key group [0-9a-f]+ is queued behind this push -> re-queued after it channel=\S+ index=\d+$/,
    ],
    ['fcm-notify', /^(showNotification|refreshBadgeSummary|thread): /],
    // A re-draw of an announced message that is a new post (a held salon mention moving channel once
    // its seed lands, or a blind banner swiped away first) is reposted silent - see `RepostAlert`.
    [
      'fcm-repost-silent',
      /^showMessageNotification: a re-draw is a new post -> reposted silent \(groupId=\S+ channel=\S+ existing=(true|false)\)$/,
    ],
    // ── the silent half of the notification surface, which the list knew nothing about ──
    // Every one of these is a DECISION, not a tick: a silent frame shows nothing, and a silent frame
    // FROM SELF means another device of this account read the conversation, so this device's
    // notification must go (`CanariFirebaseMessagingService` 1214-1224, 1311-1316). NOTIF-4 asserts
    // exactly that dismissal - and then landed `PASS-DIRTY` on 2026-08-22 because its own success
    // path was unnamed here: the classifier knew the SHOWING half and not the CANCELLING half.
    // BOTH SHAPES OF "a silent frame shows nothing". The first is the ordinary one now: a silent
    // frame's plaintext has exactly one consumer, call signalling, and calls are held off - so it
    // is not decrypted at all, which is 10.7 s of Argon2 and an 8 MB read NOT spent on the lane
    // the next message is queued behind (NOTIF-11, 2026-09-07). It says so ONCE PER PROCESS,
    // because it states a compile-time constant and a per-message copy of that is noise - this
    // row recorded three of them before the one-shot was added. The second is the calls-enabled
    // path, which decrypts and still shows nothing.
    ['fcm-silent-skip', /^FCM silent -> its plaintext has no consumer while calls are off/],
    ['fcm-silent', /^FCM silent -> nothing to show for a silent frame, and no state was written$/],
    ['fcm-cancel-self', /^FCM silent from self -> cancelling notification for group=/],
    // ALL THREE OUTCOMES, because "no notif for" is the same decision reaching a shade that is
    // already clear - a cancel that finds nothing is not a different event, it is this one arriving
    // second. THE THIRD ARM IS THE REACTION ONE and it was missing: a reaction to one of your
    // messages lives under its own id since 2026-09-17, so reading the conversation cancels TWO
    // notifications and the function logs twice. The Kotlin grew a branch and this alternation did
    // not, which is the drift the two comments above already describe - it cost NOTIF-9 and
    // NOTIF-11 a FAIL each on 2026-09-22, both on a run whose own assertions had passed.
    [
      'fcm-cancel',
      /^cancelConversationNotification: (reaction notif removed|notif removed|no notif for) group=/,
    ],
    ['fcm-cache', /^(writeFcmCache|fetchAvatar): /],
    // The Kotlin half of the handoff named above, at the moment it accepts the work.
    [
      'ws-notif-accept',
      /^notifyMessageFromWebSocket: queued groupId=[0-9a-f]+ mentionsMe=(true|false) sentAt=\d+$/,
    ],
    // THE REACTION ARM, WHICH LEFT NOTIF-15 `PASS-DIRTY` OVER ITS OWN SUCCESS PATH - the same way
    // NOTIF-4 landed there in 2026-08-22 for the cancelling half of the line above. This is the
    // handler stating, at DEBUG, that it recognised a reaction push and is about to draw it; the
    // row that asserts the drawing cannot then be dirtied by the app saying it happened.
    //
    // ONLY THE `D` SITE, DELIBERATELY. Its sibling at `W` - "reaction push without groupId -
    // dropped, nothing to attach it to" - is a push that reached the device and was thrown away,
    // which is a real loss and must keep surfacing.
    ['fcm-reaction', /^reaction: group=[0-9a-f]+ actor=[0-9a-f]+$/],
    // ── the boot receiver, and the reason it fires without a boot ────────────────────────────────
    // ANDROID REPLAYS THE BOOT BROADCAST TO A PACKAGE LEAVING THE STOPPED STATE, so `force-stop`
    // followed by a launch delivers `LOCKED_BOOT_COMPLETED` then `BOOT_COMPLETED` on a device that
    // has been up for five days - reproduced 2026-09-07 with `BroadcastQueue ...
    // BOOT_COMPLETED_BROADCAST_COMPLETION_LATENCY_REPORTED ... receiversSize:2` in the same capture.
    // That is LIFE-3's state exactly, and its four `CanariBoot` lines are the receiver doing the one
    // thing it exists for. The `W` and `E` sites of the same file are deliberately NOT here: a token
    // fetch that failed, an empty token, an unwritable `fcm_token.txt` and an absent
    // `push_context.json` each name a real loss and must keep surfacing.
    ['boot-receiver', /^onReceive: android\.intent\.action\.[A-Z_]+ -> push token re-registration/],
    [
      'boot-token',
      /^reRegisterToken: (token (unchanged|ROTATED)|context\/secret absent -> backend refresh deferred)/,
    ],
    ['boot-outbox', /^drainPendingOutbox: (outbox empty|done, \d+ message\(s\) still queued)/],
    // 2xx ONLY. The site logs whatever the backend answered, so a rule over `HTTP \d+` would explain
    // away a 500 as readily as a 201 - and this is the call that keeps the push token addressable.
    ['fcm-token-refresh', /^refreshTokenOnBackend: HTTP 2\d\d$/],
    // ── the WorkManager job, both ends, on three tags ───────────────────────────────────────────
    // `MlsBackgroundWorker` is where a push with no deadline lands; LIFE-4 (doze) is the row that
    // sees it, because a dozing phone is exactly what defers work to it. The failure branches of
    // the same file - max retries, missing `push_context.json`, absent `mls.bin`, a lock never
    // acquired - are `W`/`E` and stay unexplained.
    [
      'worker-run',
      /^doWork: (starting \(attempt \d+\)|app in foreground -> MLS handled by the foreground|MLS state=\d+ bytes|background cleanup completed)/,
    ],
    ['worker-wrapper', /^(Starting work for fr\.emse\.canari\.|Worker result SUCCESS for Work \[)/],
    ['worker-done', /^\[mines_app_lib\] Background Worker completed successfully$/],
    // ── the background decrypt's DIAGNOSTIC LADDER, named so it is reported rather than silent ───
    // `tryDecrypt refused` is not a failure of the row: it is the push path saying it could not
    // decrypt in the background and is about to find out why, and both answers below it are
    // ordinary. It reaches `notable` on every capture (see the notable test), so a reader always
    // sees it - what it must not do is break `clean` on a row whose message then arrives, which is
    // what LIFE-4 measured on 2026-09-07: refused, 0 commits since epoch 144, fallback to the
    // worker, message delivered exactly once.
    ['fcm-decrypt-refused', /^tryDecrypt refused group=[0-9a-f]+ locality=[A-Z]+$/],
    ['fcm-locality', /^groupLocality: epoch=-?\d+ group=[0-9a-f]+$/],
    [
      'fcm-catchup',
      /^(fetchCommitsFromBackend: \d+ commit\(s\) since epoch=-?\d+|catchup: no commit to catch up \(epoch=-?\d+\) -> fallback)$/,
    ],
    // THE BACKGROUND PUSH FETCHING ITS OWN PROTO, the successful half of a wake: the GET and the
    // answer's size, twice per push on the Mi 9T (the second after the catch-up). It left NOTIF-2, 19
    // and 20 `PASS-DIRTY` on 2026-10-05 with nothing else - the failure spelling (`proto received=
    // false`, an HTTP status) is not matched, so it still surfaces.
    ['fcm-fetch-proto', /^doFetchProto: (GET http:\/\/\S+|proto received=true \(\d+ chars\))$/],
    ['outbox-drain', /^(drainOutboxBackground|sendQueuedMessagePush): /],
    ['worker-flag', /^resetFailureFlag: flag reset/],
    ['paths', /^\[mines_app_lib\] \[Path\] /],
    // ── the Rust half, silenced by the old tag whitelist and therefore never classified before ──
    // Each of these was read off a real capture; the module path is already in the tag, so matching
    // the bracketed prefix the logger repeats would only restate it.
    ['mls-benign-drop', /^\[mls_core::messaging\] Benign /],
    ['mls-state', /^\[mls_core::(state|messaging)\] /],
    ['mls-commands', /^\[mines_app_lib::commands::mls\] /],
    ['push-commands', /^\[mines_app_lib::commands::push\] /],
    // THE SOCKET TRIGGER'S OWN SUCCESS PATH, WHICH LEFT NOTIF-1b `PASS-DIRTY` OVER IT. Both halves
    // of one handoff: Rust says the native builder took the work, Kotlin says it queued it. NOTIF-1b
    // is THE row whose notification comes from the WebSocket rather than from a push, so these two
    // lines are the thing it asserts happening - the same reason `fcm-reaction` below is named.
    // The REFUSAL is deliberately not covered: `native builder refused` means the builder declined
    // the work and the reader may get nothing, which must keep surfacing.
    [
      'ws-notif-queued',
      /^\[mines_app_lib::commands::notifications\] \[NOTIF\] native builder queued for /,
    ],
    ['storage-commands', /^\[mines_app_lib::commands::(storage|cookies)\] /],
    ['background-send', /^\[mines_app_lib::mobile::background\] /],
    // openmls at DEBUG is the key schedule narrating itself - one line per derivation, several per
    // frame. It is loud and it is not a signal; an ERROR from the same module is not covered here
    // and cannot be, because the `E` branch above returns before any rule is consulted.
    [
      'openmls-debug',
      /^\[openmls::(schedule|tree::secret_tree|tree::sender_ratchet|framing::private_message)/,
    ],
    ['sql', /^\[sqlx::query\] /],
    ['http-pool', /^\[(hyper_util|reqwest)::/],
    ['websocket', /^\[(tokio_tungstenite|tungstenite)(::[a-z_:]+)?\]/],
    ['tauri-asset', /^\[tauri::manager\] Asset/],
    ['jni-attach', /^\[jni::wrapper::java_vm::vm\] /],
    ['tauri-plugin', /^Tauri plugin: /],
    // Rust's stdout capture relays the WebView's own startup chatter under an app tag. It is the
    // engine's line wearing our tag, so it is named rather than left to read as ours.
    ['webview-stdout-relay', /^\[\d{4}\/\d{6}|^\[(INFO|WARNING|ERROR):/],
  ];

  const parsed = [];
  const skipped = { unparsed: 0, tauriConsole: 0 };
  const foreign = {};

  for (const raw of lines) {
    if (!raw || raw.startsWith('---------')) continue;
    // TWO FORMATS, because two producers. `logcatSince` takes adb's default (`threadtime`:
    // `MM-DD hh:mm:ss.mmm PID TID L Tag: msg`) while the captures `verify-on-device.py` left on disk are
    // `brief` with a time column (`MM-DD hh:mm:ss.mmm L/Tag(PID): msg`). A parser that knew one of
    // them would classify a whole capture as `unparsed` and report it as a blind spot rather than a
    // population - which is how a measurement gets made against nothing.
    // THE TAG ENDS AT THE FIRST COLON-SPACE, NOT THE FIRST COLON - and getting that wrong silenced
    // the Rust half a second time, in this parser, one layer below the adb whitelist that had just
    // been removed for the same reason. `([^\s:]+)` reads `mls_core::state` as the tag `mls_core`,
    // which carries no `::` and is therefore filed as somebody else's line. The stored captures did
    // not catch it because they are in adb's `brief` format, where `(pid)` delimits the tag; the
    // threadtime branch is the one `logcatSince` actually produces, so the fix would have been inert
    // in the field and green on the bench. `logcatclassify-selftest.mjs` is what found it.
    const tt = /^(\d{2}-\d{2} [\d:.]+)\s+(\d+)\s+\d+\s+([VDIWEF])\s+(\S+?):\s(.*)$/.exec(raw);
    const br = tt
      ? null
      : /^(\d{2}-\d{2} [\d:.]+)\s+([VDIWEF])\/(.+?)\(\s*(\d+)\):\s?(.*)$/.exec(raw);
    if (!tt && !br) {
      // `LOGCAT UNAVAILABLE: ...` is `logcatSince` reporting it could not read the device at all,
      // and an unreadable surface is NOT a clean one - it goes straight to `errors`.
      if (raw.startsWith('LOGCAT UNAVAILABLE'))
        parsed.push({ at: null, pid: null, sev: 'E', tag: 'adb', msg: raw, ours: true });
      else skipped.unparsed++;
      continue;
    }
    const [at, pid, sev, tag, msg] = tt
      ? [tt[1], tt[2], tt[3], tt[4], tt[5]]
      : [br[1], br[4], br[2], br[3], br[5]];
    parsed.push({ at, pid, sev, tag: tag.trim(), msg, ours: isOurs(tag.trim()) });
  }

  const errors = [];
  const severe = [];
  const notable = [];
  const unexplained = [];
  const explainedBy = {};
  const pids = new Set();

  for (const l of parsed) {
    if (l.tag === 'Tauri/Console') {
      skipped.tauriConsole++;
      continue;
    }
    // WorkManager and the crash handler carry BOTH owners' lines on one tag, so ownership is read
    // from the payload rather than the tag. `com.linkedin.android...` on `WM-WorkerWrapper` is the
    // measured case: judging it by tag alone put another app's failure in this app's record.
    const ours =
      l.ours ||
      ((l.tag === 'WM-WorkerWrapper' || l.tag === 'AndroidRuntime' || l.tag === 'System.err') &&
        /fr\.emse\.canari|CanariRust|mines_app_lib/.test(l.msg));
    if (!ours) {
      foreign[`${l.sev}/${l.tag}`] = (foreign[`${l.sev}/${l.tag}`] || 0) + 1;
      continue;
    }
    // THE PIDS OUR LINES CAME FROM, so the ownership rule above can be REFUTED rather than trusted.
    // `::` is a shape argument, and a shape argument holds until some other Rust binary on the device
    // writes one; a tag attributed to this app from a pid the app never had is that refutation, and
    // without this the claim would be unfalsifiable. It also dates the restarts a check performed:
    // `am kill` gives the next launch a new pid, so a NOTIF or LIFE window legitimately holds two.
    if (l.pid) pids.add(l.pid);

    const text = `${l.at ?? ''} ${l.sev}/${l.tag}: ${l.msg}`.trim();
    const MARKERS = /FATAL EXCEPTION|AndroidRuntime|panic|SecretReuse|LOST frame|out of bounds/i;

    // SEVERITY IS READ FROM THE LEVEL FIRST, AND A RULE MAY NEVER EXPLAIN AWAY AN `E`.
    if (l.sev === 'F' || (l.sev === 'E' && MARKERS.test(l.msg))) {
      severe.push(text);
      continue;
    }
    if (l.sev === 'E') {
      errors.push(text);
      continue;
    }

    // THE APP'S OWN CLASSIFICATION OUTRANKS THE OBSERVER'S SUBSTRING, and getting this backwards was
    // measured here rather than argued: `D/mls_core::messaging  Benign same-epoch ratchet frame
    // dropped: group=... reason=SecretReuseError` is the application stating, at DEBUG, that it
    // recognised the condition and handled it - and the marker test above it read the word
    // `SecretReuseError` inside that sentence and filed the line as `severe`. Three of the nine
    // severe lines in the capture this was built against were that exact self-report.
    //
    // This is the campaign's own "classify at the THROW, never on an error MESSAGE" rule seen from
    // the observing end: where the code has already decided, the observer's job is to honour the
    // decision, not to re-derive it from prose. Restricted to D/I/W/V precisely so it cannot become
    // a way to silence a real failure - an `E` never reaches this point.
    const hit = EXPLAINED.find(([, re]) => re.test(l.msg));
    if (hit) {
      explainedBy[hit[0]] = (explainedBy[hit[0]] || 0) + 1;
      // Explained AND worth seeing: an epoch gap or a re-enrolment is normal traffic and still the
      // first thing a reader wants beside a delivery verdict.
      // `refused` and `fallback` join the list for the ladder above: a background decrypt that was
      // refused, and a catch-up that found nothing and handed the work to the worker, are both
      // ordinary AND the first thing a reader wants beside a phone verdict. Explained, reported,
      // and not gating - which is the only honest place for a line that is normal but load-bearing.
      //
      // `generic notification` and `redrawing` JOIN THE LIST AS A PAIR, and naming them benign was
      // the tempting mistake. A generic banner IS the undecrypted state - the same state the
      // `Fallback notification:` rule below treats as an error - and it is legitimate here only
      // because the seed rides a SECOND push and the banner is redrawn when it lands. So the two
      // halves are surfaced together: a run where the first appears without the second has a
      // permanently generic banner, and that must not be silent in a row which, unlike NOTIF-18,
      // does not assert the redraw itself. Explained, reported, and not gating.
      if (
        /epoch|GAP|welcome|revoke|forget|out-of-sync|refused|fallback|generic notification|redrawing/i.test(
          l.msg
        )
      )
        notable.push(text);
      continue;
    }
    // An UNCLASSIFIED line carrying a marker still escalates: the rules above are what is known to be
    // benign, and a line nobody has named is not covered by any of them.
    if (MARKERS.test(l.msg)) {
      severe.push(text);
      continue;
    }
    // A FALLBACK IS A SIGNAL, NEVER A PATH - so it breaks `clean` from whatever level it was logged
    // at. `CanariFirebaseMessagingService` renders "Nouveau message de X" when background MLS
    // decryption failed, and says so: `Log.w(TAG, "Fallback notification: $it")`. At `W` it would
    // have landed in `notable`, which does not gate, and the phone would keep reporting PASS while
    // every notification it raised was undecrypted - which is exactly what was asked about NOTIF-10
    // on 2026-08-16 and exactly what no check could answer.
    //
    // The ONE case where this is the correct behaviour is a notification for a message in an epoch
    // the background context cannot reach (NOTIF-2). That check must forgive this line EXPLICITLY,
    // the way `ignoringOfflineCut` forgives a cut it performed - never by lowering the bar here.
    if (/Fallback notification:|generic fallback/i.test(l.msg)) {
      errors.push(text);
      continue;
    }
    if (l.sev === 'W') {
      // A WARNING THIS APP EMITTED IS NOT AUTOMATICALLY BENIGN, but it does not break `clean` on its
      // own - same rule the web report applies - so it is surfaced rather than judged.
      notable.push(text);
      continue;
    }
    unexplained.push(text);
  }

  return {
    label,
    // The same six buckets `dirtOf` reads, so a phone report drops into `gate()` unchanged. The two
    // that cannot exist here are present and empty on purpose: an absent key would read as "this
    // instrument does not check that", which is a different claim from "it found none".
    //
    // `warnings` JOINED THEM ON 2026-09-07, AND ITS ABSENCE WAS NOT COSMETIC. This report already
    // claimed empty-but-present as its rule and then omitted the one bucket `ignoringExpectedLog`
    // reads unconditionally (`rep.warnings.filter`), so passing a phone report to it threw
    // `Cannot read properties of undefined` - which means NO ROW HAS EVER BEEN ABLE TO FORGIVE AN
    // EXPECTED NATIVE LINE. A row whose premise is a cold boot could only stay dirty. Nothing else
    // reads it here (logcat has no warn level of its own that survives classification), so it is
    // empty for the same reason the two above are.
    warnings: [],
    errors,
    severe,
    exceptions: [],
    badHttp: [],
    wsEvents: [],
    unexplained,
    notable,
    clean: errors.length === 0 && severe.length === 0 && unexplained.length === 0,
    /**
     * Counted, never judged: the WebView engine, the ART runtime, and every other app on the device.
     *
     * SUMMARISED, because the window is now unfiltered and a whole-device capture carries several
     * HUNDRED distinct foreign tags - a record that inlined them all would be unreadable and would
     * bury the six buckets above it. The total is what says "this window was wide"; the busiest few
     * are what a reader needs if a foreign subsystem ever turns out to matter, and the full dump is
     * one re-run of `scratch/logcatpop.mjs` away.
     */
    foreign: {
      lines: Object.values(foreign).reduce((a, b) => a + b, 0),
      tags: Object.keys(foreign).length,
      busiest: Object.fromEntries(
        Object.entries(foreign)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 10)
      ),
    },
    /** `Tauri/Console` belongs to the CDP watcher; `unparsed` is this parser's own blind spot. */
    skipped,
    explainedBy,
    /**
     * Every rule this classifier declares, matched or not - so `logcatclassify-selftest.mjs` can
     * assert that each one is exercised by a fixture. `explainedBy` only ever names the rules that
     * FIRED, which cannot distinguish "no such line in this window" from "this rule stopped
     * matching when the message was reworded".
     */
    ruleNames: EXPLAINED.map(([n]) => n),
    /** Distinct pids our own lines came from - see the note where they are collected. */
    pids: [...pids],
    linesSeen: parsed.length,
  };
}

/**
 * WHY a report is not clean, as one object - and `{}` when it is clean.
 *
 * A RECORD SAYING `clean: false` AND NOTHING ELSE IS THE INSTRUMENT REFUSING TO ANSWER. MSG-10
 * reported a dirty sender on 2026-08-14 with `senderSevere: []` and `senderErrors: []` beside it,
 * because the two buckets it happened to keep were not the two that had broken the verdict - so the
 * only way to learn what it saw was to re-run it, which is the definition of a result that cannot be
 * believed. Every bucket that can break `clean` belongs in the record, and each check listing them by
 * hand is how they drift apart, so they are listed HERE, once, next to the definition of `clean`.
 *
 * Only the non-empty ones: a clean run records `{}` rather than five empty arrays nobody reads.
 */
export function dirtOf(rep) {
  const out = {};
  // `outOfRow` is the server's alone (`srvlog.mjs` `ROW_RULES`): a 1.4.1 line another row expects.
  for (const bucket of [
    'severe',
    'errors',
    'exceptions',
    'badHttp',
    'wsEvents',
    'unexplained',
    'outOfRow',
  ])
    if (rep?.[bucket]?.length) out[bucket] = rep[bucket];
  // THE EXPLANATION TRAVELS WITH THE FINDING, and only when there IS one.
  //
  // `notable` never breaks `clean`, so it used to be dropped from every recorded row - and the lines
  // that say WHY a severe line happened are almost all in it. GRP-8 on 2026-08-26 is the case: it
  // recorded one severe `[History] ... past-epoch-application ... will reconcile` and nothing else,
  // and whether that frame was a real loss or the honest consequence of a re-admission this check
  // deliberately performs is decided by a `notable` line seconds earlier. The row could not answer
  // it, so the attribution cost a re-run - the exact "found by hand, a day late" this rig exists to
  // prevent.
  //
  // Gated on the client already being dirty (`dirtOf` is only called for those), so a clean run adds
  // nothing. Truncated because a long window's `notable` is unbounded and the ledger is read line by
  // line: the count says whether anything was cut.
  if (rep?.notable?.length) {
    out.notableCount = rep.notable.length;
    out.notable = rep.notable.slice(0, 40);
  }
  return out;
}

/**
 * THE VERDICT, GATED ON CLEANLINESS - one definition, for every check.
 *
 * The campaign's rule is that a verdict is PASS only if the assertions hold AND the run is clean, and
 * every script was applying it by hand or not at all. Both halves of that cost something measurable:
 *
 *   - MSG-2 and FWD-3/4/5 attached watchers, printed their lines, and formed the verdict without
 *     ever consulting them. The observation ran and decided nothing, which is the same as not
 *     observing while looking like the opposite;
 *   - the ones that DID gate spelt the outcome differently - `PASS-WITH-NOISE` in MSG-5,
 *     `PASS-DIRTY` in MSG-10 - so the dashboard could not count "how many runs were dirty" without
 *     knowing which script wrote the row. Two names for one state is one name too many.
 *
 * A FAILING ASSERTION IS NEVER DEMOTED TO DIRT. Dirt only ever turns a PASS into `PASS-DIRTY`; a
 * FAIL, a SLOW or an INVALID stands as it is, and carries its dirt in the record either way, because
 * the noise beside a failure is usually what explains it.
 *
 * THE LINES, NOT A BOOLEAN. `senderClean: false` sends its reader back to a stdout dump that a
 * twelve-script run has long scrolled past; the campaign's rule is that a check which is not a clean
 * PASS earns a Work Package WITH ITS CAPTURED LOG, and the record is the only thing that survives
 * the session. So the dirt goes in as `dirtOf`, per client, named.
 *
 * A CLIENT RUNNING A BUNDLE THE ESTATE NO LONGER SERVES DOES NOT MAKE A ROW FAIL - IT MAKES IT
 * ABSENT, exactly as a mid-run redeploy does, and for the same reason: the ledger stamps `build`
 * from the REPOSITORY, so such a row names a commit whose code the tab never loaded. Measured
 * 2026-09-05: TAB-1 was re-run three times against a fixed application and recorded `FAIL` each
 * time, on a build whose fix its tab had never executed - three probes spent before the stale tab
 * was the answer, and three rows in the ledger accusing the product of the rig's own state.
 *
 * `bundle.mjs` has been able to tell a stale client from a current one since 2026-08-24; what was
 * missing is that ONLY A RUNNER ASKED IT, one file at a time. `tab1.mjs` learned to reload after
 * costing those three rows, and `tab3b.mjs`, `tab7.mjs`, `notif.mjs`, `del1.mjs`, `msg4.mjs` and
 * `mut.mjs` still had not - which is a rule living in six memories rather than in one place.
 *
 * IT REFUSES, IT NEVER REPAIRS, and that is not timidity. TAB-7 asserts `neverReloaded`: a recorder
 * that quietly reloaded a stale client would destroy the very observable some checks exist to
 * measure, and turn a refusal that can be read into a measurement that cannot be trusted. The
 * repair is `bundle.mjs --repair`, run deliberately, by a preflight or a person.
 *
 * AND A BUNDLE THAT COULD NOT BE READ IS A BLIND SPOT, NEVER A DEMOTION - the same shape as
 * `deployWindow` below. A demotion on an unreadable id would void every row the moment a `fetch`
 * to the origin failed, which is precisely when the rig is already having a bad time.
 *
 * @param {string} verdict the assertion outcome, as the check computed it
 * @param {Record<string, object>} reports label -> the `report()` of that client
 * @param {{bundles?: {stale?: Record<string, object>, blind?: Record<string, string>}}} [observations]
 *   what was learnt about the clients themselves, as opposed to what they printed - see
 *   `observedBundles` in `bundle.mjs`, the only producer. `estateIo` replaces the estate window's
 *   readers (`estateWindow` in `deploy.mjs`) and exists for the self-test alone.
 * @returns {{verdict: string, detail: object}} the gated verdict, and the per-client dirt to record
 */
export function gate(verdict, reports, observations = {}) {
  // A ROUTE'S FIRST PRELOAD is forgiven HERE, once, for every row and every seat - not per runner:
  // COMM's runners call `gate` directly and carried it as dirt while the MLS rows did not.
  const entries = Object.entries(reports)
    .filter(([, r]) => r)
    .map(([label, r]) => [label, forgivingFirstRoutePreloads(r)]);
  const dirty = entries.filter(([, r]) => !r.clean);
  const detail = { clean: dirty.length === 0 };
  // `{}` for a clean client, so the record shows WHO was dirty without five empty objects around it.
  for (const [label, r] of dirty) detail[`dirt_${label}`] = dirtOf(r);
  // THE NAMED ENVIRONMENT EXCEPTION IS LISTED WHEREVER IT WAS USED, clean or not - a PASS taken
  // with it must say so in its own record (`DEV_EDGE_CSP_EXCEPTION`).
  const excepted = entries.filter(([, r]) => r.environmentException);
  if (excepted.length)
    detail.environmentException = Object.fromEntries(
      excepted.map(([label, r]) => [label, r.environmentException])
    );

  // A RUN THE SERVER RESTARTED UNDER IS NOT A FAILING RUN, IT IS AN ABSENT ONE - see `deploy.mjs`
  // for the measurement that put this here. It was written when a push to `main` redeployed the
  // server the whole rig pointed at; since 2026-09-03 the rig is LOCAL and no deploy reaches it,
  // but a `make run-services` or a container restart does the same thing and needs no pipeline at
  // all. Either way nginx drops what is in flight and the clients report `ERR_CONNECTION_CLOSED`
  // on whatever they were doing. That is a transport failure, and the campaign's first rule is that
  // a transport failure is not an answer: the gestures after it are asking a server that is not
  // there, and their failures are sentences about the product that the product did not say.
  //
  // IT OUTRANKS EVERY OTHER OUTCOME, including FAIL - a FAIL earns a Work Package, and a Work
  // Package written from a run whose server went away is a bug report about us.
  const since = Math.min(...entries.map(([, r]) => r.since ?? Number.POSITIVE_INFINITY));
  let out = verdict === 'PASS' && dirty.length ? 'PASS-DIRTY' : verdict;
  if (Number.isFinite(since)) {
    // ON DEV THE QUESTION IS DEV'S OWN BUILD, start against end, and the pre-release runs - a
    // `gh release create *-alpha.*` redeploys it under the row (R4). Locally it is the restarts.
    const window = estateWindow(
      entries.map(([, r]) => r),
      since,
      observations.estateIo
    );
    if (window.asked && window.builds) detail.estateBuild = window.builds;
    if (window.asked === false) {
      // A BLIND SPOT IS RECORDED, NEVER GUESSED AWAY. `gh` can be absent, logged out or rate-limited,
      // and a gate that read that as "no deploy" would be silently weaker exactly when the network is
      // already misbehaving. Locally the verdict stands and the reader is told what could not be
      // asked. ON DEV (or with no estate known) IT IS VACUOUS (R4 review): dev is redeployed and
      // reset by gestures nobody at this machine makes, so a window nobody could read is not a
      // window anybody may vouch for.
      detail.deployWindow = `unknown - ${window.why}`;
      if (window.estate !== 'local') out = 'VACUOUS';
    } else if (window.overlapped.length) {
      detail.redeployedMidRun = window.overlapped.map(describeDeploy);
      out = 'VACUOUS';
    }
  }

  // THE CLIENT'S OWN BUILD, beside the server's - see the two paragraphs in this function's doc.
  const blind = observations.bundles?.blind ?? {};
  if (Object.keys(blind).length) detail.bundleCheck = blind;
  const stale = observations.bundles?.stale ?? {};
  if (Object.keys(stale).length) {
    detail.staleClients = stale;
    out = 'VACUOUS';
  }

  return { verdict: out, detail };
}

/**
 * The same report with a refusal the check DELIBERATELY PROVOKED removed, and `clean` recomputed.
 *
 * THE SIBLING OF {@link ignoringOfflineCut}, and forgiven for the same reason: `report` sees a 403
 * and cannot tell a rule refusing a real reader from an endpoint that is broken, so it must be told.
 * A check that asks "does this refuse me?" MUST make a request that is refused - COMM-3 on a dead
 * invite link, COMM-7 on a salon it may not write to, COMM-8 on a private salon it is not in - and
 * the refusal is the measurement, not noise. Left in, every such check is permanently dirty, and
 * dirt that is always there is dirt nobody reads.
 *
 * NARROW ON PURPOSE: a pair, not a path and not a status. Forgiving the path alone would swallow a
 * 500 from the endpoint under test, and forgiving the status alone would swallow a 403 from anywhere
 * else on the page - both of which are exactly what this check would otherwise be the one to catch.
 *
 * `unexplained`, `severe`, `exceptions` and `notable` are NOT touched. A provoked refusal explains
 * one status on one path and nothing else; a line nobody classified is no more explained beside it.
 *
 * @param rep the `report()` of the client that made the request
 * @param expected `[{ path: RegExp, status: number[] }]` - what this check went and asked for
 */
/**
 * The PATH a rendered bucket line is about, whatever spelling the line carries.
 *
 * **EVERY PATH-ANCHORED FORGIVENESS IN THIS RIG WENT INERT ON 2026-09-03 AND NOTHING SAID SO.** The
 * renderer used to strip a hardcoded `https://canari-emse.fr` before printing a request, so a rule
 * written as `/^\/api\/users\/[0-9a-f]{64}$/` matched. The campaign moved to the LOCAL estate that
 * day, the literal stopped matching anything, and the lines became absolute urls against
 * `http://localhost:8081` - so MENTION-5 forgave a 404 it goes and causes and was `PASS-DIRTY` on it
 * anyway, `MINT_REFUSALS` stopped forgiving the refresh 401 every device mint produces, and COMM's
 * provoked 403s stopped being forgiven too. A rule that CANNOT MATCH fails silently: the reader just
 * sees a bigger pile, which is the same failure `srvclassify-selftest.mjs` exists for.
 *
 * The literal is gone - a rendered line now carries the whole url, which is strictly more evidence -
 * and the PATH is derived here instead, so a rule keeps working against either spelling and against
 * whatever estate the rig is pointed at next. `pathname + search`, because the rules that carry a
 * `(\?|$)` were written against a form that included the query.
 */
const pathOfLine = (s) => {
  try {
    const u = new URL(s);
    return u.pathname + u.search;
  } catch {
    return s; // already a path, or something that was never a url
  }
};

export function ignoringExpectedRefusal(rep, expected) {
  // Matched against the RENDERED bucket line, which is `METHOD <url or path> -> status`.
  const forgiven = (line) =>
    expected.some(({ path, status }) => {
      const m = /^(\S+)\s+(\S+)\s+->\s+(\S+)$/.exec(line);
      return !!m && path.test(pathOfLine(m[2])) && status.includes(Number(m[3]));
    });
  // The console line Chrome writes ALONGSIDE the failed request - "Failed to load resource: the
  // server responded with a status of 403" - carries no url of its own in the text, so it is
  // matched on the status only, and only for statuses this check actually expected. Without it the
  // request is forgiven and its echo is not, which forgives nothing at all.
  const statuses = new Set(expected.flatMap((e) => e.status));
  const echo = (line) =>
    statuses.size > 0 &&
    /Failed to load resource: the server responded with a status of (\d+)/.test(line) &&
    statuses.has(Number(/status of (\d+)/.exec(line)[1]));

  const badHttp = rep.badHttp.filter((l) => !forgiven(l));
  const errors = rep.errors.filter((l) => !echo(l));
  return {
    ...rep,
    badHttp,
    errors,
    clean:
      errors.length === 0 &&
      badHttp.length === 0 &&
      rep.exceptions.length === 0 &&
      rep.severe.length === 0 &&
      rep.unexplained.length === 0,
    ignoredAsExpectedRefusal: {
      badHttp: rep.badHttp.length - badHttp.length,
      errors: rep.errors.length - errors.length,
    },
  };
}

/**
 * The same report with LOG LINES THIS CHECK WENT AND PROVOKED removed, and `clean` recomputed.
 *
 * THE THIRD FORGIVENESS, AND THE ONE THE CLASSIFIER DELIBERATELY REFUSES TO GRANT ITSELF.
 * {@link ignoringExpectedRefusal} forgives a request and {@link ignoringOfflineCut} forgives an
 * outage; neither can forgive a SENTENCE. And one sentence in this app is unclassifiable on purpose:
 * `[OUTBOX] <id>... text entry in <group>..., group-deleted - permanent failure` is a message the
 * user WROTE and will never see sent, and the comment beside its deliberately missing rule says so -
 * "if a check produces one it owes an explanation, not a rule". DEL-2 is the check that produces
 * one, by design, as its entire subject. So the explanation is owed HERE, at the call site that
 * caused it, and never by widening `BENIGN` - which would silence the line for every other check in
 * the campaign, including the ones where it would be the finding.
 *
 * NARROW BY CONSTRUCTION: `severe`, `exceptions`, `badHttp`, `notable` and `wsEvents` are untouched
 * and every one of them still breaks `clean`. A provoked log line explains a log line. A lost frame,
 * an unhandled rejection, a 500 or a socket dying beside it is no more expected for having been
 * mentioned - and `severe` is where a decrypt failure nobody classified lands, which is the one
 * thing this gate exists to catch.
 *
 * IT REPORTS WHAT IT DID NOT FIND, AND THE CALLER DECIDES WHAT THAT MEANS. A needle matching nothing
 * has two opposite readings: DEL-3 races two clients to delete the same group and only the loser can
 * emit `[DELETE] Group ... not found on server`, so a dry needle there is a legitimate outcome; a dry
 * needle for a line the check's own premise requires is a check measuring nothing at all. This cannot
 * tell the two apart, so it names the dry needles and refuses to guess - `unmatched` is that
 * statement, and a check whose premise depends on a line must assert on that line itself.
 *
 * @param rep the `report()` of the client whose console is being forgiven
 * @param needles RegExp or string, matched against the SENTENCE - the level prefix `unexplained`
 *   renders and BOTH timestamp stamps the app writes are stripped first, so `^` anchors work here
 *   exactly as they do in the classifier's own lists
 */
/**
 * What a phone says when it comes back from the dead - NOT a classifier rule, and that is the point.
 *
 * Every one of these lines must keep breaking `clean` for a row that did not ask for a cold boot: a
 * `Initialising MLS...` in the middle of a steady run is a client that restarted when nothing told
 * it to, and an FCM pre-injection where no push was sent is the visible end of something else. So
 * this is a CONSTANT a row passes to `ignoringExpectedLog` BY NAME, never a list the classifier
 * applies on its own - the standing rule that a disposition for expected noise is per row, and that
 * a list the runner never names is the same as no list.
 *
 * It exists because five rows (LIFE, HEAL, NOTIF, MULTI-6 and the killed half of NOTIF-7) provoke
 * exactly the same eight sentences, and five private copies of them is how one drifts and stops
 * matching without anybody noticing.
 *
 * THE FAILURE SPELLINGS ARE DELIBERATELY NOT HERE. `fcmCache.ts` writes four other lines -
 * `Cache read failed`, `Entry skipped (missing fields)`, `Injection failed id=` and the
 * `Injection done: n/m` summary - and each is a different answer from the success this forgives.
 * The per-entry needle is anchored on the whole `id= group= type=` shape for that reason.
 */
export const PHONE_COLD_BOOT = [
  'Initialising MLS...',
  '[Push] FCM token registered successfully',
  '[Push] Token and locale unchanged, skip backend registration',
  'message(s) to pre-inject from the FCM cache',
  // ALL OF THEM INJECTED, AND ONLY THAT. The backreference is the whole point: `3/3` is the summary
  // of a clean pre-injection, `2/3` is a loss wearing the same sentence, and a needle on the prose
  // alone would forgive both.
  new RegExp('Injection done: (\\d+)/\\1 message'),
  new RegExp('^\\[FCM_CACHE\\] .* id=[0-9a-f]+ group=[0-9a-f]+ type='),
  // The native half - the push handing its frame to a foreground that has taken the MLS state. It
  // says "no fallback, no worker" in as many words, so it is a HANDOFF and not a repair.
  // THE ELECTION A COLD BOOT HAS TO HOLD, and the pair is the fix for the boot gap the classifier's
  // `Flush skipped - follower tab` rule documents: a flush that arrives before leadership is decided
  // now WAITS for the election instead of delegating to a leader that may not exist. Seeing both
  // lines is seeing that fix work; seeing either in a steady run would be a client that restarted.
  '[OUTBOX] Flush deferred - tab leadership undecided',
  new RegExp(
    '^' + '\\' + '[OUTBOX' + '\\' + '] Leadership decided as (leader|follower) after \\d+ ms'
  ),
  // A REPEAT THE APPLICATION ITSELF CALLS HARMLESS, in its own words. `BaseMlsService`'s
  // `REPEAT_MEANS` carries four combinations of channel and prior state, two of which set
  // `accuse: true`; this needle is the closing clause of the ONE that sets `accuse: false`, so the
  // two accusing spellings are untouched by it and a device that was away still cannot hide them.
  'the ordinary crossing, and nothing is wrong',
  'tryDecrypt: foreground took over while this push waited',
  'push yielded to the foreground, which holds this frame',
];

/**
 * A NEEDLE THAT FORGIVES ONE SENTENCE AT THE LEVELS IT IS WRITTEN AT, AND NEVER ITS LOOK-ALIKE.
 *
 * A bare needle compares the sentence with its level stripped, so it forgives the same words logged
 * as `console.error` or `console.warn` - the spelling a product uses when the same step FAILED or ran
 * late. A narration list written on 2026-10-25 for the DEV rows' bootstrap and device notices is made
 * of these instead: it claims only an `unexplained` line whose level is one of `levels`, never an
 * entry of `errors` or `warnings`, so a look-alike that accuses still breaks `clean`.
 *
 * A BUDGET, when given, bounds how many lines the needle forgives in one `ignoringExpectedLog` call:
 * the number of decisions the row makes that say the sentence. The line past it stays dirt, so a
 * forgiven sentence said in a loop is still a finding (removal rows, review of 2026-10-29).
 *
 * @param {string[]} levels the console levels the product writes the sentence at (`log`, `debug`, `info`)
 * @param {RegExp} re the sentence, stamp and level stripped
 * @param {number} [max] at most this many lines forgiven; unbounded when omitted
 */
export function atLevels(levels, re, max = Infinity) {
  return {
    levels,
    re,
    max,
    toString: () => `${levels.join('|')}${max === Infinity ? '' : ` x${max}`}: ${re}`,
  };
}

/** The console level an `unexplained` entry was rendered with (`level: text`), or null. */
const levelOfEntry = (line) =>
  /^(log|info|debug|verbose|warning|warn|error|assert):/.exec(line)?.[1] ?? null;

/** A route's first preload in a document: `pathname` is the route preloaded. */
const FIRST_ROUTE_PRELOAD = /\[RoutePreload\] \{"pathname":"(\/[a-z]*)","first":true\}$/;

/**
 * A ROUTE IS PRELOADED ONCE PER DOCUMENT, on the first in-app navigation that reaches it, and says so
 * at debug (`[RoutePreload] {"pathname":"/chat","first":true}`). `PAGE_BOOT_NARRATION` forgives it
 * only in a window whose document was replaced. A seat the preflight reloaded JUST BEFORE the row
 * makes its first navigations inside the row's window instead: read on LIST-RACE-1 on
 * `1.5.0-alpha.1` (2026-10-27), on W1, W8 and A1.
 *
 * So each pathname is forgiven when it appears EXACTLY ONCE in the seat's window, at debug - applied
 * by `gate` to every seat of every row, the one place every runner passes through. A
 * pathname preloaded twice in one window is a document that booted twice, or a preload that is not
 * the first, and both copies stay dirt. So does `"first":false`, or the line at another level.
 */
export function forgivingFirstRoutePreloads(rep) {
  if (!Array.isArray(rep?.unexplained)) return rep;
  const seen = new Map();
  for (const line of rep.unexplained) {
    const m = FIRST_ROUTE_PRELOAD.exec(line);
    if (m && levelOfEntry(line) === 'debug') seen.set(m[1], (seen.get(m[1]) ?? 0) + 1);
  }
  const once = [...seen].filter(([, n]) => n === 1).map(([p]) => p);
  if (!once.length) return rep;
  const esc = (s) => s.replace(/[/]/g, '\\/');
  return ignoringExpectedLog(
    rep,
    once.map((p) =>
      atLevels(
        ['debug'],
        new RegExp(`^\\[RoutePreload\\] \\{"pathname":"${esc(p)}","first":true\\}$`)
      )
    )
  );
}

/** A console level as `atLevels` names it: CDP's `verbose` is a `console.debug`, `warning` a `warn`. */
const levelName = (level) => ({ verbose: 'debug', warning: 'warn' })[level] ?? level;

/**
 * THE BUDGET OF EVERY BOUNDED `atLevels` NEEDLE, COUNTED WHERE A REPEAT IS STILL VISIBLE: the
 * timeline. `unexplained` cannot count - `report` de-duplicates it on the text with the clock
 * stripped, so a sentence said in a loop is ONE line there. The timeline keeps a repeat and collapses
 * only the double surfacing of one call (within `SAME_EVENT_MS`, compared here on the sentence alone,
 * since the two copies of a `console.debug` arrive as `debug` and `verbose`).
 *
 * Each needle said more often than its `max` gives back ONE dirt line naming both counts and the
 * first copy past the budget - so `clean` breaks and the reader sees which sentence looped. A report
 * with no timeline (a hand-built one) is counted on `unexplained`.
 *
 * @returns {string[]} lines for the `unexplained` bucket, `level: [said N times, budget M] sentence`
 */
function overBudget(rep, needles) {
  const bounded = needles.filter(
    (n) => n && typeof n === 'object' && !(n instanceof RegExp) && Number.isFinite(n.max)
  );
  if (!bounded.length) return [];
  const said = Array.isArray(rep.timeline)
    ? (() => {
        const last = new Map();
        const out = [];
        for (const t of rep.timeline) {
          const m = /^(\d\d:\d\d:\d\d\.\d+|\?+|\S+) \[([a-z]+)\] ([\s\S]*)$/.exec(t);
          if (!m || m[2] === 'ws') continue;
          const s = stripStamp(m[3]);
          const at = Date.parse(`1970-01-01T${m[1]}Z`);
          const prev = last.get(s);
          if (Number.isFinite(at)) last.set(s, at);
          if (prev !== undefined && Number.isFinite(at) && at - prev < 250) continue;
          out.push({ level: levelName(m[2]), s });
        }
        return out;
      })()
    : rep.unexplained.map((l) => ({
        level: levelName(levelOfEntry(l)),
        s: stripStamp(l.replace(/^[a-z]+:\s*/, '')),
      }));
  return bounded.flatMap((n) => {
    const copies = said.filter((x) => n.levels.includes(x.level) && n.re.test(x.s));
    return copies.length > n.max
      ? [
          `${copies[n.max].level}: [said ${copies.length} times, budget ${n.max}] ${copies[n.max].s}`,
        ]
      : [];
  });
}

export function ignoringExpectedLog(rep, needles) {
  // THE SAME TEXT EVERY LIST IS TESTED AGAINST - see the comment over `t` in `report`, written after
  // one list silently compared a different string from the others and every `^`-anchored rule in it
  // stopped firing. `unexplained` renders as `level: text`, `errors` and `warnings` render bare, and
  // the app stamps its own lines two different ways; all of it is normalised before anything is
  // compared.
  const sentence = (line) =>
    stripStamp(line.replace(/^(?:log|info|debug|verbose|warning|warn|error|assert):\s*/, ''));
  const matched = new Set();
  /** True to KEEP the line - and records, on the way past, which needles claimed it. */
  const keep = (bucket) => (line) => {
    const s = sentence(line);
    const hits = needles.filter((n) => {
      if (typeof n === 'string') return s.includes(n);
      if (n instanceof RegExp) return n.test(s);
      // `atLevels`: the unexplained bucket only, and only at the levels it names.
      return bucket === 'unexplained' && n.levels.includes(levelOfEntry(line)) && n.re.test(s);
    });
    hits.forEach((n) => matched.add(n));
    return hits.length === 0;
  };

  const errors = rep.errors.filter(keep('errors'));
  const warnings = rep.warnings.filter(keep('warnings'));
  const unexplained = [...rep.unexplained.filter(keep('unexplained')), ...overBudget(rep, needles)];
  return {
    ...rep,
    errors,
    warnings,
    unexplained,
    // `wsEvents` IS IN THIS GATE, unlike the one in `ignoringExpectedRefusal`. `report` counts a
    // socket close against `clean`, and a forgiven sentence is no reason to stop counting it: a
    // check that provoked a log line has said nothing at all about the link underneath it.
    clean:
      errors.length === 0 &&
      rep.badHttp.length === 0 &&
      rep.exceptions.length === 0 &&
      rep.severe.length === 0 &&
      rep.wsEvents.length === 0 &&
      unexplained.length === 0,
    ignoredAsExpectedLog: {
      errors: rep.errors.length - errors.length,
      warnings: rep.warnings.length - warnings.length,
      unexplained: rep.unexplained.length - unexplained.length,
      // NAMED, not counted: the reader of a row has to see WHICH expectation went unmet without
      // going back to a stdout dump the run has long scrolled past.
      unmatched: needles.filter((n) => !matched.has(n)).map(String),
    },
  };
}

/**
 * The same report with the closes of NAMED sockets forgiven, and `clean` recomputed.
 *
 * A call's signalling socket (`/api/call`) opens with the call and closes when it ends: one close
 * per call on each seat that was in it, and the close IS the hang-up. That close is expected and
 * necessary, and nothing else's is. Matched on the socket's PATH (tagged by `report` from its
 * `webSocketCreated`), exactly - so the chat gateway dropping during a call stays a finding, and so
 * does a close whose socket the window never saw open (no `path=` at all).
 *
 * FORGIVEN, NOT DELETED: kept as `wsEventsForgiven`, out of the gate.
 *
 * @param {object} rep a `report` result
 * @param {string[]} paths socket pathnames whose closes are this row's own, e.g. `['/api/call']`
 */
export function forgivingSocketCloses(rep, paths) {
  const own = (t) => paths.some((p) => t.endsWith(` path=${p}`));
  const wsEvents = rep.wsEvents.filter((t) => !own(t));
  return {
    ...rep,
    wsEvents,
    wsEventsForgiven: rep.wsEvents.filter(own),
    clean:
      rep.errors.length === 0 &&
      rep.badHttp.length === 0 &&
      rep.exceptions.length === 0 &&
      wsEvents.length === 0 &&
      rep.severe.length === 0 &&
      rep.unexplained.length === 0,
  };
}

/**
 * The same report with the CUT's own consequences removed, and `clean` recomputed over the rest.
 *
 * ONLY for a client this check deliberately took offline, and only over the window in which it was.
 * MSG-9 and MSG-10 cut a client on purpose; the disconnected fetches, the closed socket and the
 * app's own "server unreachable" line that follow are the cut working, not the app failing. Left in,
 * they made those two checks permanently dirty - and dirt that is always there is dirt nobody reads,
 * which is how the observation half of the campaign's rule stops discriminating.
 *
 * `exceptions` are NOT forgiven: a network cut is a condition the app is required to handle, and an
 * unhandled rejection during one is a real defect. Nor is anything in `notable`.
 *
 * `unexplained` IS narrowed by the cut - and only by it. The lines removed are the ones this check
 * itself caused; whatever remains still breaks `clean`, because a line nobody classified is no more
 * explained during an outage than outside one.
 */
export function ignoringOfflineCut(rep) {
  const expected = (t) => OFFLINE_NOISE.test(t) || CUT_REACTION.test(t);
  const errors = rep.errors.filter((t) => !expected(t));
  const badHttp = rep.badHttp.filter((t) => !expected(t));
  // `warnings` never broke `clean` and still does not; `unexplained` now does, so this filter is the
  // difference between a check that cuts the link on purpose and one that cannot pass at all. A
  // reader is supposed to be able to say what every line is BEFORE seeing it, and thirty lines of
  // "Failed to fetch" from a cut this check performed is the fastest way to make that impossible.
  const warnings = rep.warnings.filter((t) => !expected(t));
  const unexplained = rep.unexplained.filter((t) => !expected(t));
  return {
    ...rep,
    errors,
    badHttp,
    warnings,
    unexplained,
    wsEvents: [],
    // FORGIVEN, NOT DELETED. A cut closes a socket, so `wsEvents` may not break `clean` here - but
    // the close is also the only DATED record of the instant the link actually died, and wiping the
    // bucket is what left WP-RECONNECT-2 unreadable. Kept under its own name, out of the gate.
    wsEventsDuringCut: rep.wsEvents,
    // `severe` is NOT forgiven by a cut either: a lost frame is a lost frame whatever the link did.
    clean:
      errors.length === 0 &&
      badHttp.length === 0 &&
      rep.exceptions.length === 0 &&
      rep.severe.length === 0 &&
      unexplained.length === 0,
    ignoredAsTheCut: {
      errors: rep.errors.length - errors.length,
      badHttp: rep.badHttp.length - badHttp.length,
      warnings: rep.warnings.length - warnings.length,
      unexplained: rep.unexplained.length - unexplained.length,
      wsEvents: rep.wsEvents.length,
    },
  };
}

/**
 * The same report with the NAVIGATION's own socket teardown removed, and `clean` recomputed.
 *
 * A NAVIGATION IS A DISCONNECTION. `Page.navigate` destroys the top-level document, and a socket
 * cannot outlive the document that opened it - so every `goto`, and therefore every `openDM` and
 * `openChannel`, closes the gateway socket and opens a new one. From inside the tab that looks like
 * `[WS] Disconnected. Code: 1006, Reason: no reason`: nobody sent a close frame, because a page
 * being torn down cannot.
 *
 * THIS COST THREE RUNS. READ-1, READ-2 and READ-4 opened their window and then called `openDM` on
 * the observed client, so each collected exactly one `Network.webSocketClosed` and read `PASS-DIRTY`
 * for doing what the check told it to do. The first attempt at a fix - `gotoWatched`, which delayed
 * the window until the new page's handshake - was aimed at the wrong navigation and changed nothing;
 * it is deleted in favour of this, because a window that OPENS LATE is a window that cannot see the
 * boot it skipped.
 *
 * WHY THE COUNT IS A PROOF AND NOT A GUESS. Measured on 2026-08-15 (`navclose.mjs`, W1): three
 * navigations produced three main-frame `Page.frameNavigated`, three `webSocketCreated`, three
 * `webSocketClosed` and three 1006 lines. One document replacement, one close. So closes UP TO
 * `documentsReplaced` are accounted for, and the (N+1)th is not - it is a live socket dying, which
 * is exactly WP-RECONNECT-2's shape and stays dirt. The alternative rule, "forgive a close whose
 * open I never saw", would have silenced that class outright.
 *
 * `webSocketFrameError` is NEVER forgiven: a protocol error on a frame is not a teardown, and a page
 * being replaced does not produce one.
 *
 * Nothing else needs a special case - `[WS] Disconnected` is a warning and a state change (neither
 * breaks `clean`), and the new page's `[TAB] Leadership acquired` / `[WS] Opening connection` are
 * already BENIGN as the boot narrating itself.
 */
export function applyNavigationForgiveness(rep) {
  // ALREADY APPLIED - RETURN IT UNTOUCHED. This is not defensive tidiness, it is the one way this
  // can go wrong: the forgiveness is NOT idempotent. A second pass would see `documentsReplaced`
  // navigations of budget again, against a `wsEvents` the first pass had already stripped, and spend
  // that budget on the closes the first pass deliberately KEPT - the (N+1)th and beyond, which are
  // live sockets dying and the entire signal this bound exists to protect. `report` now applies it
  // once, and the call sites that still ask are answered with what they already have.
  if (rep.wsEventsAtNavigation !== undefined) return rep;

  const budget = rep.documentsReplaced ?? 0;
  const kept = [];
  const forgiven = [];
  for (const e of rep.wsEvents) {
    if (/Network\.webSocketClosed/.test(e) && forgiven.length < budget) forgiven.push(e);
    else kept.push(e);
  }
  return {
    ...rep,
    wsEvents: kept,
    // FORGIVEN, NOT DELETED - for `ignoringOfflineCut`'s reason: the close is the only DATED record
    // of when the link went, and wiping the bucket is what left WP-RECONNECT-2 unreadable.
    wsEventsAtNavigation: forgiven,
    clean:
      rep.errors.length === 0 &&
      rep.badHttp.length === 0 &&
      rep.exceptions.length === 0 &&
      rep.severe.length === 0 &&
      rep.unexplained.length === 0 &&
      kept.length === 0,
  };
}

/**
 * Kept as the name the checks already call, now that `report` applies it for them.
 *
 * It is a no-op on any report `report` produced, and it stays exported rather than being deleted
 * from the six call sites in `read.mjs`: those calls state, at the point of reading, that the check
 * KNOWS it navigates inside its window, and that is worth keeping visible even once the instrument
 * handles it. A future report built by hand still gets the correction.
 */
export function ignoringNavigation(rep) {
  return applyNavigationForgiveness(rep);
}

/** True when the page is in a state where a check's result would be meaningless. */
export async function sanity(cx) {
  return JSON.parse(
    await evaluate(
      cx,
      `JSON.stringify({
        visibility: document.visibilityState,
        online: navigator.onLine,
        locked: document.body.innerText.indexOf('PIN de chiffrement') !== -1,
        offlineRing: document.querySelector('[data-connection="offline"]') !== null,
        url: location.pathname
      })`
    )
  );
}

/**
 * A SEAT'S ORDINARY START LINES, which a row that RELOADS a seat meets on every run (KILL-3 of
 * 2026-11-17: twelve runs, every assertion held, and the row still `PASS-DIRTY` on 20 and 30
 * `unexplained` lines per window). Each is a decision the client narrates as it opens, expected AND
 * necessary, so it gets a rule naming its EXACT shape rather than its tag: a `[PENDING]`, `[REGISTER]`
 * or `[GRAINE]` line of any other wording (an error, a refusal, a line that says something is stuck)
 * is still `unexplained`. Scoped to the rows that reload a seat - never in `BENIGN`, because the same
 * line on a row that did not open the seat would have found something.
 *
 * Sources, one per rule: `repair.ts` (the history ask), `stateLedgers.ts`, `conversationNicknames`
 * (the mirror restated for the notifications), `threadAnchor.ts` (`chatViewEntryLine`), `ChatArea`
 * (the entry window), `actions.ts` (a fulfilled invitation vouched for) and `registerOwed.ts`.
 */
export const SEAT_START_NARRATION = [
  /^\[GRAINE\] the history of community [0-9a-f]{8} is already being asked - this trigger waits for that ask$/,
  /^\[GRAINE\] the history of community [0-9a-f]{8} is not asked: no other member, and none of our other devices on its key group is online to receive the request$/,
  /^\[LEDGER\] opened the ledgers the MLS state carries for [0-9a-f]{8}\.\.\. - \d+ key\(s\)$/,
  /^\[NICKNAME\] \d+ nickname\(s\) of \d+ conversation\(s\) restated for the notifications$/,
  /^\[CHAT_VIEW\] [0-9a-f]{8} entry settled: pinned=(?:true|false) isNearBottom=(?:true|false) newestVisible=(?:true|false) rows=\d+ fromBottom=\d+$/,
  /^\[chat\.entry\] widening window \d+ -> \d+ \(target \d+\)$/,
  /^\[PENDING\] \S+ already in tree for \S+ - invitation fulfilled, vouching$/,
  /^\[REGISTER\] [0-9a-f]{8}\.\.\. owes its register - the next reconciliation asks for it$/,
  /^\[REGISTER\] [0-9a-f]{8}\.\.\. register received \((?:join push|register answer)\) - no longer asked$/,
];
