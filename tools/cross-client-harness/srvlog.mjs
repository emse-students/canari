/**
 * THE THIRD OBSERVER: the estate's own server logs (local or dev), classified the way the browser's are.
 *
 *   bun srvlog.mjs --since 2026-08-14T11:00:00Z    everything since an instant
 *   bun srvlog.mjs --since 15m                     everything in the last 15 minutes
 *   bun srvlog.mjs --since 15m --raw               every line, unclassified
 *   bun srvlog.mjs --since 15m --shapes            distinct unexplained SHAPES, with counts
 *   bun srvlog.mjs --since 15m --row DUP-1         judge the 1.4.1 lines as DUP-1's window (`ROW_RULES`)
 *
 * WHY IT EXISTS. The campaign's bar is that every log line is expected - "y compris dans les logs
 * web, mobile, et serveur" - and two of those three had an instrument. `watch.mjs` classifies the
 * browser, `logcatSince` classifies the phone, and the server was read by hand, occasionally, with
 * `docker logs | tail`. A tail answers "what happened last", never "was anything in this window
 * unexpected", and the two questions have different answers on a quiet service: a single ERROR
 * eight hundred lines back is invisible to both.
 *
 * SAME SHAPE AS `report()` ON PURPOSE. Buckets, not a filter: `severe` and `errors` break `clean`,
 * `notable` is reported and does not, and anything matching nothing at all lands in `unexplained` -
 * which breaks `clean` too, because a line nobody has classified is a line whose meaning nobody
 * knows. Widening `BENIGN` after READING a line is the intended fix; never looking is not.
 *
 * It reads `docker logs`, so it sees only what the container has kept - and only containers, so
 * anything nginx terminates before the app is out of scope.
 */
import { pathToFileURL } from 'node:url';
import { COMMIT_REPORT_TAG } from './commitreport.mjs';
import { isForeign404, ownedPaths } from './ownedpaths.mjs';

/** The application containers. Infrastructure (redis, postgres, garage) is deliberately out. */
const SERVICES = [
  'chat-gateway',
  'chat-delivery-service',
  'core-service',
  'media-service',
  'social-service',
  'call-service',
  'frontend-ssr',
];

/**
 * Routine traffic. Each entry is one thing the platform does on the happy path of a delivery check,
 * and each is here because it was READ first.
 */
const BENIGN = [
  // The gateway routing one frame to one connected device - three lines per recipient per message,
  // which is most of the volume of any MSG run.
  /\[PubSub\] route kind=/,
  /Looking for connected user:/,
  /\[Gateway\] Message directly routed to/,
  // The delivery service's send and ack traces. `DONE queued=N realtime=N` is the success line.
  /\[SEND\]\[send-[0-9a-f]+\] (START|QUEUED|PUBLISHED|DONE|recipient=)/,
  /\[ACK\]\[ack-[0-9a-f]+\] (START|DONE)/,
  /\[HISTORY\]\[send-[0-9a-f]+\] XADD/,
  /\[GroupsController\] \[GET_GROUP\] .* found=true/,
  // THE LOCK LIFECYCLE, BOTH LOCKS, BOTH ENDS. `[COMMIT] START` and `ACCEPT` are already notable
  // (they move an epoch); the lock lines around them move nothing and are pure bookkeeping - yet
  // `Lock released` was the single most frequent unexplained shape of the TYPE run, a near-miss on
  // a rule that already covered the interesting half. An acquisition that FAILS is a different line
  // and is deliberately not matched here.
  /\[COMMIT\]\[commit-[0-9a-f]+\] Lock released for group=/,
  /\[(ADD_LOCK|RELEASE_LOCK)\] group=\S+ owner=\S+ (acquired|released)=true/,
  // AND THE FAILED ACQUISITION, WHICH THE RULE ABOVE DELIBERATELY LEFT OPEN. Decided here with
  // both ends read rather than by widening that pattern to `(true|false)`, because the two failures
  // are not the same event and only one of them is routine.
  //
  // `acquired=false` IS THE LOCK DOING ITS JOB. `locks.controller.ts` is a plain `SET NX EX`, and
  // its only caller is the pending-invitation sweep (`actions.ts:170`), which on a false logs
  // `lock held by another device - skip` and CONTINUES - no alternative path, no retry storm, the
  // holder completes the Add and the loser picks it up on its next sweep. Every owner runs that
  // sweep on every device it has, so an owner with three devices in one group produces two of these
  // by construction. That is mutual exclusion, not contention to investigate; GRP's window on
  // 2026-08-24 carried three, on three different groups, all from one owner's two web devices.
  //
  // WHAT WOULD BE THE REAL SIGNAL IS A RATE, NOT A LINE: the same group failing to be acquired for
  // longer than the 30 s TTL means the holder died mid-Add. No single line can say that, so nothing
  // here pretends to - it is what the queue-depth report and `[COMMIT]` in NOTABLE are for.
  //
  // TWO SHAPES (#2426): the server before the lock token wrote `ttl=30s`; with it, a refusal carries
  // the key's remaining life, `retryAfterMs=<n> via=<door>`. Both are the same routine refusal.
  /\[ADD_LOCK\] group=\S+ owner=\S+ acquired=false (ttl=\d+s|retryAfterMs=\d+)/,
  // AN OWED RELEASE (#2426): a page that died mid-Add left its acquisition marked, and its next page
  // releases it BEFORE acquiring - by which time the TTL has long expired, so `released=false` is the
  // expected answer. The client says so in the body and the server appends ` owed=true` at the END
  // of the line; the slow-Add half below stays NOTABLE. Anchored, so a malformed flag is unexplained.
  /\[RELEASE_LOCK\] group=\S+ owner=\S+ released=false by=(token|owner-legacy) via=(jwt|push) owed=true\s*$/,
  // A membership read. It answers a question; it changes nothing.
  /\[MembersController\] \[GET_USER_MEMBERS\] group=\S+ count=\d+/,
  // THE HOURLY LIVE-REPORT AGE REPORT (`live-report-age.scheduler.ts`, minute 53): its start, an empty
  // queue, and a queue still inside the working-hours commitment. A report PAST it is `error` and
  // stays a finding - so only the `inside the Nh` ending is matched, anchored (KILL-1, 2026-10-25).
  /\[LiveReportAgeScheduler\] \[LIVE_REPORT_AGE\] reading the pending live reports\s*$/,
  /\[LiveReportAgeScheduler\] \[LIVE_REPORT_AGE\] pending=0\s*$/,
  /\[LiveReportAgeScheduler\] \[LIVE_REPORT_AGE\] pending=\d+ overdue=0 oldest=[\d.]+h working \([\d.]+h wall\), inside the [\d.]+h\s*$/,
  // Presence, which every connected client refreshes continuously. CASE-INSENSITIVE because the
  // gateway writes `[presence]` and the delivery service `[Presence]`, and the capitalised pattern
  // left every one of the gateway's 55 presence lines in `unexplained` for the whole campaign.
  /\[presence\]|presence key|user:online:/i,
  // THE GATEWAY'S CONNECTION AND ROUTING TRACE - one WS frame in, one routing decision out. Between
  // them these are most of the platform's log volume, and all of it is the happy path: a socket
  // opening, a device registering, a typing or disconnect frame arriving, a frame being routed to
  // the members the gateway believes are online.
  /chat_gateway::handlers: Received WS JSON frame from /,
  /\[WS RX\] from=\S+ type=(typing|disconnect|ping|pong|read|presence)\b/,
  /\[ROUTE\] type=(typing|read|presence) group=/,
  /New WebSocket connection: User=/,
  /Registered connection key: /,
  /\[Gateway\] Channel event distributed to connected users/,
  // An ORDERLY close - the client sent a close frame and said why. This is what a disconnection is
  // supposed to look like, and it is the counterpart of the `Connection reset` error below, which
  // is the same event without the courtesy.
  // Both forms: `Some(CloseFrame { … })` when the client said why, `None` when it just went away at
  // the WebSocket layer without one. Neither is the ERROR below - that is the TCP being reset under
  // a live socket, which is a third thing again.
  /Client closed connection: (Some\(CloseFrame|None)/,
  // THE SAME EVENT WITHOUT THE COURTESY, and since 2026-09-15 it arrives here rather than at ERROR.
  // The gateway reads the tungstenite VARIANT behind axum's error instead of logging every
  // receive-loop failure at ERROR, so a client that vanished is recorded beside the client that
  // said goodbye, at the same level. A forgiveness list held the old ERROR spelling until
  // 2026-09-22; it was deleted once all three estates served the new build, so that spelling is
  // now an ERROR nothing excuses - which is the point, since only a build from before the change
  // can still emit it.
  /Client went away without a closing handshake/,
  // The membership lookup behind every route and every send. High volume by construction.
  /\[MembersController\] \[GET_MEMBERS\] group=\S+ count=\d+/,
  /\[DevicesController\] \[REGISTER_PREKEYS\] user=/,
  /\[SecurityController\] \[LINK_PREVIEW\] cache (hit|miss) /,
  // The push fan-out succeeding, and the reason a web device gets no push: it has no FCM token, by
  // construction. `failed=` is pinned to zero here so a failure cannot ride in on this pattern - the
  // non-zero form is NOTABLE below.
  //
  // `type=\S+ ` IS NOT OPTIONAL DECORATION - IT IS WHY THIS PATTERN WENT BLIND. The line is
  // `[INTERNAL_PUSH] type=${data.type ?? 'none'} user=...`, so the field is ALWAYS there, and a
  // pattern written before it went from matching every push to matching none. Found on READ's own
  // run, 2026-08-21: four `unexplained` lines on a phase that pushed exactly as it should, two of
  // them this very shape. A stale pattern does not announce itself - it reads as new noise - and the
  // NOTABLE twin below had gone blind in the same edit, which is the half that matters: a push that
  // FAILED would have been filed as unexplained instead of as the thing a reader looks for.
  /\[InternalController\] \[INTERNAL_PUSH\] type=\S+ user=\S+ sent=\d+ failed=0\b/,
  // ONE LINE PER DIRECT INVITATION, and it is the only thing that says whether the invitation could
  // carry a key at all. Social-service cannot call the user route (`HeaderAuthGuard` wants an
  // Nginx-minted HMAC no container-to-container call has), so it asks this count instead before
  // inviting - see `internal.controller.ts:171`. COMM-4 is the row that exercises that path, and on
  // 2026-08-26 this line was its single `unexplained`: expected AND necessary, missing only a rule.
  //
  // `count=[1-9]` IS THE WHOLE DISCRIMINATION. The caller only ever compares against zero, and zero
  // means the invitee has no usable MLS device inside the retention window - the invitation lands as
  // a membership whose key DM can never be delivered. That is the finding, so it is NOTABLE below
  // rather than swallowed here.
  /\[InternalController\] \[INTERNAL_MLS_DEVICES\] user=\S+ count=[1-9]\d*\b/,
  // ONE LOG SITE, SEVERAL CALLERS, AND A RULE THAT KNEW ONLY ONE OF THEM. The line is written once,
  // at `messaging.service.ts:414`, on a push path `makeTraceId` labels after whoever entered it -
  // `send`, `welcome-send`, `reactivate`. This pattern named `send-` alone, so the SAME no-token
  // decision about the SAME kind of device read as benign when a message queued it and as
  // unexplained when a Welcome did. One line of GRP's window on 2026-08-23 was exactly that, a
  // `welcome-send-`. Keyed on the site's own shape now, which is what makes it caller-proof.
  //
  // `device=(web|ios)-` STAYS PINNED, and it is the entire discrimination this rule makes. A web
  // device has no FCM token by construction and no iOS build here has registered one; an ANDROID
  // device with no push token is a phone that cannot be reached, which is the finding COMM exists to
  // make. Widening the prefix must never widen that.
  /\[PUSH_SEND\]\[[\w-]+-[0-9a-f]+\] No push token for user=\S+ device=(web|ios)-/,
  // THE PER-DEVICE HALF OF THE SAME FAN-OUT, and it is LOAD-BEARING rather than merely benign:
  // `comm14.mjs` reads these lines as its instrument - they are how a check knows a push decision
  // was taken and for whom - so they may not be quietened, only classified. One per device that
  // actually received something, and the no-token case beside it for the reason `PUSH_SEND` above
  // gives: a device that never registered a token is a fact about the device, not an event.
  //
  // `sent ` and `No token ` are PINNED, so the three failing shapes of this family cannot ride in
  // here - they are NOTABLE below.
  /\[MessagingService\] \[SOCIAL_PUSH\]\[social-push-[0-9a-f]+\] sent user=\S+ device=\S+/,
  /\[MessagingService\] \[SOCIAL_PUSH\]\[social-push-[0-9a-f]+\] No token for user=\S+/,
  // A DEVICE ROTATING ITS PUSH TOKEN, which is the step that makes it reachable at all - and the
  // only shape `push.controller.ts:376` can write, since the handler rejects a body carrying neither
  // token (`:371`) with a 400 rather than logging. So `fcm=` and `voip=` are never both `false` and
  // there is nothing here for a reader to decide: the write already happened.
  //
  // BENIGN THOUGH IT IS AN FCM FACT, unlike the `PUSH_SEND` pair above, because it says a token was
  // STORED, not that a notification was attempted - `comm14.mjs` reads the sending lines and never
  // this one. It was the fourth shape of GRP's stopped window of 2026-08-25, and the only one the
  // run itself already forgave: it belonged to a third party, so `subjects` partitioned it out and a
  // CLI call with no subjects showed it. Classified rather than left to that partition, because the
  // NEXT one will be OURS - every campaign client that boots after a token rotation writes one.
  /\[PushController\] \[PUSH_REFRESH\] user=\S+ device=\S+ fcm=(true|false) voip=(true|false)$/,
  // Housekeeping and one real user playing the anti-bot minesweeper. Neither is about this campaign.
  /\[AuthSessionsService\] Swept \d+ expired session\(s\)/,
  // A SESSION BEING OPENED, which is what a login IS. Every phase that starts, reloads or reconnects
  // a client mints one, so a campaign window without these would be the surprising result. Benign
  // here does not weaken the security signal: the line that MATTERS on this service is
  // `Refresh token replay detected`, which is in SEVERE and not adjacent to this pattern.
  /\[AuthSessionsService\] Session opened sid=\S+ user=\S+/,
  // AND THE STEP RIGHT AFTER IT: the session being stamped with the device it belongs to, once, the
  // first time that pair is seen. Every login by a client the box has not carried before writes one,
  // so W1 and W2 produce them all through a campaign - and this was the LAST unexplained line in the
  // GRP-6 window of 2026-08-24, dirtying a server verdict on its own.
  //
  // ITS SIBLING IS DELIBERATELY LEFT OUT, and it is the reason this rule is spelt to the sentence
  // rather than the tag. Seven lines above it in the same function, the same service writes
  // `Revoked N unreachable session(s) claiming device ... - kept sid=...` at WARN: a session really
  // being destroyed because two of them claimed one device. That one reaches a reader through the
  // broad `revoke` rule in NOTABLE, and a rule anchored on `AuthSessionsService` would have pulled
  // it down here into the silent bucket instead. The self-test pins the pair for that reason.
  /\[AuthSessionsService\] Session sid=\S+ bound to device \S+$/,
  /\[MinesweeperService\] minesweeper (challenge started|score ok) /,
  // THE CLIENT BOOTSTRAP, server side. Every one of these is a client coming up and asking for what
  // it needs: its groups, one page of each group's history, its pending mailbox, its key package,
  // its invitations. A check that reloads a client (MSG-10) or reconnects one (MSG-9) replays the
  // whole set, and all of them were in `unexplained` on the run of 2026-08-14.
  /\[MembersController\] \[USER_GROUPS\]/,
  /\[MessagingService\] \[HISTORY(_BATCH)?\]/,
  /\[MessagingService\] \[MSG_FETCH\]\[fetch-msg-[0-9a-f]+\] (START|DONE)/,
  /\[DevicesController\] \[REGISTER_DEVICE\]\[[^\]]+\] (START|DONE)/,
  /\[InvitationsController\] \[PENDING\]\[[^\]]+\] (START|DONE)/,
  // THE MIDDLE BRANCH OF THE SAME ENDPOINT, and the fourth near-miss on an existing rule in a row.
  // The pattern above covers `START` and `DONE`; `invitations.controller.ts:249` returns EARLY when
  // the asking device holds no ACTIVE membership in any group, and that early return logs its own
  // line and never reaches `DONE`. Read at the source rather than from its wording: it is the
  // bootstrap of a device that has enrolled but has not yet joined anything, `[]` is the correct
  // answer, and a rule anchored on the two happy-path words could never have covered it.
  /\[InvitationsController\] \[PENDING\]\[[^\]]+\] No active membership for /,
  // THE GRAINE HALF OF THE SAME BOOTSTRAP, and it is the largest single shape in `unexplained`:
  // 294 lines of it on the COMM-17 run of 2026-08-21. A client asks each scope it can see for that
  // scope's key-distribution group when it loads - one read per community and per private salon, on
  // both services, twice per load because two sweeps run. That is one line per SCOPE, by
  // construction, and the count is a statement about how many salons the test accounts are in (the
  // debris `cleanup.mjs` exists to cut), not about the product.
  //
  // `published=true` IS PINNED AND `devices=` DELIBERATELY IS NOT. A read answering
  // `published=false` on a group somebody should already have published is exactly the shape that
  // found the concurrent-join race the same morning - two callers, both reading an unpublished
  // group, both creating it - so that form stays unexplained and visible. `devices=0` is left
  // classified because it is the ORDINARY answer before a first join, and pinning it would bury
  // every legitimate join in this bucket to catch a case the CLIENT already logs and accuses.
  //
  // `base=(\d+) active=\1` IS A BACKREFERENCE AND IT IS THE POINT OF THESE TWO RULES. `published`
  // alone answered "is there a base", never "is that base USABLE" - the lie COMM-8 was, where a base
  // behind `activeEpoch` is refused by the commit gate every time - so the server now prints both
  // epochs and the classifier reads them. EQUAL is the healthy answer and is forgiven; `base <
  // active` is the stale-base condition itself and cannot match this rule, so it lands in
  // `unexplained` under its own name. A rule that stopped at `published=true` would forgive the
  // defect together with the ordinary case - and worse, it stopped matching the HEALTHY line too, so
  // between the server gaining these fields and 2026-08-26 every seed read in the estate went
  // unexplained and no `--repeat` could reach pass 2.
  /\[InternalController\] \[DISTRIBUTION_GROUP\] read scope=(?:workspace|channel):\S+ group=\S+ published=true base=(\d+) active=\1 user=\S+ devices=\d+/,
  /\[ChannelService\] \[CHANNEL_GRAINE\] served channel=\S+ user=\S+ group=\S+ published=true base=(\d+) active=\1 devices=\S+/,
  // Its `[DISTRIBUTION_GROUP] served` twin is NOT here. It lived in this block AND again further
  // down, one line and two rules, and the pair is why the staleness above was nearly half-fixed:
  // whoever repairs one has no reason to look for the other. The surviving copy carries both
  // spellings of `published=`, so it subsumes what stood here.
  // The live-session census a client asks for when it opens a community. One line per load.
  /\[GRAINE\] liveGraineSessions user=\S+ asked=\d+ live=\d+/,
  // A media upload succeeding. The blob is opaque to the server by construction (the client holds
  // the CEK), so the size is all it can report and there is nothing else to say about it.
  /\[MediaController\] Stored encrypted blob:/,
  // The channel fan-out publishing to Redis. It used to reprint the whole event - ciphertext and
  // the entire recipient list - on every publish; since 2026-08-14 it carries a byte count instead,
  // which is all the line was ever worth. Kept classified either way: it is expected traffic.
  /\[RedisService\] Published to chat:channel_events:/,
  /\[ChannelService\] \[CHANNEL_PUSH\] channel=\S+ message=\S+ recipients=\d+/,
  // NOT OURS, AND ATTRIBUTED RATHER THAN GUESSED. `[404] POST /inform` arrives on the SSR server
  // every ~18 seconds; nothing in the client bundle or the SSR output contains that path, and the
  // nginx log names the caller: `"AirControl Agent v1.0"` from a LAN address - a Ubiquiti access point
  // on the LAN looking for its UniFi controller, which answers `inform` on that path. It found this
  // host instead.
  //
  // Benign for Canari and a real waste for the operator: ~4 800 requests a day, each answered with a
  // 10 KB SvelteKit error page. The fix is on the access point, not in this repository, so it is
  // classified here rather than left to make every run dirty for ever.
  /^\[404\] POST \/inform$/,
  // A crawler guessing the WordPress/Yoast convention. VERIFIED rather than waved through: this site
  // serves `/sitemap.xml` (200) and has no `/sitemap_index.xml`, so the 404 is the correct answer to
  // a request for something that was never claimed to exist. Deliberately spelt out path by path -
  // a general `[404] GET` rule would forgive a 404 on a route the application really does own, which
  // is the one thing this bucket must never hide.
  /^\[404\] GET \/sitemap_index\.xml$/,
  // The same crawler convention, one guess further: a gzipped sitemap. `/sitemap.xml` is served and
  // no compressed variant was ever advertised, so 404 is again the correct answer to a request for
  // something this site does not claim. Spelt out as its own path for the reason above.
  /^\[404\] GET \/sitemap\.xml\.gz$/,
  // AN AD-TECH CRAWLER ASKING FOR THE IAB CONVENTION FILE. Same family as the two sitemap guesses
  // and verified the same way: `app-ads.txt` declares who may sell an app's ad inventory, Canari
  // carries no advertising at all and has never claimed the path, so 404 is the correct answer.
  // Spelt out per path for its neighbours' reason - a general `[404] GET /*.txt` would forgive
  // `/robots.txt`, which this site really does serve.
  /^\[404\] GET \/app-ads\.txt$/,
  // A VULNERABILITY SCAN PROBING FOR SYMFONY'S DEBUG PROFILER, which exposes configuration and
  // environment to anyone who can reach it. Canari is not PHP and has never routed `/_profiler`, so
  // 404 is the correct answer and there is nothing behind it to protect. Classified rather than
  // silenced: 2 hits in the 24 h to 2026-08-25, which is what an opportunistic scanner looks like
  // and what a defect does not - our own code cannot request a path it never emits.
  /^\[404\] GET \/_profiler\/phpinfo$/,
  // A MALFORMED URI FROM SOMETHING CRAWLING THE PUBLIC SITE - `about:` is a browser SCHEME, not a
  // path, and a client that turns it into one is guessing. VERIFIED before forgiving, because this
  // one is the near-miss the bucket must never hide: `frontend/src/routes/` has no `about` route at
  // all, and nothing in the bundle or the SSR output emits the string, so this is not a broken link
  // of ours arriving one colon wrong. 5 hits in the 24 h to 2026-08-25 - sparse and irregular, where
  // a route the application really owned would fire on every page load.
  /^\[404\] GET \/about:$/,
  // A BROWSER FETCHING THE TAB ICON, and AN iOS DEVICE FETCHING THE HOME-SCREEN ICON. Both files are
  // SERVED now (2026-08-17), which is what makes these rules narrow: only a SUCCESS is benign.
  //
  // They used to forgive any status, because at the time all three convention paths answered 404 and
  // `frontend/static/` held only `favicon.png` / `favicon.svg`. That was the correct classification
  // for the WINDOW - a server answering 404 to a path it does not have is not a server defect - and
  // the missing asset was filed as a P3 rather than merely silenced here. It has since shipped, so
  // the reading inverts: a 404 on either path now means the ASSET IS GONE from the build, which is a
  // defect on the one surface nobody looks at after a deploy. Leaving `\d+` here would have hidden
  // exactly the regression the fix created the opportunity for.
  /^\[(?:200|304)\] GET \/favicon\.ico$/,
  /^\[(?:200|304)\] GET \/apple-touch-icon\.png$/,
  // The precomposed spelling is the one that stays a 404 on purpose: `app.html` declares
  // `apple-touch-icon` explicitly, so Safari has no reason to probe the convention path at all. A
  // request for it comes from something older that guesses, and 404 is the honest answer - Canari
  // never claimed that path and does not need a second copy of the same image to satisfy it.
  /^\[404\] GET \/apple-touch-icon-precomposed\.png$/,
  // The sitemap being built to answer a request for `/sitemap.xml`. Worth one note: the occurrence
  // that first raised this line was the HARNESS - a `curl` run to check whether that route existed
  // at all, while classifying the 404 above. The instrument shows up in the record it is reading,
  // which is a reason to date probes, not a reason to filter them out.
  /^\[SEO\] sitemap: \d+ static/,
  // The public association listing - an ordinary anonymous read of the public site.
  /\[PublicController\] public listAssociations/,
  // The same thing for a published poster, and its service line under it: one anonymous GET, answered
  // successfully, at DEBUG. It arrived mid-run on 2026-08-14 and was the ONLY thing keeping the MSG
  // window dirty - traffic from the live site, which prod being the test server makes routine rather
  // than surprising. Spelt out per endpoint like the 404s above: a blanket `PublicController` rule
  // would forgive a public route failing, which is the one thing this bucket must never hide.
  /\[PublicController\] public getPublishedCarte/,
  /\[PosterService\] getPublished: serving \S+/,
  // And ONE association's public page, by slug - the third endpoint of the same anonymous public
  // site, and the same story one day later. It appeared mid-READ on 2026-08-15 and was, beside the
  // avatar errors, the only thing keeping a five-pass window dirty: a real visitor reading a real
  // association's page while the campaign happened to be running. It carries NO user id, so subject
  // partitioning cannot exonerate it - which is exactly why it needs a rule and not a subject.
  // Spelt per endpoint, for its neighbours' reason: a public route FAILING must stay a finding.
  /\[PublicController\] public getBySlug /,
  // THE REFRESH GRACE WINDOW ACCEPTING A SECOND CALLER - the mechanism succeeding, not a fault.
  //
  // A page load fires several API calls at once; if the access token has expired, more than one hits
  // 401 and refreshes concurrently, presenting the SAME `jti`. The first rotates it. Without a grace
  // window the second would look exactly like a stolen cookie, and `auth-sessions.service.ts` answers
  // theft by DELETING the session - so the line classified here is the one standing between a
  // concurrent refresh and a spurious logout. It is at DEBUG, and it is the good outcome.
  //
  // Spelt out to its exact wording on purpose. The same function logs
  // `Refresh token replay detected sid=... - session revoked` twelve lines further down, which is a
  // session really being destroyed; a rule loose enough to cover both would hide the only one that
  // matters. That one is named in SEVERE below rather than left to `unexplained`.
  /\[AuthSessionsService\] Concurrent refresh accepted sid=\S+ \(grace window\)/,
  // THE GROUP LIFECYCLE, WHICH EVERY CHECK THAT BUILDS A GROUP PRODUCES AND NOTHING CLASSIFIED.
  // Twenty-four unexplained lines from one READ-10 run on 2026-08-21, all of them its own fixture:
  // create, add member, welcome, invitation status. Each is a step reporting that it completed, and
  // the check that asked for it asserts the OUTCOME directly - a group that was not created fails on
  // its own post-condition, not on a missing log line. The failing spellings are elsewhere: a refused
  // membership mutation throws and lands in `errors`, and `SEND ... No message queued` is a warn.
  // `nameBytes=` since the creation line stopped printing the name itself - the same event.
  /\[GroupsController\] \[CREATE_GROUP\]\[create-grp-[0-9a-f]+\] (name=|nameBytes=|creator membership set to active|DONE )/,
  /\[MembersController\] \[ADD_MEMBER\]\[add-member-[0-9a-f]+\] (START|DONE) group=/,
  // A Welcome is delivered through the one delivery a message uses, so it narrates the same two
  // steps the SEND rule above admits: the recipient it resolved (`online=`) and the publication.
  /\[MessagingService\] \[WELCOME\]\[welcome-send-[0-9a-f]+\] (START|QUEUED|DONE|PUBLISHED|recipient=)/,
  /\[InvitationsController\] \[INVITATION_STATUS\] device=\S+ user=\S+ group=\S+ newStatus=(active|pending)/,
  // THE INVITE-LINK HALF OF THE SAME LIFECYCLE, unclassified until now because no phase had ever
  // built a group by LINK: GRP is the first, and these were six of its seventeen unexplained lines
  // on 2026-08-23. Minting an invite changes nothing for anybody - it creates a capability and waits.
  // (The session-free group preview the link's head read is gone since sealed names step 3: the head
  // names no group, so its `internal group invite preview` line no longer exists.)
  //
  // `accepted` IS DELIBERATELY NOT HERE. That one is a person becoming a member, and it sits in
  // NOTABLE with the rest of the membership changes.
  /\[InvitationsController\] \[GROUP_INVITE\] created group=\S+ by=\S+$/,
  // THE COMMUNITY INVITE PREVIEW, from a different controller and about a different object -
  // a channel invite rather than a DM group's. `accepted` is likewise NOT here: it is a person
  // becoming a member of a community, and it sits in NOTABLE with `created`.
  /\[InternalInvitesController\] internal channel invite preview token=\S+$/,
  // THE KEY GROUP A NEW COMMUNITY IS GIVEN, printed by the creation that made it. One line per
  // `[WORKSPACE] create`, always, and never on its own - so it is the creation's chatter and the
  // creation is the event, which is in NOTABLE. The OUTCOME this pair leads to,
  // `[DISTRIBUTION_GROUP] published`, is in NOTABLE too; this is the middle of that sentence.
  /\[ChannelService\] \[WORKSPACE\] distribution group workspace=\S+ group=\S+$/,
  // A CLIENT ASKING WHERE A COMMUNITY'S KEYS LIVE - one line per GET, which is one per workspace
  // load and one per join, on every device. Measured: 74 of them in a single COMM run of 2026-08-25.
  //
  // BOTH VALUES OF `published=` ARE ORDINARY, and that is the whole point of not pinning one.
  // `published=false devices=0` is what a community looks like between the row being written and the
  // first client initialising the MLS group - the state BEFORE an answer, not a negative one - and a
  // client that read it as an eviction is the defect fixed on 2026-08-25 (COMM-22). Filing either
  // spelling as unexplained would make the ordinary case dirty and teach a reader to skip the tag.
  //
  // Its FREQUENCY is the thing worth a second look, not its existence, and a rule cannot carry a
  // rate. Nothing here forgives the refusal twin: `[DISTRIBUTION_GROUP] refused` is in NOTABLE.
  //
  // THE TWO SPELLINGS CARRY DIFFERENT EPOCH PAIRS and the alternation says so rather than admitting
  // both with one loose pattern. `published=true` must show `base` EQUAL to `active` - see the
  // backreference argument on the `[CHANNEL_GRAINE]` rule above, which this line's other copy used
  // to duplicate; a base behind the active epoch is the COMM-8 defect and stays unexplained.
  // `published=false` has no base at all to be stale, and the server prints `base=none` for it, so
  // the two branches are disjoint and neither can launder the other's failure.
  // `seat=` is the asker's own seat in the distribution group (#2358): `unasked` (no seat was asked for)
  // and `active` are ordinary; `pending` or any other status stays unexplained, a seat part-way through an admission.
  /\[ChannelService\] \[DISTRIBUTION_GROUP\] served workspace=\S+ user=\S+ group=\S+ (?:published=true base=(\d+) active=\1|published=false base=none active=\d+) devices=(?:\d+|\?)(?: seat=(?:unasked|active))?$/,
  // A POLL BEING POSTED AND VOTED IN, which is content and not an event: the send is an ordinary
  // channel message that happens to carry `metadata.poll`, and a vote is a write into it. Every
  // check that produces these asserts the OUTCOME on the two clients' screens, so a missing line
  // here could never be the finding.
  //
  // `options=0` on a vote is a RETRACTION and is deliberately inside the same rule - it is still a
  // vote write, and the campaign's own checks retract on purpose (COMM-15). What is NOT here is the
  // closure: `[POLL] closed` ends the thing early, unpins it, and is in NOTABLE.
  /\[ChannelService\] \[POLL\] created channel=\S+ message=\S+ options=\d+ endsAt=\S+$/,
  /\[ChannelService\] \[POLL\] vote channel=\S+ message=\S+ user=\S+ options=\d+$/,
  // A DEVICE'S MEMBERSHIP GOING ACTIVE - the last step of every join, one line per device. The check
  // that caused it asserts the outcome directly: a device that is not addressable fails on its own
  // post-condition, never on a missing log line.
  //
  // `\[MEMBERSHIP_ACTIVE\] group=` IS THE PIN, and the `$` with it. Twenty lines up the same tag
  // writes `[MEMBERSHIP_ACTIVE] REFUSED group=... reason=...` - identical prefix, opposite outcome -
  // so a rule anchored on the tag alone would have buried the refusal in here. It is in NOTABLE.
  //
  // The line is written under the CALLER's tag (`activateDeviceMembership`'s `tag`), so each door
  // that promotes is named here: the default, the background Welcome, group creation, the
  // invitation status endpoint and the distribution publisher. The demotion tags are not.
  /\[MessagingService\] \[(MEMBERSHIP_ACTIVE|MEMBERSHIP_ACTIVE_PUSH|CREATE_GROUP|INVITATION_STATUS|DISTRIBUTION_PUBLISHER)\] group=\S+ device=\S+$/,
  // THE PER-REQUEST CHATTER OF THE WELCOME PROTOCOL, whose OUTCOMES are all in NOTABLE below. A
  // device that has just been added asks the group for the Welcome that lets it decrypt anything;
  // the service prints the ask, then walks the member list one line at a time. `HISTORY_REQ`, its
  // twin, has neither line - it logs outcomes only - which is why this family needed rules of its
  // own instead of the ones already written next door.
  //
  // `Candidate=` IS LOAD-BEARING RATHER THAN MERELY BENIGN, in the sense the SOCIAL_PUSH fan-out
  // above is: it is the evidence `NO_PEER_ONLINE` rests on, the per-member `online=` saying whether
  // anybody COULD have answered. Classified so a window stays readable, never quietened.
  /\[WELCOME_REQ\]\[welcome-req-[0-9a-f]+\] START group=\S+ requester=\S+ members=\d+$/,
  /\[WELCOME_REQ\]\[welcome-req-[0-9a-f]+\] Candidate=\S+ online=(true|false)$/,
  // A SEND WITH NOBODY TO SEND TO, which during an invite is the ordinary path: the group exists and
  // the invitee has not joined it yet, so there is no other device to queue for. Benign only in THIS
  // spelling - the sibling sentence, every recipient offline on a transport frame, is a rendezvous
  // that will expire unanswered and sits in NOTABLE. The two were one sentence until 2026-08-21.
  /\[SEND\]\[send-[0-9a-f]+\] No message queued after validation - recipients=0 durable=\S+ - the group named no other device/,
  // ASSOCIATION AND PARTNERSHIP MANAGEMENT, which this campaign does not measure and cannot attribute.
  //
  // Not a whitelist of convenience, and the reason is worth reading. `isThirdParty` needs a 64-hex id
  // to tell somebody else's traffic from ours - and social-service logs ids TRUNCATED TO EIGHT, so no
  // line it writes can ever be attributed that way. These two arrived while another contributor was
  // building the shop feature on the same production server, inside our observation window, and read
  // as ours to explain. The board has no row for a partnership card; a campaign whose server verdict
  // turns on one is measuring the wrong thing.
  //
  // Narrow on purpose: `create card` and `added N code(s)`, not `^\[PARTNERSHIP\]`. The claim path
  // (`claim gate`, `claimed`) names a USER and is left alone - it is a real transaction, and the day
  // it appears in one of our windows we want to see it.
  /\[PartnershipsService\] \[PARTNERSHIP\] create card: association=[0-9a-f]{8} mode=\S+/,
  /\[PartnershipsService\] \[PARTNERSHIP\] added \d+ code\(s\) to card=[0-9a-f]{8}/,
  // THE ASSOCIATION CMS BEING USED BY AN ADMIN WHILE THE CAMPAIGN RAN - the same story as the two
  // partnership lines above, one feature further along, and the reason a GRP-6 window was reported
  // NOT CLEAN on five passes out of six on 2026-08-24 while every check inside it passed.
  //
  // ATTRIBUTION IS CERTAIN HERE, WHICH IS WHY THESE ARE ALLOWED AT ALL. Every poster route sits
  // behind `GlobalAdminOrBdeSuperAdminGuard`, so the caller is a global admin or a BDE super-admin,
  // and the campaign owns no such subject and has no row for a poster layout. The shape of the run
  // says the same thing on its own: get, update, get, update, unpublish, publish, inside twenty-one
  // seconds, which is a person in an editor and not a fixture.
  //
  // THEY EXIST BECAUSE PROD IS THE TEST SERVER, and they stop existing when that stops being true:
  // `dev.canari-emse.fr` becomes a real second environment after the campaign (CLAUDE.md, decided
  // 2026-08-17), and this whole block should be DELETED with that move rather than carried across
  // it. It buys a readable server verdict for the campaign running now, and nothing more.
  //
  // NARROW, PER MESSAGE, AND ONLY WHAT WAS READ - the rule this file states about itself. Two
  // spellings of the same family are deliberately absent: `create poster project by <user>` names a
  // subject, and `remove poster project` destroys one. Neither has appeared in a window yet, and the
  // day either does we want to see it.
  /\[AssociationCategoriesService\] list categories$/,
  /\[PosterService\] list poster projects$/,
  /\[PosterService\] (get|update|publish|unpublish) poster project [0-9a-f-]{36}$/,
  // One association's member list being reordered - a mutation, forgiven for its neighbours' reason:
  // it names an ASSOCIATION, never one of our subjects, and no check reads a member order.
  /\[AssociationsService\] reorderMembers: \d+ members reordered in [0-9a-f-]{36}$/,
  // A CONTAINER'S BOOT BANNER - ONE BOOT SAID A HUNDRED AND SIX TIMES.
  //
  // A redeploy landing inside an observation window put 106 unexplained lines into the READ phase on
  // 2026-08-21 and failed its server verdict while all ten checks passed. Every one of them was Nest
  // printing its own route table: 90 `RouterExplorer Mapped`, 14 `RoutesResolver`, the microservice
  // start, and kafkajs joining its consumer group. Not one carries information about the run.
  //
  // THE LAST TWO OF THOSE FOUR ARE GONE FROM HERE AND MUST NOT COME BACK. No service connects a
  // microservice any more and no broker exists to join a consumer group on - the Kafka transport
  // left chat-delivery on 2026-08-31 and the broker left with it. A forgiving rule for a line that
  // can no longer be printed forgives whoever prints it NEXT, so `[NestMicroservice] Nest
  // microservice successfully started`, `[ServerKafka] ...` and kafkajs's negative-timeout warning
  // are now UNEXPLAINED on purpose: seeing one means something re-introduced a transport, and that
  // is a finding, not a boot banner.
  //
  // SILENT HERE BECAUSE THE BOOT IS ALREADY LOUD SOMEWHERE ELSE. `[NestApplication] Nest application
  // successfully started` is in NOTABLE and stays there, so a restart under a check is still SEEN -
  // once, in one line, which is the whole content of the event. That is the discrimination being
  // made: the fact that a service restarted is worth a line; the identical route table it prints
  // every single time is not. Demoting the announcement and keeping the table would be the exact
  // inversion, and `[CRON] ... scheduled` and `[FIREBASE] Admin SDK initialized` - which DO differ
  // between builds - are deliberately left classified as they were.
  //
  // Shaped tightly enough that only a boot matches. `Mapped {<route>, <VERB>} route` needs both
  // braces and the trailing word; `RoutesResolver` needs a controller name and a mount path. A
  // runtime line cannot accidentally wear either.
  /\[RouterExplorer\] Mapped \{[^}]*\} route/,
  /\[RoutesResolver\] \w+Controller \{[^}]*\}:/,
  // THE THREE BOOT LINES THAT COME BEFORE THE ROUTE TABLE, and they were missed for the reason the
  // block above was written at all: the window that produced that rule started mid-deploy, so Nest's
  // FIRST lines were outside it and only its route table was inside. The deploy of 2026-08-24 landed
  // at the top of a window instead, and the same one boot arrived with six more shapes. Same
  // argument, unchanged: `Nest application successfully started` in NOTABLE is how a restart under a
  // check is SEEN, and none of these says anything the boot has not already said once.
  /\[NestFactory\] Starting Nest application\.\.\.$/,
  /\[InstanceLoader\] \w+ dependencies initialized \+\d+ms$/,
  // THE DISMISSAL NO-OPS, whose loud siblings are in NOTABLE above. Asking that a group not be
  // dismissed when it never was is the ordinary path through every re-add, and asking twice from two
  // devices is what one re-add looks like on an account with two. Nothing changed, so nothing is
  // claimed - but the request is still named here rather than dropped from the rules, so that the
  // day these outnumber the lifts by a factor nobody expected, the count is in the window.
  /\[MembersController\] \[(DISMISS|UNDISMISS)\] user=\S+ group=\S+ (recorded|lifted)=0/,
  // A SERVICE THE CAMPAIGN NEVER TOUCHES, ANSWERING SOMEBODY ELSE. `core-service` produced three
  // lines in the whole of GRP's first pass and one of them was this: a DEBUG row count on an
  // internal formations listing, which is the cross-service read the portal makes and which no chat
  // check can cause or prevent. Named rather than dropped, so that the day the count changes shape -
  // an error beside it, or one per second - it is a line in the window and not an absence.
  /\[InternalUsersController\] internal formations listing rows=\d+/,
  // AND THE OTHER PRODUCT ASKING A QUESTION ABOUT OUR USERS. `GET /api/public/cotisant-status` is Le
  // Cercle's INBOUND check - its own wiki names when it fires, "sign-in, and every session
  // rotation" (`le-cercle/src/lib/server/canari/memberships.ts`) - so the caller is a different
  // application on a public endpoint, and no chat check can cause it or prevent it. That is the
  // `internal formations listing` case again, and it earns the same disposition rather than a new
  // argument.
  //
  // It was the ONE unexplained server line in the whole of GRP's first pass on 2026-08-25, and it
  // read as a flake because it appeared in that pass alone - which is exactly what "somebody else's
  // traffic" looks like from inside a five-pass run. Named rather than dropped, for the reason the
  // line above gives: the day it arrives once a second, or with an error beside it, the count is in
  // the window instead of the silence being mistaken for absence.
  //
  // The `sub` is truncated to eight characters where it is logged (`public.controller.ts:179`), so
  // the rule can be written tightly without the pattern itself naming anybody.
  /\[PublicController\] \[CERCLE\] cotisant-status assoSlug=\S+ sub=[0-9a-f]{8}/,
  // THE TWO DEBUG LINES THE SOCIAL SERVICE WRITES WHEN IT ANSWERS A QUESTION, and they are the only
  // reason `social-service` was NOT CLEAN on every run of NOTIF and LIFE - ten to thirteen lines in
  // a window, on a service no chat check touches. Read on 2026-09-05 rather than demoted.
  //
  // Both are what CLAUDE.md's logging standard asks for and nothing more: a DEBUG line where a
  // decision is taken, naming the answer. `mayActOnAny` resolves one permission flag across a feed
  // page's associations and says how many granted it; `fetchProfile` reads the promo and formation
  // a price depends on and says what came back. Neither has an alternative path, neither is a
  // fallback, and neither can be produced by anything the campaign does - the feed and the pricing
  // editor are the portal's surfaces. So this is the `internal formations listing` case above:
  // somebody else's traffic, named rather than dropped, so a change in its shape is a line in the
  // window instead of an absence.
  //
  // EVERY WAY EITHER CALL CAN GO WRONG IS A DIFFERENT LINE AND STAYS UNCLASSIFIED. `fetchProfile`
  // has an ERROR on the fetch, a WARN on a 404 and an ERROR on any other status, each with its own
  // prose; `mayActOnAny`'s super-admin exit is in NOTABLE below rather than here. A rule matching
  // the happy path cannot swallow a failure that took a different one.
  /\[AssociationsService\] \[PERM\] user=[0-9a-f]{8} holds flag=\d+ on \d+\/\d+ assocs/,
  /\[PricingFactsService\] \[PRICING\] profile user=[0-9a-f]{8} promo=\S+ formation=\S+/,
  // A SEGMENTED VIDEO READ PART BY PART (CanaReels R2): every streamed video in the window - the
  // feed's, a reel's - writes one of these per range, in order. It reached `unexplained` on REEL-1's
  // first run (2026-10-02), four lines for one feed video playing under the camera tab. The happy
  // path ONLY: its two siblings - a Range served WHOLE and one unsatisfiable - are different prose
  // and stay unclassified, because each says the segmented reader asked for something the server
  // could not give as a part.
  /\[MediaService\] media [0-9a-f-]{36}: bytes \d+-\d+\/\d+ served as a part$/,
  // DEV LOGS AT DEBUG, AND FIVE DEBUG LINES OF 1.4.x WERE IN NO LIST - read on the first live FLOOR
  // draw on dev (2026-10-25), every one a decision logged as the standard asks, none with an
  // alternative path. Each pins its happy shape only; its failing siblings are other prose and stay
  // unclassified: `[PRESENCE_AUDIENCE] refused: ...` (WARN) and `... has no conversation`, `[LIVE_GC]
  // ... not deleted` / `... is not a live folder` (WARN).
  // - the gateway asking which presences a viewer may see (both services answer it);
  /\[Internal(?:Presence)?Controller\] \[PRESENCE_AUDIENCE\] viewer=[0-9a-f]{8} asked=\d+ shared=\d+$/,
  // OFF-2 against dev (2026-12-03), read in the same window: the happy path of six more decisions. The
  // presence audience of a viewer with no community, a message counter, the invitation pull that skips
  // the devices of an account holding no key package (the stale devices of the test accounts), the
  // admin queue counts and a salon-version read at boot, and a bell withholding hidden previews. Each
  // pins its happy shape only; a refusal, an error or a WARN of the same tags is other prose.
  /\[InternalPresenceController\] \[PRESENCE_AUDIENCE\] viewer=[0-9a-f]{8} has no community$/,
  /\[MessagingService\] \[USAGE\] messages \+\d+ on \d{4}-\d\d-\d\d$/,
  /\[InvitationsController\] \[PENDING\]\[pending-[0-9a-f]+\] Skipped \d+ invitation\(s\) without active KeyPackage$/,
  /\[AdminQueuesService\] \[ADMIN_QUEUES\] counts for [0-9a-f]{8} admin=(?:true|false): \{.*\}$/,
  /\[ChannelService\] \[KEY_GROUP_VERSIONS\] user=[0-9a-f]{8} communities=\d+ \(asked \d+\)$/,
  /\[PostNotificationsService\] \[MODERATION\] bell: \d+ hidden comment preview\(s\) withheld$/,
  // The push recorder counting what a send reached, the long frame sent by reference, and the bell
  // withholding repost proposals (happy shapes; a refused or failed push is other prose).
  /\[PushDeliveryRecorder\] \[PUSH_RECORD\]\[(?:welcome-)?send-[0-9a-f]+\] kind=\w+ \d+ counter row\(s\), \d+ accepted device\(s\)$/,
  /\[MessagingService\] \[PUSH_SEND\]\[send-[0-9a-f]+\] long frame carried by reference: \d+B, budget \d+B$/,
  /\[PostNotificationsService\] \[STUDENTS_ONLY\] bell of [0-9a-f]{8}: \d+ repost proposal text\(s\) withheld$/,
  // - the live-segment sweep counting its folders, and the store listing them for it;
  /\[LiveSegmentsService\] \[LIVE_GC\] \d+ live folder\(s\) in the store$/,
  /\[HttpLiveSegmentStore\] \[LIVE\] listing the live folders of the store$/,
  // - a member's salon unread counts, read at every boot (the client's `[UNREAD]` twin);
  /\[ChannelService\] \[UNREAD\] user=[0-9a-f]{8} salons=\d+ unread=\d+ muted=\d+$/,
  // - an Add's arrival dated at the device's admission, which precedes the roster row on every Add.
  /\[GroupMembership\] \[GROUP_ENROL\] group=[0-9a-f]{8} user=[0-9a-f]{8} admitted \d+ ms before enrolment - arrival recorded on the interval$/,
  // THE BOOT OF A WEB PAGE AND THE ROUTINE EVENTS AROUND IT, read on LEAF-REFRESH-2 against `dev.68983e3`
  // (2026-11-16), where every window of the three rows was PASS-DIRTY on them. Each is the decision or
  // function-entry log the coding standard asks for, written at the level it is written at (`debug` for
  // a read, `log` for an event), one per read or event and never one per retry; none carries a value that
  // could be a finding, and the sibling that DOES (a refusal, an unavailable avatar, a connection ended
  // for a limit, a bell that lost its types) has another spelling and is not matched here.
  //
  // - one line per socket, written when the connection ends (`frame_census.rs`): what it sent, the
  //   numbers a per-connection limit has to sit above. An end by a limit has its own sentence;
  /\bchat_gateway::frame_census: \[WS FRAMES\] \S+:\S+ closed after \d+s: frames=\d+ heartbeats=\d+ bytes=\d+ largest=\d+ peakPerMinute=\d+$/,
  // - one line per device of an invited member, when its Welcome is answered: addressable, or offline
  //   and so sent no addressed answer. A device is addressable or it is not; the REFUSED twin is above;
  /\[MessagingService\] \[WELCOME\]\[welcome-send-[0-9a-f]+\] ADDRESSABILITY group=\S+ target=\S+ is (?:addressable|offline - the inviter sends it no addressed answer)$/,
  // - the page's boot reads: the guidance already seen, the birthday copy and the day's celebrants, the
  //   boot's one community read, the bell's renderable types and the trends it no longer shows;
  /\[HelpSeenService\] \[HELP_SEEN\] read user=[0-9a-f]{8} seen=\d+$/,
  /\[BirthdaysService\] \[BIRTHDAY\] own read user=[0-9a-f]{8} set=(?:true|false)$/,
  /\[BirthdaysService\] \[BIRTHDAY\] today for [0-9a-f]{8}: \d+ celebrant\(s\) on \d{4}-\d\d-\d\d$/,
  /\[ChannelService\] \[BOOT_READS\] user=[0-9a-f]{8} communities=\d+ \(asked \d+\)$/,
  /\[PostNotificationsService\] \[NOTIF\] bell of [0-9a-f]{8} for build \S+: \d+ renderable type\(s\)$/,
  /\[PostNotificationsService\] \[TREND\] bell: \d+ of \d+ naming\(s\) no longer hold, not shown$/,
  // - an avatar the client already holds, answered `304` to a SIGNED request: the cache working. Its
  //   frequency (one per avatar per boot) is the thing worth a second look, and a rule cannot carry a rate.
  /\[UsersController\] \[AVATAR\] outcome=not-modified status=304 ms=\d+ target=[0-9a-f]{8} access=signed$/,
  // - a session's push registration being ended after a sign-out (`session-push-end.service.ts`), which a
  //   window on the shared estate meets whenever ANY account signs a device out: queued with the sign-out, a
  //   first pass, and the closing pass once the session's access tokens expired. The three success sentences
  //   only; `drain failed`, `could not record`, `was NOT ended` and `REFUSED for good` are other spellings;
  /\[SessionPushEndService\] \[PUSH_SESSION_END\] queued user=[0-9a-f]{8} device=\S+ session=[0-9a-f]{8} cause=\w+$/,
  /\[SessionPushEndService\] \[PUSH_SESSION_END\] first pass done user=[0-9a-f]{8} device=\S+ session=[0-9a-f]{8} cause=\w+ removed=(?:\d+|unstated) stale=\S+ - final pass at \S+, once every access token of the session expired$/,
  /\[SessionPushEndService\] \[PUSH_SESSION_END\] ended user=[0-9a-f]{8} device=\S+ session=[0-9a-f]{8} cause=\w+ removed=(?:\d+|unstated) stale=\S+ attempts=\d+$/,
];

/**
 * Reported, never silent, and never fatal on its own - the server equivalent of `NOTABLE`.
 *
 * `FALLBACK_MEMBERS_CACHE` USED TO HEAD THIS LIST, and refusing to file it as routine is what
 * eventually got it read. It fired on every send observed on 2026-08-14, always paired with
 * `recipients=0` in the START line above it, and the reason turned out to be that NO caller has
 * ever populated `recipients`: the branch calling itself a Redis cache miss was the only path the
 * proto send has, for a cache it never consulted (WP-SENDPATH-1a). The line is gone with it.
 *
 * `MEMBERS_CACHE_REPAIRED` replaces it and is deliberately NOT here: it is a warn that fires only
 * when the reconciliation actually added a device to the gateway's routing set, which means an
 * owner did not write and the gateway was silently unable to reach that device. It belongs in
 * `unexplained` so a campaign run stops on it.
 */
const NOTABLE = [
  /welcome_request|history_request|history_bundle|history_digest/i,
  // THE PERMISSION BYPASS, WHICH IS THE OTHER EXIT OF THE CALL FILED AS BENIGN ABOVE. A super-admin
  // is granted every association in the request without a membership row being consulted, so the
  // answer this line reports was not derived from the data the benign line reports. Same function,
  // opposite meaning: one says the permissions were read, this one says they were skipped, and a
  // reader asking why somebody acted on an association they do not belong to needs to see it.
  // Reported and not fatal - it is the platform working as designed - but never silent.
  /\[AssociationsService\] \[PERM\] super-admin granted user=[0-9a-f]{8} /,
  // A USER'S PIN VERIFIER INVALIDATED, ON PURPOSE, ONCE. `legacy=true` says a row existed with a
  // null salt, so the verifier it held was derived from the old predictable one and could never
  // match a verifier derived from the new random salt - the row is replaced and that user re-registers
  // their PIN. Correct, and never routine: it is user-visible, and it is a migration, so the number
  // that matters is per user. ONE line for an account is the migration doing its job; a SECOND for
  // the same account means the row is not sticking and every PIN that account sets is being thrown
  // away, which is a defect and would show here as a repeat rather than as anything louder.
  /\[SecurityController\] \[PIN_SALT\] new salt generated for \S+ \(legacy=(true|false)\)/,
  // A LOCK THAT WAS GONE BEFORE ITS HOLDER RELEASED IT. The other half of the failed-lock split in
  // BENIGN, and the half that is NOT routine: `releaseAddLock`'s Lua script deletes the key only if
  // this device still owns it, so `released=false` means the value changed underneath - the 30 s TTL
  // expired mid-Add, or another device overwrote it. Either way an Add ran longer than the window
  // sized for the worst-case mobile path, which is the shape a stuck or very slow commit takes.
  // Shown, never fatal: one is a slow phone, a run of them on one group is the thing to chase.
  //
  // NOT AN OWED RELEASE: that one ends ` owed=true` (#2426) and is BENIGN above - the line the client
  // marks when a page died mid-Add and its successor releases the expired acquisition. This rule is
  // the line WITHOUT the flag: the pre-token shape, or `by=<token|owner-legacy> via=<door>`. Anchored
  // at the end, so `owed=1` or `owed=yes` matches neither and lands unexplained.
  /\[RELEASE_LOCK\] group=\S+ owner=\S+ released=false( by=(token|owner-legacy) via=(jwt|push))?\s*$/,
  // TWO THINGS A BOOT DOES THAT ITS ROUTE TABLE DOES NOT, and they are the reason the banner above
  // was demoted to BENIGN rather than the whole boot being waved through.
  //
  // FIREBASE IS A CAPABILITY DECLARING ITSELF. Real push is the one thing the harness has never
  // proved (COMM-14), so the line that says the Admin SDK came up is the only positive evidence in
  // any window that push COULD have worked. An absence is unnoticeable unless the presence is shown.
  /\[AppController\] \[FIREBASE\] Admin SDK initialized/,
  // A DEVICE TELLING THE SERVER WHICH OF ITS ONE-TIME PREKEYS ARE SPENT, and the count is the
  // point. `pruneOneTimePrekeys` is client-driven: the device names ids it has consumed and the
  // server deletes exactly those (`devices.controller.ts:536`), so the line is expected on a client
  // that has been away and is reconciling - DEL-7's cold start printed `deleted=12`, one per Welcome
  // the phone had processed while it was the only thing running.
  //
  // NOTABLE RATHER THAN BENIGN, because a prekey pool is CONSUMED and must be refilled: the failure
  // this number leads to is a device nobody can add to a group any more, and it arrives as a silence
  // rather than as an error. A prune with no `[REGISTER_PREKEYS]` behind it is the shape of that,
  // and only a reported count lets a reader see the two together.
  /\[DevicesController\] \[PRUNE_PREKEYS\] user=\S+ device=\S+ deleted=\d+/,
  // A DESTRUCTIVE SWEEP RUNNING INSIDE AN OBSERVATION WINDOW. Every container start replays every GC
  // job once, a minute in - message cleanup, soft-deleted group purge, orphaned member rows, stale
  // invitations. Each is age-gated, so a boot-time run deletes only what was already eligible and the
  // behaviour is right: a box that was down for a week catches up instead of waiting for its tick.
  // It is still a deletion pass crossing a measurement, and a check whose fixture vanished deserves
  // to find this in its own window rather than reconstruct it from a deploy timestamp afterwards.
  /\[AppController\] \[CRON\] initial sweep: (running every GC job once|done)/,
  // A RENDEZVOUS NOBODY CAN ANSWER. The other half of the `No message queued` warning: a transport
  // frame is addressed to whoever is online now, expires in 60 s, and had recipients - all offline.
  // Nothing is lost that was durable, and nothing will answer either, so it is shown and never fatal.
  /\[SEND\]\[send-[0-9a-f]+\] No message queued after validation - recipients=[1-9]\d* .* every recipient device is offline/,
  // A CHANNEL'S NOTIFICATION LEVEL CHANGING, which decides whether a push is routed to that user at
  // all. Rare (a person sets it and leaves it), consequential, and exactly what you want in the
  // window when asking why somebody did or did not get notified - so it is reported, never silenced.
  // Nothing had classified it because no check had ever set a level: MENTION-2 and MENTION-3 are the
  // first, and they made a whole phase read SERVER NOT CLEAN for four lines of their own doing
  // (2026-08-22).
  /\[ChannelService\] \[CHANNEL_PUSH\] level set channel=\S+ user=\S+ level=(all|mentions|none)/,
  // A DEVICE REGISTERING ITS PUSH TOKEN, which is what makes it reachable at all. Written on every
  // app START, so a phase that relaunches the phone emits one per launch - MENTION-3 arms it twice
  // and produced exactly two (2026-08-22), which is the shape to expect rather than a surprise.
  // NOTABLE and not benign: it is the row that decides where a push can land, and when a device
  // stops getting notifications this is the first line worth looking for in the window.
  /\[PushController\] \[PUSH_REGISTER\] user=\S+ device=\S+ platform=\S+/,
  // A PERSON'S DISMISSAL MARKER ACTUALLY MOVING. It outlives the group deliberately (it is a fact
  // about what someone chose, not about the group), so it is the one row a group's purge must NOT
  // take - and it is worth seeing whenever it moves. Both directions, because they are opposites.
  //
  // ON THE COUNT, NOT ON THE ENDPOINT, and that is the whole point of the count existing. `POST
  // dismissed-groups` is an upsert and `DELETE` is an ensure-not-dismissed, so both are called on
  // paths where nothing is there to change: every Welcome lifts a dismissal that usually does not
  // exist, once PER DEVICE for a marker that is per USER. Matching the endpoint made a two-device
  // re-add print two notable lines for zero events. `recorded=0` / `lifted=0` are the no-ops and sit
  // in BENIGN; only a marker that moved reaches a reader.
  //
  // VERIFIED AGAINST PRODUCTION 2026-08-22, which is why this is no longer a rule proven only by its
  // own self-test. READ-10 (`--only 10 --destructive`) is the one check that generates dismissal
  // traffic, and one run produced both branches and nothing else: `recorded=1` once, and `lifted=0`
  // TWICE for the same user and group - the per-device lift of a per-user marker this comment
  // predicts, arriving exactly as described. The window classified clean, so each landed in its own
  // bucket rather than in `unexplained`.
  /\[MembersController\] \[(DISMISS|UNDISMISS)\] user=\S+ group=\S+ (recorded|lifted)=[1-9]\d*/,
  /epoch|re-?add|revoke|forget/i,
  /retention|purge|evict/i,
  /queue depth|QUEUE_DEPTH|page capped by bytes/i,
  // THE HOURLY BACKLOG REPORT, WHICH THE RULE ABOVE MISSED BY A SPACE. It logs `reportQueueDepth:`
  // in camelCase, so `queue depth` never matched it and `QUEUE_DEPTH` never matched it either - the
  // report that WP-PENDING-2 exists to be read by was landing in `unexplained` once an hour. It is
  // notable and not benign on purpose: it names the deepest devices on the fleet, and a number that
  // climbs there is the whole point of having written it.
  /\[CRON\] reportQueueDepth:/,
  // THE OTHER TWO HOURLY REPORTS, AND THEY WERE MISSED FOR THE SAME REASON THE ONE ABOVE WAS.
  //
  // `reportQueueDepth` was found landing in `unexplained` once an hour and given the rule above;
  // `reportStrandedDeviceMemberships` and `reportSingleHolderGroups` run on the same schedule, in
  // the same controller, and were never added. Measured on 2026-09-22 by NOTIF-15, whose window
  // happened to cross the top of an hour: both lines were its entire `unexplained` set, and the row
  // read `SERVER NOT CLEAN` for two reports saying the estate was healthy. **Any row whose window
  // crosses an hour boundary inherits that**, which is the shape of noise a reader learns to skip.
  //
  // MATCHED ON THE CLEAN SENTENCE, NEVER THE TAG - the same design as `[DEVICE_MEMBERSHIPS]` above.
  // Each report has one prose spelling for "nothing to report" and separate `warn`/`error` spellings
  // that carry a COUNT (`N pending membership(s)`, `N conversation(s) have exactly ONE user`,
  // `N conversation(s) have NO holder at all`). Matching the tag would forgive every one of those,
  // and those lines are the entire reason the reports were written.
  /\[CRON\] reportStrandedDeviceMemberships: no pending membership older than /,
  /\[CRON\] reportSingleHolderGroups: every conversation with members has at least two of them holding its tree/,
  // EACH ITEM IS ACCUSED ONCE (`report_accusations`, migration 049, 2026-11-13): the items a report
  // already accused are counted by ONE daily line per report (`daily summary - N ... already
  // accused`), and an item that leaves a report is said once (`... no longer reported ...`). Both are
  // LOG lines about the estate, never about a row; the accusations themselves (the WARN and ERROR
  // spellings carrying a count) stay unmatched. `reportCommitLogHealth`'s own two are judged by
  // `commitreport.mjs` with the rest of that report.
  /\[CRON\] report(StrandedDeviceMemberships|SingleHolderGroups|StaleExternalJoinBases): daily summary - \d+ [^:]* already accused\b/,
  /\[CRON\] report(StrandedDeviceMemberships|SingleHolderGroups|StaleExternalJoinBases): \d+ item\(s\) accused earlier are no longer reported \(healed, or gone with their group\) and leave the ledger: /,
  // THE FIFTH HOURLY REPORT (`reportCommitLogHealth`) is not here: it is lifted out of every row's
  // window before anything is classified, and judged once per run (`commitreport.mjs`).
  // THE TURN METER'S HOURLY READING (#2187, `calls.service.ts`, `turn-usage-meter.service.ts`), same
  // rule: the two spellings that say "under budget" and nothing else. `BUDGET REACHED` (an error),
  // the unreadable budget and the UNAVAILABLE meter (warns) are the findings and stay unmatched.
  /\[CallsService\] \[TURN-METER\] \d{4}-\d{2} \(UTC calendar month\): [\d.]+\/\d+ GB metered egress \([\d.]+%\) - TURN available$/,
  /\[TurnUsageMeter\] \[ICE\] TURN meter \d{4}-\d{2}: \d+ egress bytes \(account-wide\)$/,
  // The meter's hourly-at-most read of its dataset limits (`turn-usage-meter.service.ts` `limits`);
  // the ERROR `cached TURN dataset limits are unreadable` is the finding and stays unmatched.
  /\[TurnUsageMeter\] \[ICE\] TURN dataset limits: maxDuration=\d+s notOlderThan=\d+s$/,
  // A DEVICE ASKING WHICH GROUPS IT STILL BELONGS TO, AND THE NUMBER THAT DECIDES WHETHER IT IS NEWS.
  //
  // `[DEVICE_MEMBERSHIPS]` was matched by NOTHING and landed in `unexplained` every time a device
  // enumerated its memberships - which is routine, and is exactly what a client does after any
  // re-enrolment. Found on 2026-09-08 by CORRUPT-4, whose whole stimulus is to make a device rebuild
  // its MLS state: four such lines put the server window in `NOT CLEAN` for the most expected
  // traffic the row could possibly produce.
  //
  // MATCHED ON `stranded=0`, NOT ON THE TAG, and that is the entire design. `stranded` is the count
  // of memberships the server holds that the DEVICE cannot serve itself out of, so a non-zero value
  // is the finding this line exists to carry - a device the estate believes is in a group it can no
  // longer read. Matching the tag would have forgiven that number along with the noise, which is the
  // way a classifier earns the right to be ignored.
  /\[DEVICE_MEMBERSHIPS\] .*stranded=0(?![0-9])/,
  // THE MEMBERSHIP DOOR ITSELF, the service-side twin of the controller's `[INVITATION_STATUS]`
  // line above: `activateDeviceMembership` / its pending sibling write the row and say so. A new
  // device enrolling (NOTIF-19 mints one, W3) crosses it once per conversation. ` kicked` is NOT
  // matched - a device leaving a tree is not routine.
  /\[MessagingService\] \[INVITATION_STATUS\] group=[0-9a-f-]+ device=\S+$/,
  // A DEVICE REMOVED, and the signal that tells it so reaching nobody. `newdevice.mjs` deletes the
  // scratch browser's previous device before enrolling a fresh one (NOTIF-19/20/2 all do), so both
  // lines come once per wipe. Reported, never benign: a device removal is something the reader of
  // a window wants to see. The gateway line is matched on its CONTROL-frame spelling only (it said
  // "stays in DB queue" for a frame with no queue row until 2026-09-27) - the MLS spelling of an
  // offline recipient is a different fact and keeps its own treatment.
  // ITS 1.4.1 SPELLING (#2450) puts `reason=` and `sessionsEnded=` before the counts, so the first
  // rule (`device=\S+ groupsCleaned=`) matched nothing on alpha.5 and every revocation read
  // unexplained. Pinned to `signalled=true`: a device the server could not tell stays the finding.
  /\[DevicesController\] \[DELETE_DEVICE\] user=\S+ device=\S+ reason=\S+ sessionsEnded=\d+ groupsCleaned=\d+ keyPackagesDeleted=\d+ oneTimeKeyPackagesDeleted=\d+ queuedMessagesDeleted=\d+ signalled=true$/,
  // A WELCOME CARRIED BY REFERENCE (`push-payload.ts` `decideProtoCarriage`): a Welcome is NEVER
  // inlined in a push, by KIND and not by size - the device fetches it by `queuedMessageId` - and
  // `messaging.service.ts` says so at DEBUG. First scoped to the admission, device and large rows
  // (#2519); alpha.5's DUP-2, DUP-6 and DUP-7 then sent Welcomes of 2184 and 2812 B, UNDER the
  // 3734 B budget, and read out-of-row: every row that adds anyone sends one, so it is reported
  // everywhere, never a row's. Only `welcome`: `key-material` and `long-frame` are other decisions.
  /\[PUSH_SEND\]\[[\w-]+-[0-9a-f]+\] welcome carried by reference: \d+B, budget \d+B$/,
  // AN AVATAR FETCHED FOR A PUSH (`push.controller.ts` `logAvatarOutcome`): `served` and `absent`
  // (no photo) are the two outcomes logged at info; every failure is a warn and stays the finding.
  /\[PushController\] \[PUSH_AVATAR\] outcome=(served status=200|absent status=404) ms=\d+ device=(true|false) target=[0-9a-f]{8}$/,
  // A SESSION ENDED, AND THE PUSH REGISTRATIONS IT LEAVES (`internal.controller.ts`): core-service
  // asks for every session it ends deliberately - a logout, an owner revoking a device. The binding
  // read and the delete's own account, both on their success spelling; reported, as a removal is.
  /\[InternalController\] \[PUSH_SESSION_END\] binding read user=[0-9a-f]{8} device=\S+ registered=(true|false) session=\S+$/,
  /\[InternalController\] \[PUSH_SESSION_END\] user=[0-9a-f]{8} session=[0-9a-f]{8} device=\S+ ifBoundTo=\S+ removedBySession=\d+ removedStale=\d+$/,
  /\[PubSub\] \S+ not connected to this gateway - control frame not delivered \(it has no queue row/,
  // THE MLS SPELLING OF AN OFFLINE RECIPIENT - its own rule, never the control-frame one above. A
  // frame for a device not on this gateway stays in its queue row and is fetched on reconnect: the
  // designed path every row that enrols a second device crosses (measured twice, 2026-09-07), so it
  // is reported rather than left `unexplained`. Matched only with a NON-EMPTY `queuedId`: a frame
  // that "stays in DB queue" without a row naming it would be a frame nobody can fetch.
  /\[PubSub\] \S+ not connected to this gateway - message stays in DB queue, will be fetched on reconnect \(queuedId=[^)\s]+\)/,
  // A signed-out browser booting asks for a refresh it cannot have: the client cannot see an
  // HttpOnly cookie, so asking is the only way to learn there is none. Every wipe produces it
  // (`newdevice.mjs`), and the refusal of a PRESENT but bad credential is another spelling.
  // `cf_clearance` is the dev zone's edge cookie (Cloudflare's JS detections, the same environment the
  // `dev-edge-cloudflare-challenge-inline-script` exception names) and says nothing about the session:
  // a wiped browser on dev carries it and nothing else (DEV-1/DEV-4, alpha.4, 2026-10-25). Named, so
  // any OTHER cookie beside a missing refresh stays unexplained.
  /\[AuthController\] Refresh refused: no canari_refresh cookie\. cookies=\[(cf_clearance)?\] x-canari-refresh=absent /,
  // A DEVICE'S SIGNATURE KEY recorded at its registration, and the two reads that serve and date it to
  // a member vetting a KeyPackage (`device-signature-keys.service.ts`). Every enrolment crosses them
  // once; `REFUSED` and `unreadable or foreign` are the findings and stay unmatched.
  /\[DeviceSignatureKeysService\] \[DEVICE_KEY\] RECORDED source=register-device user=\S+ device=\S+ new=[01]$/,
  /\[DeviceSignatureKeysService\] \[DEVICE_KEY\] (served|dated) user=\S+ device=\S+ keys=\d+$/,
  // The legacy-cotisation claim looked up at sign-in and finding no row for this account - the
  // ordinary answer for most accounts ([cotisations](../../docs/wiki/cotisations-legacy-seeding.md)).
  /\[LegacyCotisationService\] \[legacy\] no match key for user=\S+ \(promo=\d+\)$/,
  // THE SEED-REQUEST ELECTION READING PRESENCE (v0.18.26) - including `0/N`, where the request
  // waits for a member to come online, which is the mechanism working rather than failing.
  /\[ChannelService\] \[ROSTER\] presence read: \d+\/\d+ member\(s\) online$/,
  // THE RECONCILIATION PROTOCOL, SERVER SIDE. The pattern above matches `history_request` with an
  // underscore; the service logs `[HISTORY_REQ]`, so every forwarded and unanswerable history ask
  // was landing in `unexplained` instead of the bucket a reader looks at. `NO_PEER_ONLINE` is the
  // one that matters most: a device asked to be repaired and nobody could answer.
  /\[HISTORY_REQ\]\[history-req-[0-9a-f]+\] (FORWARDED|NO_PEER_ONLINE|DELIVERED|EXPIRED)/,
  // THE OTHER HALF OF THE SAME PROTOCOL, and the same near-miss one more time. The generic rule at
  // the top of this list matches `welcome_request` with an underscore - the payload type - while the
  // service tags its lines `[WELCOME_REQ]`, so every forwarded and every unanswerable ask for a
  // Welcome was landing in `unexplained` for exactly as long as `HISTORY_REQ` did. Same verbs and
  // the same reason: `NO_PEER_ONLINE` is a device asking to be let into a group with nobody able to
  // answer, and until someone comes back it cannot decrypt a single message.
  //
  // THE FALLBACK PAIR IS HERE ON PURPOSE AND IS NOT ROUTINE. `REDIS_EMPTY` says the routing cache
  // answered nothing for a group that has members, and `DB_FALLBACK` is the repair that follows.
  // Reaching either means the primary path failed, so they are reported every time rather than
  // filed away as a path - neither appeared in the window that prompted these rules, and both are
  // classified from the source rather than from a sighting.
  //
  // `Malformed group member entry=` IS DELIBERATELY LEFT UNCLASSIFIED. A member key that does not
  // parse is corruption in the routing set itself, and `unexplained` - which breaks `clean` - is
  // precisely where a run should stop on it.
  /\[WELCOME_REQ\]\[welcome-req-[0-9a-f]+\] (FORWARDED|NO_PEER_ONLINE|REDIS_EMPTY|DB_FALLBACK)/,
  // A MEMBERSHIP BEING DESTROYED, and the two counts that say what the removal actually reached.
  // Unlike the dismissal no-ops in BENIGN, this is never a by-product of another path: somebody
  // asked for a person to be taken out of a group. Both counts at zero is not a quiet success
  // either - it is a removal that found nothing to remove - so the whole shape is reported and no
  // part of it is pinned.
  /\[MembersController\] \[REMOVE_MEMBER\] group=\S+ user=\S+ redisRemoved=\d+ deviceMembershipsDeleted=\d+/,
  // THE MOMENT A PERSON BECOMES A MEMBER, the only line in the invite family that changes who can
  // read a group. `devices=` counts the devices brought in with them, and zero is the shape worth
  // waiting for: a join that admitted nobody.
  /\[InvitationsController\] \[GROUP_INVITE\] accepted group=\S+ user=\S+ devices=\d+/,
  // A KEY-DISTRIBUTION GROUP COMING INTO EXISTENCE, once per community or salon by construction.
  // `notable` rather than `benign` for the reason every line in this list is: a check that creates a
  // community produces exactly one and it is narration, while a check that creates NONE and prints
  // this has had a scope built under it, which is the finding. Its siblings - `published`,
  // `group-info`, `deleted` - are already here; this was the one spelling with no rule at all, and
  // it sat in `unexplained` through all six COMM-18 runs.
  /\[InternalController\] \[DISTRIBUTION_GROUP\] created scope=(?:workspace|channel):\S+ group=\S+/,
  // A DEVICE REFUSED ADDRESSABILITY - the opposite outcome to the BENIGN line it shares a tag with.
  // It carries `reason=`, and it means a device that believes it joined will not be routed to.
  /\[MessagingService\] \[MEMBERSHIP_ACTIVE\] REFUSED group=\S+ device=\S+ reason=/,
  // A GROUP BEING RENAMED - rare, deliberate, and visible to every member at once. Cheap to report,
  // and the kind of thing a reader asking what changed under their run wants named rather than
  // inferred. The new name is user content and is logged in full; `logs/` is gitignored, which is
  // as far as it travels.
  /\[GroupsController\] \[RENAME_GROUP\] group=\S+ newName=/,
  // A PRIVATE SALON'S KEY GROUP APPEARING AND GOING AWAY. COMM-24 is the row that drives the second
  // one on purpose - private becomes public, so the group that carried the salon's keys has no
  // reason to exist - and both lines went `unexplained` on its window of 2026-08-26 for want of a
  // rule. NOTABLE and not benign: outside that transition, a salon losing its key group is one of
  // the largest things that can happen to it quietly, and it must never be a line a reader skips.
  //
  // `reason=made_public` IS PINNED. It is the only reason a caller writes here today, so a retirement
  // for any OTHER reason is a sentence this rig has never seen and stays unexplained under its own
  // name rather than arriving pre-forgiven.
  /\[ChannelService\] \[CHANNEL_GRAINE\] group ready channel=\S+ group=\S+/,
  /\[ChannelService\] \[CHANNEL_GRAINE\] group retired channel=\S+ group=\S+ reason=made_public/,
  // THE ENTITLEMENT A KEY GROUP'S GATE ASKS FOR, said once per person and scope
  // (`internal-distribution-entitlement.controller.ts`: logged when the decision CHANGES, never per
  // read). Read on every community and salon of alpha.5's RM rows (2026-10-26). Only a FIRST verdict
  // of `true` is ordinary: a `false`, or a flip in either direction (`(was ...)`, which names its
  // cause), is a membership decision and stays the finding.
  /\[InternalDistributionEntitlementController\] \[DISTRIBUTION_GROUP\] entitlement (?:workspace|channel)=[0-9a-f-]{36} user=[0-9a-f]{8} entitled=true \(first evaluation\)$/,
  // A ROLE'S PERMISSION EDITED, then its holders told (`channel.service.ts` `setRolePermission`,
  // `announceRolePermissions`) - RM-6's gesture, one line each per edit. `REFUSED revoke ...` and
  // `permissions saved but holders not told` are the other branches and stay dirt.
  /\[ChannelService\] \[ROLE\] (?:granted|revoked) [a-z.]+ role=[0-9a-f-]{36} by=[0-9a-f]{8} perms=\d+$/,
  /\[ChannelService\] \[ROLE\] standing announced role=[0-9a-f-]{36} holders=\d+ verdicts=\d+$/,
  // THE ACCESS CHANGE ITSELF, the product half of the same transition. Deliberate, rare, and visible
  // to everyone in the salon at once - which is the definition this file uses for notable rather than
  // benign. Both spellings appear, one per side of the write: the grant that opened it and the policy
  // it settled on.
  /\[ChannelService\] \[CHANNEL\] access granted channel=\S+ private=(?:true|false) announced=\d+/,
  /\[ChannelService\] \[CHANNEL\] access updated channel=\S+ private=(?:true|false) writePolicy=\S+ audience=\d+ mayWrite=\d+/,
  // THE SALON GOING AWAY, and NOTABLE for the same reason its key group's retirement is: it happens
  // to everyone in it at once and cannot be undone. It reached `unexplained` on NOTIF-18's window
  // of 2026-09-21, where `cleanup.mjs` sweeping the salon it had just created is exactly what the
  // line said - a rule this file had simply never met, since no row had deleted a channel before.
  // Filing it BENIGN because a teardown produces it would be the mistake: the same sentence from a
  // run that deleted nothing is a salon a test destroyed by accident, and it must not read as
  // routine on the way past. `audience=` is pinned because it says how many people just lost it.
  /\[ChannelService\] \[CHANNEL\] delete channel=\S+ workspace=\S+ private=(?:true|false) group=\S+ by=\S+ audience=\d+/,
  // A send deliberately not persisted because its recipient is offline and its payload would go
  // stale before they returned - the rendezvous TTL. Correct by design, never routine.
  /TRANSPORT_SKIPPED_OFFLINE/,
  // A push that did not reach someone it was meant to reach. `type=\S+ ` for the reason its EXPECTED
  // twin states: the field is always present, so without it this pattern matched NOTHING - between
  // the day `type=` was added and 2026-08-21, a failed push was unexplained rather than notable.
  /\[INTERNAL_PUSH\] type=\S+ user=\S+ sent=\d+ failed=[1-9]/,
  // AN INVITEE WITH NO REACHABLE DEVICE, the zero its EXPECTED twin above pins out. The membership
  // still lands; the key DM behind it has nowhere to go, so the invitee joins a community whose
  // history they cannot read. A reader who sees a direct invitation "work" and no messages arrive is
  // looking for exactly this line, and it must not be inferred from the absence of the other one.
  /\[INTERNAL_MLS_DEVICES\] user=\S+ count=0\b/,
  // THE THREE WAYS THE PER-DEVICE PUSH GOES WRONG, each sending its reader somewhere different.
  // `FCM failed` is the send refused. `deleted invalid token` is the server pruning a token the
  // provider called dead, which is worth seeing because it explains a silent device on the NEXT run.
  // `Firebase not initialized` is the whole capability absent, which would turn every push check in
  // the campaign into a vacuous pass. None gates on its own - a stale token is normal after a
  // reinstall - but a window holding one is not a window a reader should have to re-derive.
  /\[SOCIAL_PUSH\]\[social-push-[0-9a-f]+\] FCM failed user=/,
  /\[SOCIAL_PUSH\]\[social-push-[0-9a-f]+\] deleted invalid token user=/,
  /\[SOCIAL_PUSH\] Firebase not initialized/,
  // THE PUSH PATH, WHICH ONLY RUNS WHEN THE SOCKET DID NOT DO THE JOB. `PUSH_DEFERRED` says a frame
  // sat unACKed long enough to fall back to FCM, and `FCM sent` is that fallback leaving. Neither is
  // a defect - it is the outbox working - but both say a device was not keeping up, which is the
  // most useful thing a reader can learn from a window that otherwise looks idle.
  //
  // NARROWED TO THE TWO SENDING SHAPES ON PURPOSE. The first draft matched `[PUSH_SEND]` outright
  // and swallowed `No push token for user=`, which is deliberately BENIGN - a device that never
  // registered one is a fact about the device, not an event in this window. The self-test caught it,
  // which is what it is for: a rule that matches too much moves a real signal into a bucket that
  // does not break `clean`.
  //
  // AND THE TWO RULES BELOW ARE KEYED DIFFERENTLY ON PURPOSE, because the two log sites have a
  // different number of callers - which is the only thing that decides how wide a trace-id key may
  // be. `PUSH_DEFERRED` (`messaging.service.ts:546`) is reached from `scheduleDeferredPush`, whose
  // sole caller is the `send` path, so `send-` IS its site's shape and widening it would forgive a
  // caller that cannot exist. `FCM sent` (`:490`) is `sendFcmForQueued`, reached by FOUR callers -
  // `send`, `send-…-def`, `welcome-send`, `reactivate` - so a key naming one of them makes the SAME
  // push read notable from one entry point and unexplained from another. It did: GRP's window of
  // 2026-08-25 stopped a 5-pass run at pass 1 on thirteen lines, eleven of them `welcome-send-` and
  // one `reactivate-`, every one of them a push that left correctly. The BENIGN twin above had
  // already been widened for this exact reason and this rule was missed in that edit.
  /\[PUSH_DEFERRED\]\[send-/,
  /\[PUSH_SEND\]\[[\w-]+-[0-9a-f]+(?:-def)?\] FCM sent /,
  // A COMMIT ADMITTING NEWCOMERS, and the sends that queue them before they have joined (user,
  // 2026-09-28). Notable for the reason `FCM sent` is: nothing failed, but a reader following a
  // device added while dead wants to see it become a recipient, at which epoch, and of which frame.
  // Their refusal twin, `ADMIT_REFUSED`, is a `warn` and is deliberately not matched here.
  /\[COMMIT\]\[commit-[0-9a-f]+\] ADMITS group=\S+ atEpoch=\d+ devices=\S+$/,
  /\[SEND\]\[send-[0-9a-f]+\] PENDING_ADMITTED group=\S+ frameEpoch=\d+ devices=\S+$/,
  // AN INVITEE ENROLLED BY THE COMMIT THAT ADDS IT (#2419, `messaging.service.ts`): one line per
  // newcomer, in the accept transaction. Met unexplained on FLOOR-2's first alpha.4 PASS (2026-10-25).
  // `decidedBy=invitation` only (#2505): the Add says when it was decided. `decidedBy=base_epoch` is
  // an Add ordered by its base epoch alone - an older client - and stays unmatched. So do the
  // refusals (`NOT_ENROLLED`, a different sentence).
  /\[ADD_MEMBER\]\[commit-[0-9a-f]+\] ENROLLED by commit group=\S+ user=[0-9a-f]{8} committer=[0-9a-f]{8} decidedBy=invitation$/,
  // ...AND THE ADMISSION A KEY GROUP'S COMMIT ASKED FOR, per scope (a salon or a community): how many
  // people it named and how many the scope entitles. One per commit, met on RM-4 (2026-10-25).
  /\[COMMIT\]\[commit-[0-9a-f]+\] ADMITS_ASKED group=\S+ (?:channel|workspace)=\S+ people=\d+ entitled=\d+$/,
  // A REMOVAL'S COMMIT QUEUED TO THE DEVICES IT REMOVES, and AN ADDRESSED HISTORY ANSWER NARROWED TO
  // ITS READER (1.4.x, `messaging.service.ts`). Both are `log` narration of a mechanism doing its job,
  // met unexplained on the first CC-3 draw of 2026-10-25 - notable because a reader following a
  // Remove or a newcomer's history wants to see who the server reached. Anchored to the end so a
  // reworded line is read again rather than forgiven.
  /\[COMMIT\]\[commit-[0-9a-f]+\] PARTING group=[0-9a-f]{8} removes=\d+ - commit also queued to \d+ removed device\(s\)(?:: \S+)?$/,
  /\[SEND\]\[[\w-]+-[0-9a-f]+\] ADDRESSED group=\S+ matched=\d+ of \d+ addressed, \d+ member device\(s\) not addressed: \d+$/,
  /\[SEND\]\[[\w-]+-[0-9a-f]+\] ADDRESSED_CONVERSATION group=\S+ to=\S+ - every addressee declared [\w-]+$/,
  // AN INTERNET SCANNER LOOKING FOR SECRETS ON A PUBLIC HOST - reported, and never a gate.
  //
  // NOTABLE rather than BENIGN, unlike the crawler 404s above, because the answer to "was this site
  // scanned during the run" is worth reading even when the answer to "did it leak" is no. Measured
  // before the rule was written: 9 requests in 24 h of production, ONE burst, all `404`, nothing
  // served - so it gates nothing and hides nothing.
  //
  // WHAT MAKES IT SAFE IS THAT THE APPLICATION CANNOT OWN THESE SHAPES, not that they were the ones
  // seen. A SvelteKit route cannot begin with a dot, `static/` holds no hidden file and no `.js`,
  // and every script this app emits lives under `/_app/immutable/`, hashed.
  //
  // The three bundle guesses are spelt LITERALLY for the reason the sitemap rules are: a general
  // `[404] GET /*.js` would forgive `/service-worker.js`, which SvelteKit really would own if one
  // were ever added - and the bucket that would catch that must not be the bucket that hides it.
  /^\[404\] (GET|HEAD) \/(\.[\w.-]+(\/[\w./-]*)?|(service-account|credentials)\.json|app\.js|bundle\.js|static\/js\/main\.js)$/,
  // THE SAME SCANNER FAMILY, PROBING FOR A CMS THIS SITE DOES NOT RUN - one sweep, 11 paths, four
  // stacks. Measured during the TYPE run of 2026-08-16, every one of them `404`:
  //
  //     Joomla     /administrator/, /administrator/manifests/files/joomla.xml,
  //                /language/en-GB/en-GB.xml, /media/system/js/core.js
  //     WordPress  /wp-login.php, /wp-admin/, /wp-includes/js/wp-emoji.js
  //     Laravel    /_ignition/health-check          (the CVE-2021-3129 RCE probe)
  //     Next.js    /_next/static/, /_next/webpack-hmr
  //     control    /zzx9q7_not_exist_8123x/         (a random path, to fingerprint the 404 itself)
  //
  // NOTABLE for its neighbour's reason: "was this host scanned during the run" is worth reading even
  // when "did anything answer" is no. And the answer must keep being checked - the rule is written
  // so a NON-404 on any of these paths does NOT match it and lands in `unexplained`, which is where
  // a Joomla admin panel answering 200 on a SvelteKit host belongs.
  //
  // KEYED ON THE STACK, NOT ON THE ELEVEN PATHS SEEN. Spelling them out one by one is what the
  // sitemap rules do, and it is right there because those are stable conventions; a scanner's path
  // list is not, so the next sweep would land in `unexplained` and every run would need the same
  // triage again. This is safe for the reason the secret-scan rule is safe: the application CANNOT
  // own these prefixes. Canari is SvelteKit - it has no `/wp-*`, no `/administrator/`, no
  // `/_next/` (that is Next.js; SvelteKit's is `/_app/`), and no `/_ignition/`.
  //
  // THE CONTROL PATH IS DELIBERATELY LEFT OUT. `/zzx9q7_not_exist_8123x/` is random by construction,
  // so no rule can name it - and it should not be named: a 404 on an unrecognised path is precisely
  // what `unexplained` is for, and this file's own sitemap rules say why a blanket `[404] GET` may
  // never exist. Ten of the eleven are classified; the eleventh costs one glance and keeps the
  // bucket honest.
  /^\[404\] (GET|HEAD) \/(wp-[\w./-]*|administrator(\/[\w./-]*)?|_next\/[\w./-]*|_ignition\/[\w./-]*|geoserver(\/[\w./-]*)?|media\/system\/[\w./-]*|language\/[\w-]+\/[\w.-]+)$/,
  // A SIXTH STACK IN THE SAME FAMILY, added 2026-08-25 after `/geoserver/web/` and `/geoserver/wfs`
  // came back 404 inside a COMM window: GeoServer, probed for its well-known unauthenticated RCEs.
  // Keyed on the prefix like its five neighbours, and safe for their reason - Canari is SvelteKit and
  // owns no `/geoserver`.
  //
  // `/api/v1/version`, from the same window, is SPELT LITERALLY instead, and the difference matters.
  // `/api/` IS a namespace this application owns, so a rule shaped like the ones above would forgive
  // a real route of ours answering 404 - which is a defect and belongs in `unexplained`. What the
  // scanner is fingerprinting is a Docker/Kubernetes/Prometheus-style version endpoint; this app has
  // no versioned API prefix at all, and the day it grows one, this pin is the line that has to be
  // re-read rather than the bucket that hides it.
  /^\[404\] (GET|HEAD) \/api\/v1\/version$/,
  // A SERVICE STARTING INSIDE THE WINDOW - which means the window straddles a deploy, and every
  // client-side disconnection in it has an explanation that is not the application's fault. Never
  // benign: a run that does not know it was redeployed under itself will attribute the fallout to
  // whatever it was measuring. Found exactly that way on 2026-08-14 at 12:45:20Z.
  /^Listening on http/,
  /Nest application successfully started/,
  // THE SAME EVENT IN A SECOND SHAPE, and it reached `unexplained` for it. media-service prints its
  // own banner - `[media-service] Listening on :3011` - which the rule above cannot match: that one
  // is anchored at `Listening on http`, and this one leads with the service name and gives a bare
  // port. Seen on 2026-08-27 querying a window that straddled a deploy, exactly as the core-service
  // boot lines below were seen on 2026-08-24. A boot banner belongs with the other boot banners:
  // left out, it is the one service whose restart under a check does not announce itself.
  /^\[[a-z-]+-service\] Listening on :\d+$/,
  // THE SAME BOOT, THREE LINES FURTHER DOWN - core-service stating what it came up WITH. They reached
  // `unexplained` on 2026-08-24 because DEL-2's window opened seconds after the v0.14.4 deploy, while
  // `Nest application successfully started` beside them was already classified.
  //
  // NOTABLE, AND WITH THE VALUE PINNED TO WHAT WAS READ - which is the whole point and the reason
  // these are not `(yes|no)`. `Lydia configured: no` is LITERALLY the line that changes the day
  // WP-LYDIA-1 lands. A rule spanning both values would forgive the flip along with the boot and
  // delete the only evidence the event ever produces; pinned, the flip lands in `unexplained` where
  // a configuration change belongs. The homologation URL is pinned for the same
  // reason - moving to Lydia's production endpoint is an event, not noise.
  /\[LydiaPaymentProvider\] Lydia configured: no \(https:\/\/homologation\.lydia-app\.com\)$/,
  // No value to pin: an extension check either reports ready or the service does not start. Its
  // ABSENCE is the finding, and an absence cannot be classified - which is what the boot banner above
  // is for.
  /\[UsersService\] unaccent \+ pg_trgm extensions ready$/,
  // A CHANNEL MESSAGE BEING DESTROYED, WHICH IS THE ONE DELETE IN THE PRODUCT WITH NO TOMBSTONE. A
  // DM delete leaves a row on every device; `ChannelService.deleteChannelMessage` removes the row
  // itself, and the server is the only authority that ever saw it. So this line is the sole surviving
  // record that a specific message ceased to exist, and whether the deleter was its author or a
  // moderator acting on someone else is carried in the same line - which is exactly why the
  // `(moderation)` variant is matched here rather than collapsed into the plain one.
  //
  // It reached `unexplained` on all five passes of MUT's x5 (2026-08-22) because MUT-8 and MUT-9 are
  // the checks that produce it: they are the only rows in the campaign that hard-delete a channel
  // message, and neither had ever run in a window anybody classified. NOTABLE and not BENIGN on
  // purpose: a deletion crossing an observation window is never noise, and a window carrying more of
  // these than the checks in it asked for is the shape a real incident would take.
  // A COMMUNITY COMING INTO EXISTENCE, which is the one line that explains an estate. Everything the
  // campaign later has to sweep - salons, distribution groups, the row each member keeps - descends
  // from here, so a window holding more creations than the checks in it asked for is the shape a
  // debris problem takes, and a window holding none is a phase that never armed.
  //
  // `(requested="...")` IS PART OF THE SHAPE RATHER THAN NOISE: it differs from `slug=` exactly when
  // the slug collided and the service disambiguated, which is a fact about the estate and reads at a
  // glance. `[^"]*` and not `\S+`, because a community name legitimately contains spaces.
  /\[ChannelService\] \[WORKSPACE\] create name="[^"]*" slug="[^"]*" \(requested="[^"]*"\) by=\S+$/,
  // AN INVITE IS A GRANT, AND `replaced=N` SAYS WHAT IT REVOKED. Both lines are membership events -
  // the same reason `[GROUP_INVITE] accepted` is notable while its `created` twin's preview is not -
  // and `accepted` is the moment a second person can read a community's traffic at all.
  //
  // `expiresAt=` and `maxUses=` are matched loosely on purpose: the campaign creates unlimited
  // never-expiring invites, but an invite with a limit is not a different event, and a rule that
  // pinned this run's shape would file the next one as unexplained for being ordinary.
  /\[ChannelService\] \[INVITE\] created workspace=\S+ by=\S+ expiresAt=\S+ maxUses=\S+ replaced=\d+$/,
  // `voucher=` since the admission proof (1.4.x): whether the link carried one. Spelt as the product
  // spells it today, so the older shape - only a stale bundle prints it - stays unexplained.
  /\[ChannelService\] \[INVITE\] accepted workspace=\S+ user=\S+ voucher=(?:yes|no)$/,
  // A COMMUNITY'S AUTHORITY BEING SET: its creator's standing at creation, and a role granted to a
  // member. One line per event, met unexplained on RM-4's first alpha.4 run (2026-10-25). The role's
  // `but not announced` twin is a failure and stays unmatched.
  /\[ChannelService\] \[WORKSPACE\] creator standing workspace=\S+ manage=(?:true|false) moderate=(?:true|false) manageChannels=(?:true|false)$/,
  /\[ChannelService\] \[WORKSPACE\] role set workspace=\S+ target=[0-9a-f]{8} role="[^"]+" by=[0-9a-f]{8}$/,
  // A DEPARTURE'S FIRST EVICTION, naming the departure it begins (RM-4b, 2026-10-25): one per person
  // leaving a scope. Its unnamed twin (`first eviction named NO departure`) is a warn and unmatched.
  /\[ChannelService\] \[KEY_DISTRIBUTION\] key distribution cut scope=(?:channel|workspace):\S+ user=[0-9a-f]{8} reason=\S+ memberships=\d+ routes=\d+ queued=\d+ departure=\d+$/,
  // A POLL BEING ENDED, which is destructive in the small: it forces the deadline, unpins the
  // message and makes every further vote a 403. Its `created` and `vote` siblings are BENIGN because
  // they are content; this one is an authority acting on somebody else's message - `closePoll` takes
  // the author OR `channel.moderate` - and it is the event COMM-15 exists to observe.
  /\[ChannelService\] \[POLL\] closed channel=\S+ message=\S+ by=\S+$/,
  // A WHOLE COMMUNITY BEING DESTROYED, for every member at once, and the two lines are one act: the
  // `hard delete` states what went with it, the `delete` states who asked and how many people lost a
  // room. Notable for the reason the message deletion below is - the server is the only authority
  // that saw the ciphertexts, so these lines are the sole surviving record - and doubly so because
  // the campaign's own sweep produces them: a window carrying more than its checks asked for is a
  // sweep that reached something it should not have.
  //
  // THE FOUR REASONS ARE PINNED, and that is the point. `hardDeleteWorkspace` has exactly four
  // callers - an admin deleting it, the last member leaving, the last member being kicked, and an
  // account deletion emptying it - so a fifth spelling means a new caller nobody has classified, and
  // `unexplained` is where that belongs. A rule spanning `reason=\S+` would forgive it silently.
  /\[ChannelService\] \[WORKSPACE\] hard delete workspace=\S+ channels=\d+ privateGroups=\d+ reason=(admin_deleted|last_member_left|last_member_kicked|account_deletion_left_no_members)$/,
  /\[ChannelService\] \[WORKSPACE\] delete workspace=\S+ slug="[^"]*" by=\S+ members=\d+$/,
  /\[ChannelService\] \[CHANNEL\] message deleted channel=\S+ message=\S+ by=\S+( \(moderation\))?$/,

  // A MANAGER READING THE SETTINGS OF A PRIVATE SALON THEY ARE NOT ON THE ALLOWLIST OF. Notable and
  // not benign because it is a RECOVERY, and a fallback is a signal whose RATE has to be measurable
  // against the population: it exists so a salon flipped private with an empty allowlist can be
  // repaired from the panel, and a run where it appears often means salons keep arriving in that
  // state. `readable` managers never emit it, so one line per repair is the expected shape.
  //
  // COMM-23 is the check that produces it - it flips a public salon private, which is exactly the
  // gesture that submits the panel's empty allowlist.
  /\[ChannelService\] \[CHANNEL_ACCESS\] settings served to manager \S+ outside the allowlist of \S+$/,

  // THE HOURLY SWEEP OF INVITATION-LINK ASKS (#2358), whatever row is running: it expires asks no
  // member answered in 14 days and says how each ended. Narration of a cron, never a row's doing -
  // reported so a window that withdrew somebody's ask shows it.
  /\[AppController\] \[CRON\] cleanupStalePendingInvitations: \d+ invitation-link ask\(s\) awaiting a member - \{.*\}$/,
  // THE COMMUNITY REMOVAL LOCK (#2284), taken by every removal and every access rewrite, and its
  // answer for a target who is no member. Bookkeeping of a serialisation; the REFUSAL it can lead to
  // is a row-expected line (`ROW_RULES`), this is not.
  /\[ChannelService\] \[WORKSPACE\] removal lock held workspace=\S+$/,
  /\[ChannelService\] \[WORKSPACE\] removal of a non-member, nothing to compare workspace=\S+ target=\S+$/,
];

/** The server asserting a loss or a failure it could not handle. These break `clean` on their own. */
const SEVERE = [
  /\bpanic(ked)?\b/i,
  /unhandled (rejection|exception)/i,
  /FATAL/,
  /failed to (deliver|persist|publish)/i,
  // A SESSION DESTROYED BECAUSE A REFRESH TOKEN WAS PRESENTED TWICE OUTSIDE THE GRACE WINDOW.
  //
  // Named here rather than left in `unexplained` because the two causes call for opposite responses
  // and the line cannot tell them apart on its own: a cookie really is in two places (the revocation
  // is correct and the incident is a security one), or the grace window is simply too short for a
  // client that refreshed twice slightly too far apart (the revocation is collateral and the user was
  // logged out for nothing). Either way a user lost their session, which is never routine - and the
  // discriminator is whether the benign `Concurrent refresh accepted` line above appears for the same
  // `sid` in the surrounding minutes.
  /\[AuthSessionsService\] Refresh token replay detected sid=/,
];

/**
 * LINES THAT ARE EXPECTED IN ONE ROW AND DIRT IN EVERY OTHER (R6 of the 1.4.1 campaign, 2026-10-24).
 *
 * The four buckets above judge a line by itself. The mechanisms `1.4.1` added cannot be judged that
 * way: a `[COMMIT] DUPLICATE` is the settlement doing its job in DUP-1, where a lost answer was ARMED,
 * and a defect in FLOOR-1, where nothing should ever have been resubmitted. Before this list the broad
 * `epoch|re-?add|revoke` NOTABLE rule took most of them everywhere, and the rest landed in `warnings`,
 * which never gates - so a removal-bound refusal in a DM row would have read as a clean window. The
 * plan's rule (`cross-client-campaign-1-4-1.md` section 3, R6): each line is EXPECTED for the row
 * that provokes it, and DIRT everywhere else.
 *
 * HOW A LINE IS JUDGED, by {@link rowVerdict}:
 *
 * - `tag` says the line belongs to a family. A family line that matches NONE of its family's
 *   `shape`s is dirt in every row: the server said something this list has not read - a new outcome,
 *   or a throttled line whose `repeat=` is not 1, 10, 100... (the throttle of #2358 is broken, and
 *   one line per retry is exactly what it exists to prevent).
 * - A shape names its `rows`: an exact id (`ADM-5`) or a family (`DUP-*`). The line is `expected` in
 *   those rows and `outOfRow` - which breaks `clean` - in any other row, AND when no row was named:
 *   a window nobody attributed must not forgive anything.
 * - `rows: []` is a line no row may produce: `[UNINVITED_ENTRY] kind=` is a person in a conversation
 *   nobody admitted, and ADM-7's `PASS` is that its count stays zero.
 * - An ERROR-level or SEVERE line is never judged here - it gates as it always did. That is why
 *   `[ADMISSION]` (an ERROR) and `[ASK_EXPIRY] not withdrawn` have no entry: no row may expect them.
 *
 * EVERY FORMAT IS COPIED FROM THE MERGED SERVER SOURCE, never written from a description: #2358
 * (`group-membership.ts` `refuseAwaitingSeat`, `messaging.service.ts`, `members.controller.ts`,
 * `messaging.controller.ts`, `calls.service.ts`), #2287 (`push.controller.ts`), #2269
 * (`messaging.service.ts`), #2284 and #2258 (`social-service` `channel.service.ts`). #2329 added no
 * server line - its warm-process staging is logged by the PHONE (`[BG_WELCOME]`/`[BG_STATE]` in
 * Rust), which the logcat window reads, and its server face is #2287's `[BG_WELCOME]` route below.
 */
/**
 * Whether a `[DEVICE_MEMBERSHIPS]` line is a device part-way through being seated: every status
 * `active` or an untouched `pending(welcome=false,adding=false)`, at least one of each, `count` the
 * number of statuses and `stranded` the number still pending (see the `ROW_RULES` entry using it).
 *
 * @param {string} line
 */
export function mintedDeviceSeating(line) {
  const m =
    /\[DEVICE_MEMBERSHIPS\] user=\S+ device=\S+ count=(\d+) stranded=(\d+) statuses=(\S+)$/.exec(
      line
    );
  if (!m) return false;
  const statuses = [
    ...m[3].matchAll(/([0-9a-f]{8}):(active|pending\(welcome=false,adding=false\)),?/g),
  ];
  if (statuses.map((s) => s[0]).join('') !== m[3]) return false;
  const pending = statuses.filter((s) => s[2] !== 'active').length;
  return (
    statuses.length === Number(m[1]) &&
    pending === Number(m[2]) &&
    pending > 0 &&
    pending < statuses.length
  );
}

const ADM_JOIN = ['ADM-1', 'ADM-2', 'ADM-3', 'ADM-4', 'ADM-5', 'ADM-6', 'ADM-9', 'ADM-10'];
const THROTTLED = String.raw`repeat=10*, said at 1, 10, 100\.\.\.`;
/** BIG-3 and its played variants (`BIG-3-noI1`): the row kicks an account and admits a newcomer. */
const BIG3 = ['BIG-3', 'BIG-3-*'];

const ROW_RULES = [
  // ── #2358: a new person joins a group only through a member ───────────────────────────────────
  // A waiting seat calling a member route: WARN, said at the 1st, 10th, 100th refusal per route,
  // group and person. Every join row has a joiner waiting; ADM-4 is the security row that calls
  // every route on purpose.
  {
    name: 'awaiting-seat refusal',
    tag: /\] REFUSED group=\S+ caller=.*awaiting_admission/,
    shape: new RegExp(
      String.raw`\[[A-Za-z_-]+\] REFUSED group=\S+ caller=[0-9a-f]{1,8}( target=[0-9a-f]{1,8})? - the caller's seat awaits a member's admission \(409 awaiting_admission, ${THROTTLED}\)$`
    ),
    rows: ADM_JOIN,
  },
  // The external-join base withheld from a waiting seat. A CURRENT client is told before it asks
  // (`device-memberships`), so only the OLD joiner of ADM-5 meets it on its own - but every waiting
  // row asks it ITSELF, from the joiner's page (`archive/admit.mjs` `baseAs` in `followAndWait`), to
  // assert the 409, so the line is the row's own in each of them (ADM-1 and ADM-3, alpha.4). Only the
  // rows that call `baseAs`, then: ADM-6's joiner is a NEW client that is told first and never asks.
  {
    name: 'external-join base withheld',
    tag: /\[GROUP_INFO\] .*base withheld/,
    shape: new RegExp(
      String.raw`\[GROUP_INFO\] group=\S+ user=\S+ awaits a member's admission - base withheld \(${THROTTLED}\)$`
    ),
    rows: ['ADM-1', 'ADM-2', 'ADM-3', 'ADM-4', 'ADM-5', 'ADM-9', 'ADM-10'],
  },
  // A waiting seat's ask relayed to a member (the ordinary START has no `ask=` and stays BENIGN).
  {
    name: 'waiting ask relayed',
    tag: /\[WELCOME_REQ\]\[[^\]]+\] START .* ask=/,
    shape: new RegExp(
      String.raw`\[WELCOME_REQ\]\[welcome-req-[0-9a-f]+\] START group=\S+ requester=\S+ members=\d+ ask=awaiting-member repeat=10* \(said at 1, 10, 100\.\.\.\)$`
    ),
    rows: ADM_JOIN,
  },
  // A member's Decline, and its four answers (`AwaitingSeatWithdrawal`).
  // A Decline of a WAITING seat answers `withdrawn`, and every declining row but ADM-3 declines one:
  // ADM-2 and ADM-9 the ask itself, ADM-4 its closing Decline (`archive/admit.mjs`), ADM-10 while the
  // Add is held. Any other answer in them is the finding.
  {
    name: 'decline answered',
    tag: /\[JOIN_DECLINE\]/,
    shape: /\[JOIN_DECLINE\] group=\S+ caller=\S+ target=\S+ outcome=withdrawn$/,
    rows: ['ADM-2', 'ADM-4', 'ADM-9', 'ADM-10'],
  },
  // ADM-3 RACES the Decline against an Add, so either may land first: `already-admitted` is the Add
  // winning. `not-awaiting` and `gone` are answers no row plays, and stay dirt everywhere.
  {
    name: 'decline answered in a race',
    tag: /\[JOIN_DECLINE\]/,
    shape: /\[JOIN_DECLINE\] group=\S+ caller=\S+ target=\S+ outcome=(withdrawn|already-admitted)$/,
    rows: ['ADM-3'],
  },
  // THE ASK TOLD TO THE MEMBERS AND ITS SETTLEMENT (`join-ask-announce.ts`): every waiting row
  // raises one and settles it. `NOT announced` and a throw past the guard are other spellings and
  // stay dirt; `devices=` counts the member devices reached and is not judged here.
  {
    name: 'join ask announced or settled',
    tag: /\[JOIN_ASK\] (ANNOUNCED|SETTLED) /,
    shape:
      /\[JOIN_ASK\] (ANNOUNCED group=\S+ asker=[0-9a-f]+ ask=[0-9a-f]{1,8}|SETTLED group=\S+ asker=[0-9a-f]+ ask=[0-9a-f]{1,8} outcome=(admitted|declined|expired|withdrawn)) devices=\d+$/,
    rows: ADM_JOIN,
  },
  // ADM-4's two call probes, the row's own (`memberRoutes`: `call initiate`, `call ring` with the
  // fixed id `adm4-probe`); the 409 they meet is the assertion.
  // `initiateCall` IS EVERY CALL'S FIRST LINE, not ADM-4's alone: the CALL-WEB rows place real calls
  // (the first reading filed it out of row, 2026-10-26). Its ring probe stays ADM-4's own.
  {
    name: 'a call initiated',
    tag: /\[calls\] initiateCall /,
    shape: /\[calls\] initiateCall user=\S+ group=\S+$/,
    rows: ['ADM-4', 'CALL-WEB-*'],
  },
  {
    name: 'ADM-4 ring probe',
    tag: /\[ring\] ringGroup caller=\S+ group=\S+ call=adm4-probe$/,
    shape: /\[ring\] ringGroup caller=\S+ group=\S+ call=adm4-probe$/,
    rows: ['ADM-4'],
  },
  // ── a real call, CALL-WEB-1..8 (`callrows.mjs`) ─────────────────────────────────────────────────
  // chat-delivery's half (`calls.service.ts`, `calls.controller.ts`): the invite, and the ICE servers
  // each seat asks for. Copied from the first reading (2026-10-26, `1.4.1-alpha.6`).
  {
    name: 'call invite and ICE servers',
    tag: /\[CallsService\] \[call\] invite |\[ICE\] (ice-servers request|getIceServers|Requesting Cloudflare TURN credentials|Cloudflare returned)/,
    shape:
      /\[CallsService\] \[call\] invite room=[0-9a-f-]{36} user=[0-9a-f]{64} group=[0-9a-f-]{36}$|\[CallsController\] \[ICE\] ice-servers request user=[0-9a-f]{64} group=[0-9a-f-]{36} call=[0-9a-f-]{36}$|\[CallsService\] \[ICE\] getIceServers user=[0-9a-f]{64} group=[0-9a-f-]{36} call=[0-9a-f-]{36}$|\[CallsService\] \[ICE\] Requesting Cloudflare TURN credentials \(ttl=\d+\)$|\[CallsService\] \[ICE\] Cloudflare returned \d+ ICE server\(s\)$/,
    rows: ['CALL-WEB-*'],
  },
  // THE RING AND THE ROOM TOKEN (`calls.service.ts`): each one's entry line and its decision, which
  // the project's logging standard requires (CLAUDE.md, CODING STANDARDS: entry, decisions, error
  // branches). `rang=R/N` is forgiven only when R equals N - every device holding a token was handed
  // the ring; a ring that reached fewer than it tried is a finding and stays dirt.
  {
    name: 'call ring, presence and room token',
    tag: /\[CallsService\] \[(ring|calls|call)\] (ringGroup|call=|presence active|requestRoomToken|join-token)/,
    shape:
      /\[CallsService\] \[ring\] ringGroup caller=[0-9a-f]{64} group=[0-9a-f-]{36} call=[0-9a-f-]{36}$|\[CallsService\] \[ring\] call=[0-9a-f-]{36} group=[0-9a-f-]{36} rang=(\d+)\/\1 devices$|\[CallsService\] \[calls\] presence active user=[0-9a-f]{64} device=\S+ call=[0-9a-f-]{36}$|\[CallsService\] \[calls\] requestRoomToken user=[0-9a-f]{64} group=[0-9a-f-]{36} room=[0-9a-f-]{36}$|\[CallsService\] \[call\] join-token room=[0-9a-f-]{36} user=[0-9a-f]{64} group=[0-9a-f-]{36}$/,
    rows: ['CALL-WEB-*'],
  },
  // THE RING'S END AND THE PRESENCE CLEARED (`calls.service.ts` `endRing`, `reportCallPresence`;
  // first read on `1.5.1-alpha.1`, 2026-10-27). The `reason` is pinned per row to what its scenario
  // sends - an answered call `answered` then `ended`, a declined one `ended`, a cancelled or
  // unanswered one `cancelled`, the busy row its answered call (`answered`, then `ended` at the hang-up,
  // absent from the first reading's window, present in the second) and W5's busy one `cancelled` - so a ring
  // ended for another reason is read by the rule of a row it is not, and stays dirt. `notified=R/N`
  // is forgiven only when R equals N, as the ring's `rang=R/N` is.
  //
  // TWO LIMITS, stated. CALL-WEB-7's three reasons cannot be pinned per CALL: the server line carries
  // only the user's and the call's hashes, which the rule cannot tie to "W2's call" or "W5's" - so in
  // that row any of the three is forgiven for either call. CALL-WEB-3 (the callee hangs up) sends
  // what 1 and 2 send; CALL-WEB-8 (a reload) sends `answered` only - the reloaded page never hangs up,
  // so no `ended` comes (both read on `1.5.1-alpha.1`, 2026-10-28).
  ...[
    {
      name: 'call ring ended: answered, then hung up',
      reasons: 'answered|ended',
      rows: ['CALL-WEB-1', 'CALL-WEB-2', 'CALL-WEB-3'],
    },
    {
      name: 'call ring ended: answered, then the peer reloaded',
      reasons: 'answered',
      rows: ['CALL-WEB-8'],
    },
    { name: 'call ring ended: declined', reasons: 'ended', rows: ['CALL-WEB-4'] },
    {
      name: 'call ring ended: cancelled or unanswered',
      reasons: 'cancelled',
      rows: ['CALL-WEB-5', 'CALL-WEB-6'],
    },
    {
      name: 'call ring ended: one answered and hung up, one busy',
      reasons: 'answered|cancelled|ended',
      rows: ['CALL-WEB-7'],
    },
  ].map(({ name, reasons, rows }) => ({
    name,
    tag: /\[CallsService\] \[(ring\] (endRing|ring-end) |calls\] cleared presence )/,
    shape: new RegExp(
      [
        String.raw`\[CallsService\] \[ring\] endRing user=[0-9a-f]{64} group=[0-9a-f-]{36} call=[0-9a-f-]{36} reason=(${reasons})`,
        String.raw`\[CallsService\] \[ring\] ring-end call=[0-9a-f-]{36} notified=(\d+)\/\2`,
        String.raw`\[CallsService\] \[calls\] cleared presence for user=[0-9a-f]{64} device=\S+`,
      ]
        .map((s) => `${s}$`)
        .join('|')
    ),
    rows,
  })),
  // call-service's half (Rust, `call_service`): a signalling socket per seat, its p2p pairing and
  // relays, and its end. `disposition=client-close` is the only end forgiven: any other is a call
  // the service ended, which is a finding.
  {
    name: 'call signalling session',
    tag: /call_service: (Authenticated WebSocket upgrade for user |\[call\] )/,
    shape:
      /call_service: Authenticated WebSocket upgrade for user [0-9a-f]{64}$|call_service: \[call\] socket open peer=[0-9a-f]{64}:[0-9a-f-]{36}$|call_service: \[call\] session start room=[0-9a-f-]{36} peer=[0-9a-f]{64}:[0-9a-f-]{36} mode=p2p$|call_service: \[call\] p2p paired room=[0-9a-f-]{36} initiator=\S+ polite=\S+ resumed=(true|false)$|call_service: \[call\] p2p (offer|answer) relayed room=[0-9a-f-]{36} from=\S+ to=\S+$|call_service: \[call\] [0-9a-f]{64}:[0-9a-f-]{36} sent Close \((no payload|code=\d+ reason=)\)$|call_service: \[call\] session end room=[0-9a-f-]{36} peer=\S+ mode=p2p disposition=client-close duration_ms=\d+ paired_ms=(\d+|-) .*$|call_service: \[call\] p2p room [0-9a-f-]{36} removed - no peers remaining$/,
    rows: ['CALL-WEB-*'],
  },
  // ── a live broadcast (`liverows.mjs`): its start, its segments, its seats and its end ─────────
  // social-service's half (`lives.service.ts`, `live-seats.ts`, `live-segment-store.ts`,
  // `live-announcer.ts`). Forgiven only in a LIVE row. Every refusal (`start refused`, `segment ...
  // refused`, `out of order`, `FULL`) and every `max_duration` end stays dirt: a row that meets one
  // is a finding. `seat released (held=true)` or `(held=1)` only - the seat count's Lua release
  // (#2202) answers the number of seats it removed (read on LIVE-WEB-2, `1.5.1-alpha.8`): releasing a
  // seat never held (`held=false`, `held=0`) is not the path.
  {
    name: 'live start, segments, seats and end',
    // THE TAG NAMES THE STORE'S TWO PER-LIVE LINES ONLY: its `listing the live folders of the store`
    // is the retention tick's, BENIGN in every window, and a tag that claimed it turned it into
    // "a shape nobody has read" (LIVE-WEB-2, 2026-10-27). `[LIVE_GC] <live> deleted` is the end's
    // purge, and `<live> kept: N viewer(s) still seated` its wait for them; the sweep's other `[LIVE_GC]`
    // lines (kept for the next run, OPEN, orphan) stay outside this rule.
    tag: /\[(LivesService|LiveSeats|InternalLivesModeController|LiveAnnouncer)\] \[(LIVE|LIVE_SEAT|LIVE_ANNOUNCE)\] |\[HttpLiveSegmentStore\] \[LIVE\] (storing segment|purging the segments) |\[LivesService\] \[LIVE_GC\] [0-9a-f-]{36} (deleted|kept: [1-9]\d* viewer\(s\)) /,
    shape: new RegExp(
      [
        String.raw`\[LivesService\] \[LIVE\] start asked by [0-9a-f]{8}`,
        String.raw`\[LivesService\] \[LIVE\] [0-9a-f]{8} accepted the live rules v\d+`,
        String.raw`\[LivesService\] \[LIVE\] [0-9a-f-]{36} started by [0-9a-f]{8}`,
        String.raw`\[LivesService\] \[LIVE\] segment \d+ of [0-9a-f-]{36} reserved as [0-9a-f-]{36}`,
        String.raw`\[LivesService\] \[LIVE\] segment \d+ of [0-9a-f-]{36} stored \(\d+ B\)`,
        String.raw`\[LivesService\] \[LIVE\] [0-9a-f-]{36} (claimed for its announcement|already announced)`,
        String.raw`\[LivesService\] \[LIVE\] [0-9a-f-]{36} ended by its broadcaster`,
        String.raw`\[LiveSeats\] \[LIVE_SEAT\] [0-9a-f-]{36}: seat held, \d+ on this live, \d+\/\d+ seated`,
        String.raw`\[LiveSeats\] \[LIVE_SEAT\] [0-9a-f-]{36}: \d+ watching \(broadcaster's read\)`,
        String.raw`\[LiveSeats\] \[LIVE_SEAT\] [0-9a-f-]{36}: seat released \(held=(?:true|1)\)`,
        String.raw`\[LiveSeats\] \[LIVE_SEAT\] [0-9a-f-]{36}: ended, \d+ seat\(s\) given back`,
        String.raw`\[HttpLiveSegmentStore\] \[LIVE\] storing segment [0-9a-f-]{36} of live [0-9a-f-]{36} \(\d+ B\)`,
        String.raw`\[HttpLiveSegmentStore\] \[LIVE\] purging the segments of live [0-9a-f-]{36}`,
        String.raw`\[InternalLivesModeController\] \[LIVE\] lives_mode relayed to media-service: on`,
        // The WHOLE line: every shape here is anchored at its end, and the line has carried
        // ` titled=` after `followers=` since #3135, so the shape that stopped at `followers=\d+`
        // matched no announcement at all. An association's live prints `kind=association`.
        String.raw`\[LiveAnnouncer\] \[LIVE_ANNOUNCE\] [0-9a-f-]{36} by [0-9a-f]{8} kind=(?:member|association) followers=\d+ titled=(?:true|false)`,
        String.raw`\[LivesService\] \[LIVE_GC\] [0-9a-f-]{36} deleted \(\d+ segment object\(s\)\)`,
        // The end's purge WAITS for the viewers still seated (#2689, read on LIVE-WEB-2, `1.5.1-alpha.8`):
        // a viewer keeps the segments its last manifest named. One or more seated; zero is another sentence.
        String.raw`\[LivesService\] \[LIVE_GC\] [0-9a-f-]{36} kept: [1-9]\d* viewer\(s\) still seated, owed the segments their last manifest named`,
      ]
        .map((s) => `${s}$`)
        .join('|')
    ),
    rows: ['LIVE-*'],
  },
  // media-service's half: a segment written to the store, and served once to the edge cache.
  {
    name: 'live segment stored and served',
    // and the end's purge of the live's folder: `failed=0 remaining=0` IS THE ASSERTION, any other
    // count stays dirt.
    tag: /\[(LiveSegmentsService|MediaController)\] \[LIVE\] (storing live\/|segment )|\[LiveSegmentsService\] \[LIVE_GC\] live /,
    shape:
      /\[LiveSegmentsService\] \[LIVE\] storing live\/[0-9a-f-]{36}\/[0-9a-f-]{36} \(\d+ B\)$|\[MediaController\] \[LIVE\] segment [0-9a-f-]{36}\/[0-9a-f-]{36} served to the edge cache \(\d+ B\)$|\[LiveSegmentsService\] \[LIVE_GC\] live [0-9a-f-]{36}: deleted=\d+ failed=0 remaining=0$/,
    rows: ['LIVE-*'],
  },
  // A FRESHLY MINTED DEVICE'S FIRST MEMBERSHIP READ (`invitations.controller.ts`): every group its
  // owner is in is pending and nobody is adding it yet - the starting state of an enrolment, before
  // the owner's other devices seat it. The BENIGN `stranded=0` rule keeps its reason; this shape is
  // only the all-pending, nobody-adding answer. It is forgiven only in the rows that mint AND assert
  // the minted device seated, so a device that stays at this line fails its row:
  // - DEV-1 (`deviceAddedOwn` seatedMs);
  // - DEV-2 and DEV-3 (a premise: "never seated, nothing to revoke");
  // - DEV-4 (`raceEnrolOwn` seated);
  // - DEV-6 (`originalArrivalOwn` firstSeatedMs).
  // DEV-3's alpha.4 window holds two of these lines.
  {
    // `[0-9a-f]{8}` and never `\S+?` before each status: a lazy `\S+?` spans whole entries, so the
    // first spelling claimed a line holding `pending(welcome=true,...)` too (found 2026-10-26).
    name: 'a minted device before it is seated',
    tag: /\[DEVICE_MEMBERSHIPS\] user=\S+ device=\S+ count=(\d+) stranded=\1 statuses=([0-9a-f]{8}:pending\(welcome=false,adding=false\),?)+$/,
    shape:
      /\[DEVICE_MEMBERSHIPS\] user=\S+ device=\S+ count=(\d+) stranded=\1 statuses=([0-9a-f]{8}:pending\(welcome=false,adding=false\),?)+$/,
    rows: ['DEV-1', 'DEV-2', 'DEV-3', 'DEV-4', 'DEV-6'],
  },
  // ...and the SAME minted device while it is being seated (alpha.5 DEV-2, 2026-10-26): each external
  // join turns one `pending` into `active`, so its next read says `stranded=` one fewer. Claimed only
  // when the line is CONSISTENT - every status `active` or the untouched `pending(welcome=false,
  // adding=false)`, at least one of each, `count` the number of statuses and `stranded` the number
  // still pending. Any other mix (`adding=true`, a welcome queued, a count that disagrees) is not this
  // join and stays with the general classifier, where `stranded` not 0 is the finding.
  {
    name: 'a minted device being seated',
    tag: { test: mintedDeviceSeating },
    shape: { test: mintedDeviceSeating },
    rows: ['DEV-1', 'DEV-2', 'DEV-3', 'DEV-4', 'DEV-6'],
  },
  {
    name: 'decline refused to a non-member',
    tag: /\[JOIN_DECLINE\]/,
    shape:
      /\[JOIN_DECLINE\] REJECT group=\S+ caller=\S+ target=\S+ - not an admitted member, or their own ask$/,
    rows: ['ADM-4'],
  },
  // A member's Add (the commit's `admits`) or a stored Welcome lifting the flag.
  {
    name: 'admitted by a member',
    tag: /\] ADMITTED group=/,
    shape:
      /\[[A-Z_]+\]\[[^\]]+\] ADMITTED group=\S+ users=\d+ door=(admits|welcome) - a member's Add answered their invitation-link ask$/,
    rows: ['ADM-1', 'ADM-3', 'ADM-5', 'ADM-6', 'ADM-9'],
  },
  // ── #2505: A DECLINE HOLDS AGAINST AN ADD DECIDED BEFORE IT, AND THE GATE REFUSES THE COMMIT WHOLE ──
  // (`messaging.service.ts` `enrolAdmittedPeople`). One `NOT_ENROLLED` per refused person, then the
  // commit's own `REJECT admit_refused`, answered `200 {accepted: false, reason: 'admit_refused'}`;
  // nothing advanced. ADM-10 orders a held Add after a settled Decline and ASSERTS both lines; ADM-3
  // races the two and meets them whenever the Decline wins. ADM-6's v1.4.0 member re-adding a refused
  // person is refused the same way, once per connection (its Add carries no invitation generation,
  // hence `departed_and_undated`). `committer_not_on_roster` and `blocked` are refusals no row plays.
  {
    name: 'an Add refused whole at the gate: the person',
    tag: /\[ADD_MEMBER\]\[commit-[0-9a-f]+\] NOT_ENROLLED /,
    shape:
      /\[ADD_MEMBER\]\[commit-[0-9a-f]+\] NOT_ENROLLED group=\S+ user=[0-9a-f]{1,8} reason=(departed_since_decision decidedAtSeatGeneration=\d+ decidedBy=(invitation|base_epoch) seat=(awaiting|none)|departed_and_undated decidedBy=base_epoch seat=awaiting) committer=[0-9a-f]{1,8} - the commit is refused whole$/,
    rows: ['ADM-3', 'ADM-6', 'ADM-10'],
  },
  {
    name: 'an Add refused whole at the gate: the commit',
    tag: /\[COMMIT\]\[commit-[0-9a-f]+\] REJECT (admit_refused|committer_not_on_roster) /,
    shape:
      /\[COMMIT\]\[commit-[0-9a-f]+\] REJECT admit_refused group=\S+ baseEpoch=\d+ users=[0-9a-f]{1,8}(,[0-9a-f]{1,8})* - the commit would give them a leaf no seat holds; nothing advanced$/,
    rows: ['ADM-3', 'ADM-6', 'ADM-10'],
  },
  // The KEY GROUP's whole-commit refusal carries a "key group:" tail and belongs to RM-5 alone: the
  // conversation rows above must never take it.
  {
    name: 'a key group Add refused whole at the gate: the commit',
    tag: /\[COMMIT\]\[commit-[0-9a-f]+\] REJECT admit_refused /,
    shape:
      /\[COMMIT\]\[commit-[0-9a-f]+\] REJECT admit_refused group=\S+ baseEpoch=\d+ users=[0-9a-f]{1,8}(,[0-9a-f]{1,8})* - key group: the commit would give them a leaf no seat holds; nothing advanced$/,
    rows: ['RM-5'],
  },
  // A KEY GROUP'S GATE (a private salon's distribution group, 2026-12-22): the same whole-commit refusal,
  // narrated per device first (`ADMIT_REFUSED ... reason=`) and then as the commit's `REJECT admit_refused`
  // (matched above, with its "key group:" tail). RM-5 races a kick against the grant of that salon, so the
  // removal landing before the Add is submitted is THIS refusal (read on 1.12.2-alpha.6, ten cycles).
  // Only the two reasons a race produces are taken: another reason stays dirt.
  {
    name: 'a key group admit refused, per device',
    tag: /\[COMMIT\]\[commit-[0-9a-f]+\] ADMIT_REFUSED /,
    shape:
      /\[COMMIT\]\[commit-[0-9a-f]+\] ADMIT_REFUSED group=\S+ device=\S+:\S+ reason=(not_entitled|departure_in_progress)$/,
    rows: ['RM-5'],
  },
  // The refused Add carried the person's Welcome: refused before it is stored. The new client sends
  // the Welcome with the Add's commit, so the rows that meet the refusal may meet this one with it -
  // INSTEAD of the `admit_refused` line, which the server never reaches once this one fires.
  {
    name: 'a Welcome for a person the commit may not admit',
    tag: /\[COMMIT\]\[commit-[0-9a-f]+\] REJECT welcome_target_not_admitted /,
    shape:
      /\[COMMIT\]\[commit-[0-9a-f]+\] REJECT welcome_target_not_admitted group=\S+ target=\S+:\S+ - the Welcome it carries is for a person this commit may not admit$/,
    rows: ['ADM-3', 'ADM-6', 'ADM-10'],
  },
  // An awaiting seat lifted by an Add that names no invitation generation (an older client's Add,
  // ordered by its base epoch alone): WARN, so its rate is counted. ADM-6's v1.4.0 member is that
  // client; in any other row it is an Add that lost its date.
  {
    name: 'an ask answered by an undated Add',
    tag: /\[ADD_MEMBER\]\[commit-[0-9a-f]+\] ADMITTED_UNDATED /,
    shape:
      /\[ADD_MEMBER\]\[commit-[0-9a-f]+\] ADMITTED_UNDATED group=\S+ user=[0-9a-f]{1,8} committer=[0-9a-f]{1,8} decidedBy=base_epoch decidedAtSeatGeneration=\d+ seat=awaiting - an Add with no invitation generation answered an ask$/,
    rows: ['ADM-6'],
  },
  // The member-add route asked for a person no accepted commit admitted: it writes nothing. The new
  // client still calls it after its Add, so the rows whose Add is refused (ADM-3 when the Decline
  // wins, ADM-10) meet it once.
  {
    name: 'the member-add route refusing a person not admitted',
    tag: /\[ADD_MEMBER\]\[add-member-[0-9a-f]+\] REFUSED not_admitted /,
    shape:
      /\[ADD_MEMBER\]\[add-member-[0-9a-f]+\] REFUSED not_admitted group=\S+ user=[0-9a-f]{1,8} reason=(no_seat|awaiting_admission) caller=([0-9a-f]{1,8}|none) - no accepted commit admitted them; nothing written$/,
    rows: ['ADM-3', 'ADM-10'],
  },
  // The waiting seat's own commit refused at the gate - nothing it does admits anyone.
  {
    name: 'waiting seat commit refused',
    tag: /REJECT committer_not_member .*reason=awaiting_admission/,
    shape:
      /\[COMMIT\]\[[^\]]+\] REJECT committer_not_member group=\S+ device=\S+ kind=(external|member|key-group-external \S+)( reason=departure_in_progress)? reason=awaiting_admission$/,
    rows: ['ADM-4'],
  },
  // A ring that skipped a callee holding no admitted seat (presence and ring exclude the waiting).
  {
    name: 'ring skips an unadmitted callee',
    tag: /\[ring\] call=\S+ group=\S+ not rung:/,
    shape:
      /\[ring\] call=\S+ group=\S+ not rung: \d+ callee\(s\) hold no admitted seat: [0-9a-f,]+$/,
    rows: ['ADM-4'],
  },
  // An uninvited-entry report from somebody who is not a member: the report is refused.
  {
    name: 'uninvited-entry report from a non-member',
    tag: /\[UNINVITED_ENTRY\]/,
    shape: /\[UNINVITED_ENTRY\] REJECT not-a-member reporter=\S+ group=\S+$/,
    rows: ['ADM-4', 'ADM-7'],
  },
  // A PERSON IN A CONVERSATION NO MEMBER ADMITTED, and its repeat. No row may produce one.
  {
    name: 'uninvited entry recorded',
    tag: /\[UNINVITED_ENTRY\]/,
    shape:
      /\[UNINVITED_ENTRY\] (kind=\S+ reporter=\S+ group=\S+ entrant=\S+ epoch=\d+ key=\S+|repeat reporter=\S+ group=\S+ entrant=\S+ epoch=\d+ - already counted)$/,
    rows: [],
  },

  // ── #2287 (and #2329's server face): the background Welcome route ─────────────────────────────
  // A phone in the background answering a newcomer's join. DEV-7 arms it; anywhere else it means a
  // newcomer's external join failed for a reason no row named.
  {
    name: 'background Welcome',
    tag: /\[BG_WELCOME\]/,
    shape: new RegExp(
      [
        String.raw`START group=\S+ sender=\S+ target=\S+ baseEpoch=-?\d+`,
        String.raw`commit accepted -> activeEpoch=\d+`,
        String.raw`DONE Welcome stored with the commit`,
        String.raw`REJECT commit \S+ \(server epoch: \S+, sent base: -?\d+\) - no Welcome, answered 409`,
        String.raw`REJECT target=\S+ not in dm_group_members \(removed\) - re-add refused`,
        String.raw`REJECT welcome_target_not_member group=\S+ target=\S+( - the seat went before the Welcome was stored)?`,
      ]
        .map((s) => String.raw`\[BG_WELCOME\]\[bg-wlc-[0-9a-f]+\] (?:${s})$`)
        .join('|')
    ),
    rows: ['DEV-7'],
  },

  // ── #2269: commit settlement and revocation ───────────────────────────────────────────────────
  // OUR OWN commit resubmitted after its answer was lost: the settlement's whole point, and a defect
  // in any row that lost no answer.
  {
    name: 'commit answered duplicate',
    tag: /\] DUPLICATE group=/,
    shape:
      /\[COMMIT\]\[[^\]]+\] DUPLICATE group=\S+ device=\S+ baseEpoch=\d+ - already accepted, answered again$/,
    rows: ['DUP-*', 'OFF-*', 'KILL-*', 'TOK-*', 'NET-*', 'DEV-7'],
  },
  {
    name: 'commit from a revoked device',
    tag: /REJECT device_revoked/,
    shape: /\[COMMIT\]\[[^\]]+\] REJECT device_revoked group=\S+ device=\S+ sender=\S+$/,
    rows: ['DEV-2', 'DEV-3', 'DEV-6'],
  },

  // ── #2284 and #2258: the removal bound and the serialised departures (social-service) ─────────
  {
    name: 'removal exceeds the actor',
    tag: /\[WORKSPACE\] refused removal/,
    shape:
      /\[WORKSPACE\] refused removal - target holds more than the actor workspace=\S+ target=\S+ by=\S+ locked=(true|false)$/,
    rows: ['RM-6', 'RM-7'],
  },
  {
    name: 'access rewrite refused, salon changed',
    tag: /\[CHANNEL_ACCESS\] refused/,
    shape:
      /\[CHANNEL_ACCESS\] refused - the salon changed since it was read channel=\S+ by=\S+ base=\d+ current=\d+$/,
    rows: ['RM-4'],
  },
  {
    name: 'privacy refused, minted group kept',
    tag: /\[CHANNEL_GRAINE\] privacy refused/,
    shape: /\[CHANNEL_GRAINE\] privacy refused, minted group kept channel=\S+ group=\S+ by=\S+$/,
    rows: ['RM-4'],
  },
  {
    name: 'departure superseded',
    tag: /\[KEY_DISTRIBUTION\] departure (superseded|SUPERSEDED|CANCELLED|ABANDONED)/,
    shape:
      /\[KEY_DISTRIBUTION\] departure (superseded, retrying workspace=\S+ user=\S+ reason=\S+ attempt=\d+\/\d+|SUPERSEDED - granted a private salon since its read workspace=\S+ user=\S+ reason=\S+ salons=\d+)$/,
    rows: ['RM-5'],
  },
  {
    name: 'departure cancelled or abandoned',
    tag: /\[KEY_DISTRIBUTION\] departure (superseded|SUPERSEDED|CANCELLED|ABANDONED)/,
    shape:
      /\[KEY_DISTRIBUTION\] departure (CANCELLED before its roster write scope=\S+ user=\S+ departure=\S+ reason=\S+ - rolled back, retryable|ABANDONED reason=\S+ begun=\d+: .* - settling what it began)$/,
    rows: ['RM-1', 'RM-4', 'RM-5'],
  },
  // RM-5'S RACE, READ ON `1.4.1-alpha.6` (2026-10-26): W1 kicks the subject while W2 grants them the
  // private salon, five cycles. When the kick lands first the grant is refused because the subject is no
  // longer a member (cycles 3 and 4: `409 CHANNEL_GRANTEE_NOT_MEMBER`, `by=` the granter, `first=` the
  // subject). Each kick names its target and cuts their private salons. The cycle's rejoin cancels the
  // departure the kick began, on both services. The kicked subject's next salon read is refused as
  // not a reader. Each rule takes only the outcome RM-5 plays: another outcome or reason stays dirt.
  {
    name: 'access rewrite refused, grantee not a member',
    tag: /\[CHANNEL_ACCESS\] refused/,
    shape:
      /\[CHANNEL_ACCESS\] refused - the rewrite grants 1 non-member\(s\) channel=\S+ by=\S+ first=\S+ revision=\d+ locked=(true|false)$/,
    rows: ['RM-5'],
  },
  {
    name: 'a member kicked',
    tag: /\[WORKSPACE\] kick /,
    shape: /\[ChannelService\] \[WORKSPACE\] kick workspace=\S+ target=\S+ by=\S+$/,
    rows: ['RM-5', ...BIG3],
  },
  {
    name: "a kick cuts the target's private salons",
    tag: /\[CHANNEL_GRAINE\] private salons to cut /,
    shape:
      /\[ChannelService\] \[CHANNEL_GRAINE\] private salons to cut workspace=\S+ user=\S+ reason=kicked salons=\d+\/\d+$/,
    rows: ['RM-5', ...BIG3],
  },
  // BIG-3'S OWN SETTING AND ITS NEWCOMER'S FIRST READ (`archive/big.mjs`, read on `1.5.0-alpha.1`,
  // 2026-10-27). The row sets the community's history to `joined` before it admits the newcomer
  // (`setHistoryVisibility`), and the newcomer's first page of the row's young salon holds fewer bodies
  // than it asked for, so the server includes the silent rows below the oldest one
  // (`channel.service.ts`, "a short page is the end of the history"). Only BIG-3's own value is
  // forgiven: `shared` set in this row would be a row that did not play its premise.
  {
    name: "BIG-3 sets its community's history to joined",
    tag: /\[WORKSPACE\] historyVisibility=/,
    shape:
      /\[ChannelService\] \[WORKSPACE\] historyVisibility=joined workspace=\S+ by=[0-9a-f]{8}$/,
    rows: [...BIG3],
  },
  {
    name: "a short history page of BIG-3's salon",
    tag: /\[HISTORY\] channel=\S+ short page /,
    shape:
      /\[ChannelService\] \[HISTORY\] channel=[0-9a-f-]{36} short page \(\d+\/\d+\): silent rows below the oldest body included$/,
    rows: [...BIG3],
  },
  {
    name: "a kick's departure cancelled by the rejoin",
    tag: /\[KEY_DISTRIBUTION\] (departure outcome|abandoned departure settled) |\[DISTRIBUTION_GROUP\] (cancel|departure cancelled) /,
    shape: new RegExp(
      [
        String.raw`\[ChannelService\] \[KEY_DISTRIBUTION\] departure outcome group=\S+ user=\S+ departure=\d+ outcome=cancelled$`,
        String.raw`\[ChannelService\] \[KEY_DISTRIBUTION\] abandoned departure settled scope=workspace:\S+ user=\S+ departure=\d+ reason=kicked outcome=cancelled settled=true$`,
        String.raw`\[DistributionGroup\] \[DISTRIBUTION_GROUP\] cancel workspace=\S+ user=\S+ departure=\d+ settled=true$`,
        String.raw`\[MessagingService\] \[DISTRIBUTION_GROUP\] departure cancelled group=\S+ user=\S+ departure=\d+ settled=true$`,
      ].join('|')
    ),
    rows: ['RM-5'],
  },
  {
    name: 'the kicked member is not a reader of the salon',
    tag: /\[DISTRIBUTION_GROUP\] entitlement channel=\S+ user=\S+ entitled=false/,
    shape:
      /\[InternalDistributionEntitlementController\] \[DISTRIBUTION_GROUP\] entitlement channel=\S+ user=[0-9a-f]{8} entitled=false \(first evaluation\) - not a reader of the salon$/,
    rows: ['RM-5'],
  },
  {
    name: 'salon grant refused',
    tag: /\[CHANNEL\] grant refused/,
    shape:
      /\[CHANNEL\] grant refused channel=\S+ user=\S+ outcome=(gone|public|not_member|not_allowed)$/,
    rows: ['RM-5'],
  },
  // A PHONE OF THE BENCH ACCOUNT THAT NEVER REGISTERED A PUSH TOKEN (`messaging.service.ts`, said once per
  // device and then at its 10th, 100th... send). The leaf-refresh rows send from the owner's account, whose roster
  // holds several stale phone installs of the bench: the line is that population reporting itself (the reading
  // "a device with no push token now says so"), and the finding it names is the bench's, not the row's. The
  // web and iOS spellings are BENIGN everywhere (above); a `tauri-` device is dirt in every other row.
  {
    name: 'no push token for a phone install of the bench account',
    tag: /No push token for user=\S+ device=tauri-/,
    shape:
      /\[MessagingService\] \[PUSH_SEND\]\[[\w-]+-[0-9a-f]+\] No push token for user=[0-9a-f]{8} device=tauri-[0-9a-f]{6,8}(?: \(repeats are counted, printed at 10, 100\.\.\.\)| - send #\d+ to it)$/,
    rows: ['LEAF-REFRESH-*'],
  },
  // A REVOKED DEVICE'S TOKEN REFUSED (`auth.controller.ts`): its session ended with the revocation,
  // and its next request is told so. The revocation rows' own consequence, dirt anywhere else.
  {
    name: 'a revoked session refused',
    tag: /\[AuthController\] Access refused again: session sid=/,
    shape: /\[AuthController\] Access refused again: session sid=[0-9a-f-]+ has ended$/,
    rows: ['DEV-2', 'DEV-3', 'DEV-6'],
  },
  // A salon deleted between its read and its roster write. No row provokes it.
  {
    name: 'salon gone before its roster write',
    tag: /\[CHANNEL\] salon gone before its roster write/,
    shape: /\[CHANNEL\] salon gone before its roster write channel=\S+ user=\S+$/,
    rows: [],
  },
];

/** Whether `row` is one a rule's `rows` names: an exact id, or a `FAMILY-*`. */
export function rowNamed(rows, row) {
  if (!row) return false;
  return rows.some((r) => (r.endsWith('-*') ? row.startsWith(r.slice(0, -1)) : r === row));
}

/** The level token every service writes for an error; such a line is never judged per row. */
const ERROR_LEVEL = /\bERROR\b|\bERRO\b|\bERR!\b/;

/**
 * How {@link ROW_RULES} judges one line in `row`'s window.
 *
 * @param {string} line one server line
 * @param {string|null} row the row whose window this is (`ADM-5`), or null when none was named
 * @returns {null | {expected: boolean, rule: string|null, reason: string}} null when no family claims
 *   the line (or it is an ERROR / SEVERE line, which gates as it always did)
 */
export function rowVerdict(line, row) {
  if (ERROR_LEVEL.test(line) || SEVERE.some((r) => r.test(line))) return null;
  const family = ROW_RULES.filter((r) => r.tag.test(line));
  if (!family.length) return null;
  // A LINE TWO RULES READ IS JUDGED BY THE ONE THAT NAMES THIS ROW. `decline answered` (ADM-2/4/9/10)
  // and `decline answered in a race` (ADM-3) both read `outcome=withdrawn`; taking the first match
  // made ADM-3's own Decline out-of-row whenever it won the race (alpha.5, 2026-10-26).
  const shaped = family.filter((r) => r.shape.test(line));
  const rule = shaped.find((r) => rowNamed(r.rows, row)) ?? shaped[0];
  if (!rule)
    return {
      expected: false,
      rule: null,
      reason: 'a line of a 1.4.1 family in a shape nobody has read',
    };
  if (rowNamed(rule.rows, row))
    return { expected: true, rule: rule.name, reason: `expected in ${row}` };
  return {
    expected: false,
    rule: rule.name,
    reason: rule.rows.length
      ? `${rule.name}: expected only in ${rule.rows.join(', ')}, and this window is ${row ?? 'no named row'}`
      : `${rule.name}: no row may produce it`,
  };
}

/**
 * THE ROW A PASS'S SERVER WINDOW BELONGS TO: the one row the pass recorded, or null.
 *
 * `run.mjs` judged its end-of-pass window with no row, so a single-row run (`--file settle.mjs --row
 * DUP-1`) read its OWN expected line - the `DUPLICATE` answer DUP-1 exists to provoke - as out of
 * row, and the pass exited 1 under a row verdict of PASS (alpha.4, 2026-10-25). A pass that recorded
 * exactly one row id owns its window; a pass with several cannot say which row a line belongs to, so
 * it keeps null and stays strict. Read from the verdicts RECORDED, not from `--row`, because `--row 1`
 * names FLOOR-1 only inside the script.
 *
 * @param {{id: string}[]} recorded the verdicts this pass wrote
 * @returns {string|null}
 */
export function windowRow(recorded) {
  const ids = [...new Set(recorded.map((r) => r.id))];
  return ids.length === 1 ? ids[0] : null;
}

// THE RULE LISTS ARE EXPORTED SO THEY CAN BE TESTED WITHOUT REACHING PRODUCTION. A pattern that
// cannot match has no symptom on a live window - it just makes the unexplained pile bigger - so the
// only way to catch one is to assert it against a line whose bucket is known. See
// `srvclassify-selftest.mjs`.
export { BENIGN as BENIGN_RULES, NOTABLE as NOTABLE_RULES, SEVERE as SEVERE_RULES, ROW_RULES };

/**
 * THE SERVER HALF OF A RUN'S OBSERVATION, as a value - so it can run INSIDE the phase runner.
 *
 * The campaign's bar is that every line is expected "y compris dans les logs web, mobile, et
 * serveur". While this file was a command and nothing else, meeting that bar depended on somebody
 * remembering to type it after each pass, with the right window - and a bar enforced by memory is
 * not enforced. `run.mjs` now calls this at the end of every pass with the pass's own window, so a
 * server-side line nobody has read breaks the run the same way a browser one does.
 *
 * PROD IS SHARED, SO A WINDOW IS NOT A SUBJECT. This reads the whole platform's logs, and the
 * platform serves real people while the campaign runs. On 2026-08-14 two TYPE passes went
 * `NOT CLEAN` on twenty-seven lines that were a STRANGER's Android device climbing the recovery
 * ladder - a `welcome_request`, a re-add, four commits - while the checks were measuring typing
 * indicators between two browsers. Nothing was wrong with the application, the run, or the
 * classifier: the observer simply had no way to say whose traffic it was reading.
 *
 * So a line is partitioned by SUBJECT before it is classified. `subjects` are the campaign's user
 * ids (prefixes are enough - they are 64 hex chars); a line naming none of them and no user at all
 * is infrastructure and stays in scope, a line naming only OTHER users is third-party. Third-party
 * lines are REPORTED and never gate, per the rule that forgiving an event means taking it out of the
 * gate and never out of the record. Passing no `subjects` keeps the old behaviour - everything in
 * scope - because a partition nobody supplied must not silently forgive anything.
 *
 * @param {string} since a docker `--since` value: an ISO instant, or `15m`
 * @param {string[]} [opts.subjects] campaign user-id prefixes; omit to leave the window unpartitioned
 * @param {string|null} [opts.row] the row this window belongs to (`ADM-5`): decides which `ROW_RULES`
 *   lines are `expected`; omitted, every one of them is `outOfRow` and breaks `clean`
 * @returns {{clean: boolean, since: string} & Record<string, object>}
 */
/**
 * The `published=false devices=0` reads that are NARRATION rather than the concurrent-join race.
 *
 * THE PREDICATE THAT NAMED THE LAST INCIDENT IS NOT THE PREDICATE THAT NAMES THE NEXT ONE, and this
 * is where that gets fixed rather than argued about. A read answering `published=false devices=0` is
 * deliberately NOT in `BENIGN` - see the comment on its `published=true` sibling - because it is the
 * exact shape that found the concurrent-join race, where two callers both read an unpublished group
 * and both go on to create it.
 *
 * But THE RACE IS A PAIR. One such read is the ordinary first look at a group nobody has joined yet,
 * which every check that creates a community produces exactly once. So the per-line rule was
 * reporting the whole population in order to catch the outlier, and COMM-18 carried it as server
 * dirt across all six of its runs.
 *
 * The COUNT decides, per group: exactly one first look is narration and belongs in `notable`, where
 * it stays visible and breaks nothing; two or more for the SAME group stay where the rule put them,
 * which is what it was written for. Nothing it caught is forgiven, and the noise it also caught is
 * gone.
 *
 * SEPARATE FROM `srvReport` ON PURPOSE. That function reaches production and cannot be the thing
 * under test, which is the whole argument of `srvclassify-selftest.mjs`; a count-based rule buried
 * inside it would be the one rule in this file nothing could pin.
 *
 * @param {string[]} unexplained the bucket as the per-line rules left it
 * @returns {string[]} the lines to move to `notable` - singletons only, in input order
 */
export function settleFirstLooks(unexplained) {
  // `base=none active=\d+` IS NOT DECORATION HERE. The server started printing both epochs on this
  // line, and a predicate anchored on the fields either side of them stopped matching without ever
  // saying so - the settling silently settled nothing, which is the failure mode a count-based rule
  // has and a per-line rule does not (a rule that matches nothing at least leaves its population
  // visible). `none` is what `published=false` always prints, so requiring it costs no coverage.
  // TWO SPELLINGS OF ONE LOOK, counted apart: chat-delivery's `read` and social-service's
  // `[CHANNEL_GRAINE] served` twin for a salon. Each is a singleton per group or stays where it is;
  // RM-4 of `1.4.1-alpha.6` left the served twin unexplained beside its settled `read`.
  const FIRST_LOOKS = [
    [
      'read',
      /\[DISTRIBUTION_GROUP\] read scope=(?:workspace|channel):\S+ group=(\S+) published=false base=none active=\d+ user=\S+ devices=0/,
    ],
    [
      'served',
      /\[CHANNEL_GRAINE\] served channel=\S+ user=\S+ group=(\S+) published=false base=none active=\d+ devices=0$/,
    ],
  ];
  const keyOf = (l) => {
    for (const [kind, re] of FIRST_LOOKS) {
      const m = re.exec(l);
      if (m) return `${kind}:${m[1]}`;
    }
    return null;
  };
  const seen = new Map();
  for (const l of unexplained) {
    const k = keyOf(l);
    if (k) seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  return unexplained.filter((l) => {
    const k = keyOf(l);
    return !!k && seen.get(k) === 1;
  });
}

/** Every 64-hex user id a line names. Devices carry the id too (`tauri-<id>-...`), so one regex finds both. */
const USER_ID = /[0-9a-f]{64}/g;

/**
 * A user id TRUNCATED TO EIGHT, and only where the line says it is a user.
 *
 * ONE SERVICE LOGS NOTHING BUT PREFIXES, so until 2026-08-21 no line it wrote could ever be
 * attributed: social-service slices every id to eight characters, so `USER_ID` found nothing, and
 * the partition read "names nobody - always ours to explain" over another contributor's traffic
 * arriving inside our window.
 *
 * ONLY IN A LABELLED POSITION, and that restriction is the whole safety of it. An eight-hex token on
 * its own is not an identity in this system - a trace id is eight hex (`history-req-dc5922d1`), so is
 * a card id, so is an association id. Attributing on shape would let a run's own trace ids decide
 * whose traffic a line was. The label is the line SAYING what the token is, and nothing else counts.
 *
 * `by`, `for`, `target` and `actor` JOINED THE SET ON 2026-09-05, from a census rather than a guess:
 * every one of the 38 occurrences of those four labels across the four services carries a user id
 * and nothing else. Without them a moderation line - `by=<actor> target=<member>` - names a user the
 * partition cannot see, so it reads as "names nobody, always ours to explain" and would arrive as
 * server dirt in any window where a stranger was moderating. Extend this list from a census of what
 * the services actually write, never from what a label sounds like.
 */
const LABELLED_USER =
  /\b(?:user|userId|claimedByUserId|device|by|for|target|actor)=(?:tauri-|web-)?([0-9a-f]{8,})/g;

/**
 * Whether `line` names USERS and none of them is one of `subjects` - somebody else's traffic.
 *
 * **EXPORTED BECAUSE IT DECIDES WHAT THE CAMPAIGN IS ALLOWED TO IGNORE, AND NOTHING COULD PIN IT.**
 * It lived as a closure inside `srvReport`, which shells out to `docker logs` on a real estate, so
 * the one predicate that removes lines from the gate could not be exercised by a self-test at all -
 * the same shape as the six re-implemented probes of 2026-09-04, and the same fix.
 *
 * Three answers, and only one of them forgives anything: a line naming NO user is infrastructure and
 * stays in scope; a line naming a subject is ours; a line naming only others is reported and never
 * gates. With no `subjects` supplied nothing is foreign, because a partition nobody asked for must
 * not silently forgive.
 *
 * @param {string} line one log line, as the service wrote it
 * @param {string[]} subjects the campaign's user-id prefixes
 */
export function namesOnlyOthers(line, subjects) {
  if (!subjects.length) return false;
  const ids = [...line.matchAll(LABELLED_USER)].map((m) => m[1]);
  ids.push(...(line.match(USER_ID) || []));
  if (!ids.length) return false; // names nobody - infrastructure, cron, startup. Always ours to explain.
  // `startsWith` in BOTH directions: the line may carry a full id and a subject prefix, or an
  // eight-character prefix against a subject spelt out in full. Either way one is a prefix of the
  // other, and a mismatch of eight hex characters is somebody else.
  return !ids.some((id) => subjects.some((s) => id.startsWith(s) || s.startsWith(id)));
}

export function srvReport(
  read,
  since = '10m',
  { raw = false, shapes = false, subjects = [], row = null } = {}
) {
  const result = {};
  let clean = true;

  const isThirdParty = (line) => namesOnlyOthers(line, subjects);

  for (const service of SERVICES) {
    let lines;
    try {
      lines = read(service, since);
    } catch (e) {
      // AN UNREACHABLE SERVICE IS NOT A QUIET ONE. Returning `[]` here would report a torn-down
      // container as a clean window, which is the exact substitution this whole harness exists to
      // refuse: an instrument answering about itself while reading as an answer about the system.
      result[service] = { unreachable: String(e.message || e).slice(0, 200) };
      clean = false;
      continue;
    }

    // THE HOURLY COMMIT REPORT IS NO ROW'S (`commitreport.mjs`): it describes the whole estate over the
    // last hour, so the row the clock strikes in is not its subject (DEV-6, alpha.6, 2026-10-26). Lifted
    // out before anything is judged, counted here, and judged once per run by `archive/hourlyread.mjs`.
    const hourly = lines.filter((l) => COMMIT_REPORT_TAG.test(l));
    lines = lines.filter((l) => !COMMIT_REPORT_TAG.test(l));

    // PARTITION BEFORE CLASSIFYING. `foreign` is kept whole and reported; only `lines` is judged.
    const foreign = lines.filter(isThirdParty);
    lines = lines.filter((l) => !isThirdParty(l));

    /**
     * A MULTI-LINE DUMP IS ONE EVENT, AND COUNTING ITS LINES BURIES EVERYTHING ELSE.
     *
     * The READ run of 2026-08-15 reported `core-service` NOT CLEAN with **5 540 unexplained lines**.
     * There were ELEVEN events: `[AvatarService] Error fetching avatar`, each followed by axios
     * printing the whole Node socket object - `at internalConnectMultiple`, `Symbol(kCapture): false`,
     * three hundred lines of `},`. Every one of those counted as its own unexplained line, so a single
     * unreachable avatar host made the service's entire window unreadable and would have hidden a real
     * line anywhere inside it. That is rule 11 from the other end: a count that is not a count.
     *
     * A DUMP RUNS UNTIL THE NEXT RECORD STARTS - it is not a set of shapes to enumerate. Listing the
     * shapes was the first attempt and it failed for a reason worth keeping: one `at ...` frame in
     * eleven hundred that the list did not anticipate ended the run, and the ~500 lines after it were
     * counted individually again. A rule that has to predict every line of a `util.inspect` of a TLS
     * socket is a rule that will be wrong on the next library.
     *
     * So the only judgement is `RECORD_START`, and everything between an error and the next record
     * belongs to that error. It covers Nest's prefix, an ISO date or a bare clock, a level token, and
     * a `[UPPER_CASE]` tag - the last because the Rust services log that way, and without it an error
     * in `chat-gateway` would swallow the `[HISTORY_REQ]` lines that followed it.
     *
     * CAPPED AND REPORTED, because absorbing without a bound is how a rule meant to stop noise starts
     * hiding signal: a service whose format is not recognised here would otherwise lose the remainder
     * of its window to its first error. `dumpLinesCollapsed` goes in the result so the collapse is
     * never silent - rule 11 applies to what an instrument removes as much as to what it truncates.
     */
    const RECORD_START =
      /^\s*(\[Nest\]|\d{4}-\d{2}-\d{2}|\d{2}:\d{2}:\d{2}|\[[A-Z][A-Z_0-9]*\]|\[?(INFO|WARN|WARNING|ERROR|ERRO|DEBUG|TRACE|FATAL)\b)/;
    const MAX_DUMP = 2000;
    const collapsed = [];
    let dumpRun = 0;
    for (const l of lines) {
      const isErr = /\bERROR\b|\bERRO\b|\bERR!\b/.test(l);
      if (dumpRun > 0 && !RECORD_START.test(l) && dumpRun < MAX_DUMP) {
        dumpRun++;
        continue;
      }
      dumpRun = isErr ? 1 : 0;
      collapsed.push(l);
    }
    const dumpLines = lines.length - collapsed.length;
    lines = collapsed;

    // THE 1.4.1 LINES ARE JUDGED BY THE ROW BEFORE ANY OTHER RULE (`ROW_RULES`): the broad NOTABLE
    // and the non-gating WARN bucket would otherwise take them in every row alike.
    const windowLines = lines;
    const expected = [];
    const outOfRow = [];
    lines = lines.filter((l) => {
      const v = rowVerdict(l, row);
      if (!v) return true;
      if (v.expected) expected.push(l);
      else outOfRow.push(`${l}  <- ${v.reason}`);
      return false;
    });

    const severe = lines.filter((l) => SEVERE.some((r) => r.test(l)));
    const isError = (l) => /\bERROR\b|\bERRO\b|\bERR!\b/.test(l) && !severe.includes(l);
    const errors = lines.filter(isError);
    const warnings = lines.filter((l) => /\bWARN\b/.test(l));
    const notable = lines.filter((l) => NOTABLE.some((r) => r.test(l)));
    const unexplained = lines.filter(
      (l) =>
        !BENIGN.some((r) => r.test(l)) &&
        !severe.includes(l) &&
        !errors.includes(l) &&
        !warnings.includes(l) &&
        !notable.includes(l)
    );

    // A 404 ON A PATH THE APPLICATION CANNOT OWN is a scanner's guess, whatever its spelling: reported
    // as notable, never gating. A 404 on an owned path stays in `unexplained`. See `ownedpaths.mjs`.
    const owned = ownedPaths();
    for (const l of unexplained.filter((x) => isForeign404(x, owned))) {
      notable.push(...unexplained.splice(unexplained.indexOf(l), 1));
    }

    // A group's FIRST LOOK is narration; a SECOND one is the race. See `settleFirstLooks`.
    for (const l of settleFirstLooks(unexplained)) {
      notable.push(...unexplained.splice(unexplained.indexOf(l), 1));
    }

    const ok =
      severe.length === 0 &&
      errors.length === 0 &&
      unexplained.length === 0 &&
      outOfRow.length === 0;
    clean &&= ok;
    // EVERY TRUNCATED BUCKET CARRIES ITS OWN COUNT. `errors.slice(0, 40).length` is 40 whether the
    // window held 40 errors or nine hundred, and that number was going into the summary line a reader
    // uses to decide whether to look - a cap reading as a measurement.
    result[service] = {
      lines: windowLines.length,
      clean: ok,
      // REPORTED, NEVER SILENT: a collapse that is not stated is indistinguishable from a window that
      // was quiet, and the whole point of the rule above is that a suppressed count misleads.
      ...(dumpLines && { dumpLinesCollapsed: dumpLines }),
      // NOT GATING HERE, NEVER SILENT: the run's `hourlyread.mjs` is where these are judged.
      ...(hourly.length && { hourlyCommitReportCount: hourly.length }),
      ...(severe.length && { severeCount: severe.length, severe: severe.slice(0, 40) }),
      ...(errors.length && { errorCount: errors.length, errors: errors.slice(0, 40) }),
      ...(warnings.length && { warningCount: warnings.length, warnings: warnings.slice(0, 20) }),
      ...(notable.length && {
        notableCount: notable.length,
        notable: notable.slice(0, 10),
        ...(shapes && { notableAll: notable }),
      }),
      // A ROW'S OWN LINES ARE REPORTED, NEVER SILENT; ANOTHER ROW'S GATE (`ROW_RULES`).
      ...(expected.length && {
        row,
        expectedCount: expected.length,
        expected: expected.slice(0, 20),
      }),
      ...(outOfRow.length && { outOfRowCount: outOfRow.length, outOfRow: outOfRow.slice(0, 40) }),
      ...(unexplained.length && {
        unexplainedCount: unexplained.length,
        unexplained: unexplained.slice(0, 40),
        ...(shapes && { unexplainedAll: unexplained }),
      }),
      // OUT OF THE GATE, NOT OUT OF THE RECORD. A stranger's traffic cannot fail our check, but a
      // window that silently dropped it would hide a platform-wide event behind a green run.
      ...(foreign.length && {
        thirdPartyCount: foreign.length,
        thirdParty: foreign.slice(0, 20),
        ...(shapes && { thirdPartyAll: foreign }),
      }),
      ...(raw && { raw: windowLines }),
    };
  }

  return { since, clean, ...result };
}

/**
 * THE SHAPE OF A LINE - its text with every identifier replaced by its kind.
 *
 * WHY TRIAGE NEEDS THIS AND A LIST WILL NOT DO. `unexplained` is truncated at 40 entries, and on a
 * service that writes three lines per routed frame those 40 entries were FOUR distinct sentences
 * repeated with different device ids. Reading a truncated list answers "what did the first 40 lines
 * say", never "how many different things does this window contain" - and only the second question
 * ends a triage. Collapsing to shapes turned chat-gateway's 40 into a handful, each read once.
 */
export function shapeOf(line) {
  // ORDER IS THE WHOLE OF THIS FUNCTION, and both rules below were wrong on the first draft.
  // The device rule must run BEFORE the id rule, or `web-<id>-msglwqh6-vegy` has already stopped
  // being a device by the time the device rule looks. And the id threshold must be low enough to
  // catch a CORRELATION id: at 16 hex characters `send-cd9583ef` stayed verbatim, so 287 copies of
  // one sentence counted as 287 distinct shapes - a summary the same size as what it summarised.
  return line
    .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z?/g, '<ts>')
    .replace(/\d{2}\/\d{2}\/\d{4},? \d{1,2}:\d{2}:\d{2} [AP]M/g, '<ts>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/\b(web|tauri|ios|android)-[\w-]+/gi, '<device>')
    .replace(/\b[0-9a-f]{6,}\b/gi, '<id>')
    .replace(/\b\d+\b/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Distinct shapes of one bucket per service, most frequent first - the triage worklist itself.
 *
 * `notable` gets the same treatment as `unexplained` and for the same reason: it is the bucket a
 * reader is supposed to READ, and 295 lines is not read by anybody. Collapsed, that window was four
 * sentences.
 */
export function srvShapes(rep, bucket = 'unexplained') {
  const key = `${bucket}All`;
  const out = {};
  for (const [service, v] of Object.entries(rep)) {
    if (!v || typeof v !== 'object' || !v[key]) continue;
    const counts = new Map();
    for (const l of v[key]) {
      const s = shapeOf(l);
      counts.set(s, (counts.get(s) ?? 0) + 1);
    }
    out[service] = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([shape, n]) => `${String(n).padStart(5)}x  ${shape.slice(0, 200)}`);
  }
  return out;
}

/** One line per service, for a runner that must not drown the phase table it sits under. */
export function srvSummary(rep) {
  return Object.entries(rep)
    .filter(([, v]) => v && typeof v === 'object')
    .map(([service, v]) =>
      v.unreachable
        ? `  ${service.padEnd(24)} UNREACHABLE - ${v.unreachable}`
        : `  ${service.padEnd(24)} ${v.clean ? 'clean' : 'NOT CLEAN'}  ${v.lines} line(s)` +
          `${v.severeCount ? `  severe=${v.severeCount}` : ''}` +
          `${v.errorCount ? `  errors=${v.errorCount}` : ''}` +
          `${v.notableCount ? `  notable=${v.notableCount}` : ''}` +
          `${v.unexplainedCount ? `  unexplained=${v.unexplainedCount}` : ''}` +
          `${v.outOfRowCount ? `  out-of-row=${v.outOfRowCount}` : ''}` +
          `${v.expectedCount ? `  expected(${v.row})=${v.expectedCount}` : ''}` +
          `${v.thirdPartyCount ? `  third-party=${v.thirdPartyCount}` : ''}`
    );
}

// CLI only when INVOKED as one - importing this file must not read `process.argv` or print anything.
//
// VIA `pathToFileURL`, NOT STRING SURGERY. Hand-building `file://${argv[1]}` produces `file://C:/…`
// on Windows where `import.meta.url` is `file:///C:/…` - two slashes against three - so the guard
// never matched, the CLI never ran, and `bun srvlog.mjs` printed NOTHING and exited 0. A command
// that succeeds silently is worse than one that fails: it reads as "the window was clean".
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const flag = (n, f) => {
    const i = process.argv.indexOf(`--${n}`);
    return i === -1 ? f : process.argv[i + 1];
  };
  const wantShapes = process.argv.includes('--shapes');
  // `--subjects <prefix,prefix>` partitions the window by user, exactly as `run.mjs` does from the
  // preflight. Omit it and nothing is forgiven - an unpartitioned window judges every line.
  const subjects = String(flag('subjects', ''))
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  // THE ESTATE IS REACHED ONLY WHEN THIS FILE IS RUN AS A COMMAND. `estate.mjs` reads `names.mjs`,
  // which is gitignored because this repository is PUBLIC - so a STATIC import here would make this
  // module unimportable on a fresh checkout, and `srvclassify-selftest.mjs` takes four rule lists and
  // three pure functions from it in CI. Importing inside the CLI guard keeps the module itself pure.
  const { srvLines } = await import('./estate.mjs');
  const rep = srvReport(srvLines, String(flag('since', '10m')), {
    raw: process.argv.includes('--raw'),
    shapes: wantShapes,
    subjects,
    // `--row <id>`: the row this window belongs to. Omitted, every `ROW_RULES` line is `outOfRow`.
    row: flag('row', null),
  });
  if (wantShapes) {
    for (const bucket of ['unexplained', 'outOfRow', 'notable', 'thirdParty']) {
      for (const [service, list] of Object.entries(srvShapes(rep, bucket))) {
        console.log(`\n== ${service} - ${list.length} distinct ${bucket} shape(s)`);
        for (const l of list) console.log(l);
      }
    }
    console.log(`\n${srvSummary(rep).join('\n')}`);
  } else console.log(JSON.stringify(rep, null, 1));
  console.log(
    rep.clean
      ? '\nSERVER CLEAN - every line in the window is one we have read and named'
      : '\nSERVER NOT CLEAN - see the buckets above; a line in `unexplained` is triage, not necessarily a defect'
  );
  process.exitCode = rep.clean ? 0 : 1;
}
