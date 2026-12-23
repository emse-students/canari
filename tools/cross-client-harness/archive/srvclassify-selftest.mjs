/**
 * THE SERVER CLASSIFIER AND ITS NORMALISER, RUN OVER LINES WHOSE RIGHT BUCKET IS KNOWN.
 *
 *   bun srvclassify-selftest.mjs
 *
 * Same argument as `classify-selftest.mjs`, on the half of the observation that had no test at all.
 * `srvlog.mjs` grew twenty rules on 2026-08-14, and the two ways that goes wrong are both silent:
 *
 *   - a rule that CANNOT match. `/\[Presence\]/` was capitalised while the gateway writes
 *     `[presence]`, so all 55 of its presence lines sat in `unexplained` for the whole campaign and
 *     nothing said so - the reader just saw a bigger pile;
 *   - a rule that matches TOO MUCH, moving a real signal into a bucket that does not break `clean`.
 *     `[INTERNAL_PUSH] ... failed=0` is the shape of that risk: written carelessly it forgives
 *     `failed=7` as well, and then a push failure ships as a clean window.
 *
 * `shapeOf` is tested for the same reason and it is not cosmetic: it decides how big the triage
 * worklist LOOKS. Its first draft reported 287 distinct shapes for 287 copies of one sentence, which
 * is a summary the same size as the thing it summarises - unreadable, so unread.
 *
 * Every line below was taken verbatim from production on 2026-08-14, with the identifiers replaced.
 */
// `srvReport` reaches production, so it cannot be the thing under test here. What IS under test is
// everything that decides its answer offline: `shapeOf`, and the rule lists themselves. The bucket
// arithmetic around them is exercised on a real window by `run.mjs`, once per pass.
import {
  namesOnlyOthers,
  settleFirstLooks,
  shapeOf,
  BENIGN_RULES,
  NOTABLE_RULES,
  SEVERE_RULES,
  ROW_RULES,
  rowNamed,
  rowVerdict,
  srvReport,
  windowRow,
} from '../srvlog.mjs';

let failures = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n       got  ${JSON.stringify(got)}\n       want ${JSON.stringify(want)}`}`
  );
};

const GW = '2026-08-14T12:22:33.133033Z  INFO chat_gateway::handlers: ';
const NEST = '[Nest] 1  - 08/14/2026, 12:43:51 PM     LOG ';

// --- shapeOf: different instances of one sentence must collapse to ONE shape ------------------
const sameShape = (name, a, b) => check(name, shapeOf(a) === shapeOf(b), true);

sameShape(
  'two correlation ids collapse',
  `${NEST}[MessagingService] [SEND][send-cd9583ef] QUEUED count=3`,
  `${NEST}[MessagingService] [SEND][send-33f8f65a] QUEUED count=9`
);
sameShape(
  'an all-digit correlation id collapses with a hex one',
  `${NEST}[MessagingService] [SEND][send-12345678] X`,
  `${NEST}[MessagingService] [SEND][send-abcdef01] X`
);
sameShape(
  'two devices of different platforms collapse',
  `${GW}[WS RX] from=aaaaaaaaaaaaaaaa:web-aaaaaaaaaaaaaaaa-msglwqh6-vegy type=typing group=00000000-0000-4000-8000-000000000001 rawBytes=82`,
  `${GW}[WS RX] from=bbbbbbbbbbbbbbbb:tauri-bbbbbbbbbbbbbbbb-msgnk8nf-gyb2 type=typing group=00000000-0000-4000-8000-000000000002 rawBytes=81`
);
// THE ORDERING BUG, PINNED. The device rule must run before the id rule or `web-<id>-suffix` has
// already stopped looking like a device by the time the device rule is applied.
check(
  'a device is one token, not an id wearing a prefix',
  shapeOf(`${GW}Device=web-aaaaaaaaaaaaaaaa-msglwqh6-vegy`).includes('<device>'),
  true
);
check(
  'and no id survives inside it',
  /web-<id>/.test(shapeOf(`${GW}Device=web-aaaaaaaaaaaaaaaa-msglwqh6-vegy`)),
  false
);
// And the other direction: genuinely different sentences must NOT collapse, or the worklist hides
// things instead of shortening.
check(
  'different sentences stay different',
  shapeOf(`${NEST}[MessagingService] [HISTORY_REQ][history-req-aaaaaa] FORWARDED`) ===
    shapeOf(`${NEST}[MessagingService] [HISTORY_REQ][history-req-bbbbbb] NO_PEER_ONLINE`),
  false
);

// --- the rules, applied to lines whose bucket is known ----------------------------------------
// Asserted through the live report is impossible offline, so the rule LISTS are exercised by the
// one property that was broken: a line the campaign saw must not be `unexplained`. `srvReport`
// against production is what proves the arithmetic; this proves the patterns can match at all.
const matches = (rules, l) => rules.some((r) => r.test(l));

const BENIGN_CASES = [
  // THE SAME TWO ENDPOINTS WITH NOTHING TO DO. Siblings of the NOTABLE_CASES pair below, and the
  // reason the rule reads the count instead of the endpoint name.
  `${NEST}[MembersController] [DISMISS] user=aaaaaaaa group=g recorded=0`,
  `${NEST}[MembersController] [UNDISMISS] user=aaaaaaaa group=g lifted=0`,
  // A CONTAINER'S BOOT BANNER, both remaining spellings. Silent because the boot itself is announced
  // once in NOTABLE - see the `Nest application successfully started` case below, which is the
  // sibling that makes this silence safe rather than a hole. The microservice and Kafka spellings
  // left this list on 2026-08-31 with the transport that printed them; they are asserted
  // UNEXPLAINED further down, which is what makes their return a finding.
  `${NEST}[RouterExplorer] Mapped {/api/mls/groups/:groupId, DELETE} route +0ms`,
  `${NEST}[RoutesResolver] MembersController {/api}: +0ms`,
  // THE GROUP LIFECYCLE, which every check that builds a group produces and nothing classified until
  // 2026-08-21 - twenty-four unexplained lines from one READ-10 run, all of them its own fixture.
  `${NEST}[GroupsController] [CREATE_GROUP][create-grp-6126d2fe] name="READ10-mt3bjpjl" createdBy=aaaaaaaa isGroup=true creatorDevice=web-a-b groupId=g`,
  `${NEST}[GroupsController] [CREATE_GROUP][create-grp-6126d2fe] nameBytes=16 createdBy=aaaaaaaa isGroup=true creatorDevice=web-a-b groupId=g`,
  `${NEST}[GroupsController] [CREATE_GROUP][create-grp-6126d2fe] creator membership set to active`,
  `${NEST}[GroupsController] [CREATE_GROUP][create-grp-6126d2fe] DONE groupId=g`,
  `${NEST}[MembersController] [ADD_MEMBER][add-member-29ebc748] START group=g user=aaaaaaaa`,
  `${NEST}[MembersController] [ADD_MEMBER][add-member-29ebc748] DONE group=g user=aaaaaaaa devices=1`,
  `${NEST}[MessagingService] [WELCOME][welcome-send-ea3ef295] QUEUED id=q recipient=aaaaaaaa:web-a-b group=g`,
  `${NEST}[MessagingService] [WELCOME][welcome-send-ea3ef295] recipient=aaaaaaaa:tauri-a-b online=false queuedId=q`,
  `${NEST}[MessagingService] [WELCOME][welcome-send-ea3ef295] PUBLISHED recipient=aaaaaaaa:web-a-b queuedId=q`,
  // The promotion line under each caller's tag - the creator of a group, a Welcome processed killed.
  `${NEST}[MessagingService] [CREATE_GROUP] group=g device=aaaaaaaa:web-a-b`,
  `${NEST}[MessagingService] [MEMBERSHIP_ACTIVE_PUSH] group=g device=aaaaaaaa:tauri-a-b`,
  `${NEST}[InvitationsController] [INVITATION_STATUS] device=web-a-b user=aaaaaaaa group=g newStatus=active`,
  // A SEND WITH NOBODY TO SEND TO. Benign in THIS spelling only; its sibling is in NOTABLE_CASES,
  // and the two were one indistinguishable sentence until the discriminator was added.
  `${NEST}[MessagingService] [SEND][send-65d68721] No message queued after validation - recipients=0 durable=true - the group named no other device, so there was nobody to queue for`,
  // ANOTHER CONTRIBUTOR'S SHOP WORK, on the same production server, inside our window. The claim path
  // is deliberately NOT covered by that rule and appears in UNEXPLAINED_CASES below.
  `${NEST}[PartnershipsService] [PARTNERSHIP] create card: association=d1f769ce mode=text`,
  `${GW}[presence] Online: aaaaaaaaaaaaaaaa:web-aaaaaaaaaaaaaaaa-msglwqh6-vegy (TTL=20s)`,
  `${GW}[presence] DEL aaaaaaaaaaaaaaaa:web-aaaaaaaaaaaaaaaa-msglwqh6-vegy ok (attempt 1)`,
  `${GW}Received WS JSON frame from aaaaaaaaaaaaaaaa (21 bytes)`,
  `${GW}[WS RX] from=aaaaaaaaaaaaaaaa:web-a-b type=typing group=g rawBytes=82`,
  `${GW}[WS RX] from=aaaaaaaaaaaaaaaa:web-a-b type=disconnect group=<none> rawBytes=21`,
  `${GW}[ROUTE] type=typing group=g from=aaaaaaaaaaaaaaaa:web-a-b | members: x [ONLINE]`,
  `${GW}New WebSocket connection: User=aaaaaaaaaaaaaaaa, Device=web-a-b`,
  `${GW}Registered connection key: aaaaaaaaaaaaaaaa:web-a-b (conn_id=759, 1 active)`,
  `${GW}Client closed connection: Some(CloseFrame { code: 1000, reason: Utf8Bytes(Utf8Bytes(b"harness cut")) })`,
  `${GW}Client closed connection: None`,
  '[404] GET /sitemap_index.xml',
  '[404] GET /sitemap.xml.gz',
  // The IAB advertising convention file, on a site that carries no advertising. Raised the pass-5
  // window of the TYPE x5 re-run of 2026-08-15 and nothing else in it.
  '[404] GET /app-ads.txt',
  '2026-08-14T12:22:33Z  INFO chat_gateway::subscribers: [Gateway] Channel event distributed to connected users (targets=2).',
  `${NEST}[MembersController] [GET_MEMBERS] group=00000000-0000-4000-8000-000000000001 count=3`,
  `${NEST}[DevicesController] [REGISTER_PREKEYS] user=aaaaaaaaaaaaaaaa device=web-a-b count=50`,
  `${NEST}[SecurityController] [LINK_PREVIEW] cache hit fr.wikipedia.org ok=true`,
  // COPIED FROM PRODUCTION, not remembered. This fixture used to read `[INTERNAL_PUSH] user=...`
  // with no `type=`, which is a shape the service has not emitted since `type=` was added - so the
  // self-test AGREED with a rule that had gone blind, and both said the same wrong thing. That is
  // how four correctly-pushed lines reached `unexplained` on READ's run of 2026-08-21 with every
  // gate green. A fixture invented from memory can only ever confirm the rule it was written beside.
  `${NEST}[InternalController] [INTERNAL_PUSH] type=channel user=aaaaaaaaaaaaaaaa sent=1 failed=0`,
  // The device-count question social-service asks before a direct invitation. Shape copied from
  // COMM-4's window of 2026-08-26, where it was the run's single `unexplained`; the id is truncated
  // to eight characters there because the log site truncates it, not because this fixture does.
  `${NEST}[InternalController] [INTERNAL_MLS_DEVICES] user=aaaaaaaa count=1`,
  `${NEST}[MessagingService] [PUSH_SEND][send-33f8f65a] No push token for user=a device=web-a-b`,
  // The per-device half of the same fan-out, which `comm14.mjs` reads as its instrument.
  `${NEST}[MessagingService] [SOCIAL_PUSH][social-push-5a2f8d1a] sent user=aaaaaaaaaaaaaaaa device=tauri-aaaa-b-c platform=android inline=true bytes=1204`,
  `${NEST}[MessagingService] [SOCIAL_PUSH][social-push-5a2f8d1a] No token for user=aaaaaaaaaaaaaaaa`,
  `${NEST}[ChannelService] [CHANNEL_PUSH] channel=00000000-0000-4000-8000-000000000001 message=00000000-0000-4000-8000-000000000002 recipients=2 seedFrame=392ch`,
  `${NEST}[AuthSessionsService] Swept 4 expired session(s)`,
  `${NEST}[MinesweeperService] minesweeper challenge started user=a id=b`,
  `${NEST}[PublicController] public getPublishedCarte`,
  `${NEST}[PosterService] getPublished: serving 00000000-0000-4000-8000-000000000001`,
  // The refresh grace window accepting a second concurrent caller - the mechanism working. Raised
  // the pass-4 window of the MSG x5 of 2026-08-14 and nothing else in it.
  `${NEST}[AuthSessionsService] Concurrent refresh accepted sid=00000000-0000-4000-8000-000000000001 (grace window)`,
  // THE LOCK LIFECYCLE. Bookkeeping around a commit, not the commit itself - and `Lock released` was
  // the most frequent unexplained shape of the TYPE run of 2026-08-14, a near-miss on the rule that
  // already made `[COMMIT] START` and `ACCEPT` notable.
  `${NEST}[MessagingService] [COMMIT][commit-789135f0] Lock released for group=00000000-0000-4000-8000-000000000001`,
  `${NEST}[LocksController] [ADD_LOCK] group=00000000-0000-4000-8000-000000000001 owner=a:web-a-b acquired=true ttl=30s`,
  `${NEST}[LocksController] [RELEASE_LOCK] group=00000000-0000-4000-8000-000000000001 owner=a:web-a-b released=true`,
  // A FAILED ACQUISITION, WHICH IS THE LOCK WORKING. Its only caller skips and retries on the next
  // sweep, and every owner sweeps on every device it owns, so an owner with two devices in a group
  // produces one of these by construction. Three landed in GRP's window on 2026-08-24 from one
  // owner's two web devices. The NOTABLE case below is its twin and must NOT match here.
  `${NEST}[LocksController] [ADD_LOCK] group=00000000-0000-4000-8000-000000000001 owner=a:web-a-b acquired=false ttl=30s`,
  // The same refusal in #2426's shape: the key's remaining life and the door.
  `${NEST}[LocksController] [ADD_LOCK] group=00000000-0000-4000-8000-000000000001 owner=a:web-a-b acquired=false retryAfterMs=17342 via=jwt`,
  `${NEST}[LocksController] [ADD_LOCK] group=00000000-0000-4000-8000-000000000001 owner=a:web-a-b acquired=true ttl=30s via=push`,
  // AN OWED RELEASE (#2426): the successor of a page that died mid-Add releases the expired
  // acquisition before acquiring; the client marks it and the server ends the line ` owed=true`.
  `${NEST}[LocksController] [RELEASE_LOCK] group=00000000-0000-4000-8000-000000000001 owner=a:web-a-b released=false by=token via=jwt owed=true`,
  // An owed release whose marker carried no token (a page that predates it), and one that DID free
  // the lock (`released=true ... owed=true`, the generic success rule): #2426's final line, head 46dac424d.
  `${NEST}[LocksController] [RELEASE_LOCK] group=00000000-0000-4000-8000-000000000001 owner=a:web-a-b released=false by=owner-legacy via=jwt owed=true`,
  `${NEST}[LocksController] [RELEASE_LOCK] group=00000000-0000-4000-8000-000000000001 owner=a:web-a-b released=true by=token via=jwt owed=true`,
  // The hourly live-report age report: its start, an empty queue, a queue inside the commitment
  // (KILL-1's window, dev, 2026-10-25). Its past-the-commitment twin is `error`, controlled below.
  '[Nest] 1  - 10/25/2026, 6:53:00 AM   DEBUG [LiveReportAgeScheduler] [LIVE_REPORT_AGE] reading the pending live reports',
  '[Nest] 1  - 10/25/2026, 6:53:00 AM     LOG [LiveReportAgeScheduler] [LIVE_REPORT_AGE] pending=0',
  '[Nest] 1  - 10/25/2026, 6:53:00 AM     LOG [LiveReportAgeScheduler] [LIVE_REPORT_AGE] pending=2 overdue=0 oldest=3.5h working (14h wall), inside the 24h',
  // A LOGIN. Every phase that starts, reloads or reconnects a client mints one; the security signal
  // on this service is `Refresh token replay detected`, which is SEVERE and asserted apart.
  `${NEST}[AuthSessionsService] Session opened sid=00000000-0000-4000-8000-000000000001 user=aaaaaaaaaaaaaaaa`,
  `${NEST}[MembersController] [GET_USER_MEMBERS] group=00000000-0000-4000-8000-000000000001 count=5`,
  // The two icons that are SERVED. Both statuses need a fixture: a conditional request answers 304
  // and a rule matching only 200 would break a clean window on a second visit.
  '[200] GET /favicon.ico',
  '[304] GET /favicon.ico',
  '[200] GET /apple-touch-icon.png',
  '[304] GET /apple-touch-icon.png',
  `${NEST}[InvitationsController] [PENDING][pending-0a1b2c3d] No active membership for 00000000-0000-4000-8000-000000000001:web-a-b`,
  // The precomposed spelling is the one Canari deliberately does not serve, so its 404 stays benign.
  '[404] GET /apple-touch-icon-precomposed.png',
  // Dev's DEBUG narration, read on the first live FLOOR draw (2026-10-25).
  '[Nest] 1  - 10/25/2026, 12:42:19 AM   DEBUG [InternalController] [PRESENCE_AUDIENCE] viewer=f7a9bb80 asked=3 shared=3',
  '[Nest] 1  - 10/25/2026, 12:42:19 AM   DEBUG [InternalPresenceController] [PRESENCE_AUDIENCE] viewer=223bc34e asked=1 shared=1',
  '[Nest] 1  - 10/25/2026, 12:42:30 AM   DEBUG [LiveSegmentsService] [LIVE_GC] 0 live folder(s) in the store',
  '[Nest] 1  - 10/25/2026, 12:42:30 AM   DEBUG [HttpLiveSegmentStore] [LIVE] listing the live folders of the store',
  '[Nest] 1  - 10/25/2026, 12:42:30 AM   DEBUG [ChannelService] [UNREAD] user=f7a9bb80 salons=2 unread=0 muted=0',
  '[Nest] 1  - 10/25/2026, 12:42:30 AM   DEBUG [GroupMembership] [GROUP_ENROL] group=8c9fea93 user=c71e1a5b admitted 812 ms before enrolment - arrival recorded on the interval',
];
for (const l of BENIGN_CASES) {
  const ok = matches(BENIGN_RULES, l) && !matches(NOTABLE_RULES, l);
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} benign       ${l.slice(-72)}`);
}

const NOTABLE_CASES = [
  // THE FAILED RELEASE, WHICH IS NOT THE FAILED ACQUISITION. The Lua script deletes the key only if
  // this device still owns it, so a false means the value changed underneath - the 30 s TTL expired
  // mid-Add, or another device took it. That is a slow or stuck commit, and it must not ride into
  // BENIGN on the back of its `acquired=false` twin: the two share a tag and nothing else.
  `${NEST}[LocksController] [RELEASE_LOCK] group=00000000-0000-4000-8000-000000000001 owner=a:web-a-b released=false`,
  // ... and in #2426's shape WITHOUT the owed flag: a slow Add whose TTL expired under it.
  `${NEST}[LocksController] [RELEASE_LOCK] group=00000000-0000-4000-8000-000000000001 owner=a:web-a-b released=false by=token via=jwt`,
  `${NEST}[LocksController] [RELEASE_LOCK] group=00000000-0000-4000-8000-000000000001 owner=a:web-a-b released=false by=owner-legacy via=push`,
  // THE TWO BOOT LINES THAT ARE NOT THE ROUTE TABLE: a capability whose absence nothing else would
  // reveal, and a deletion pass crossing whatever window it lands in.
  `${NEST}[AppController] [FIREBASE] Admin SDK initialized`,
  `${NEST}[AppController] [CRON] initial sweep: running every GC job once`,
  `${NEST}[AppController] [CRON] initial sweep: done`,
  // THE ONE LINE A RESTART IS WORTH. Its 106 companions are BENIGN above; if this ever moved with
  // them, a service could restart under a check and no bucket would say so.
  `${NEST}[NestApplication] Nest application successfully started +1ms`,
  // THE REST OF THAT BOOT - core-service saying what it came up WITH. Notable for the restart line's
  // reason and dirty until 2026-08-24, when the v0.14.4 deploy landed seconds before DEL-2's window.
  `${NEST}[LydiaPaymentProvider] Lydia configured: no (https://homologation.lydia-app.com)`,
  `${NEST}[UsersService] unaccent + pg_trgm extensions ready`,
  // THE OTHER HALF of the `No message queued` warning: recipients existed and every one was offline,
  // so a 60-second rendezvous will expire with nothing answering it. Shown, never fatal.
  `${NEST}[MessagingService] [SEND][send-65d68721] No message queued after validation - recipients=2 durable=false - every recipient device is offline and this frame is transport-only`,
  // A DISMISSAL MARKER MOVING. It is the one row a group's purge must not take, so both directions
  // are visible whenever they happen - and ONLY when they happen. The no-op spellings are in
  // BENIGN_CASES; separating them is what stopped a two-device re-add claiming two events.
  `${NEST}[MembersController] [DISMISS] user=aaaaaaaa group=g recorded=1`,
  `${NEST}[MembersController] [UNDISMISS] user=aaaaaaaa group=g lifted=1`,
  `${NEST}[MessagingService] [HISTORY_REQ][history-req-fcd21c9c] FORWARDED target=a:web-a-b group=g requester=c:web-c-d`,
  `${NEST}[MessagingService] [HISTORY_REQ][history-req-13bea09c] NO_PEER_ONLINE group=g requester=a:web-a-b`,
  `${NEST}[MessagingService] [SEND][send-85d25af2] TRANSPORT_SKIPPED_OFFLINE count=1 group=g - no row, no push: the rendezvous would expire first`,
  'Listening on http://0.0.0.0:3000',
  // The same boot, in the shape media-service prints. It is a separate case because it is a
  // separate rule: the line above is anchored at `Listening on http` and cannot match a bare port.
  '[media-service] Listening on :3011',
  // The hourly backlog report. Its identifiers are anonymised here for the same reason as every
  // other case in this file: the real line names real devices, and this file is committed.
  `${NEST}[AppController] [CRON] reportQueueDepth: 1078 frame(s) queued, heaviest 5: web-a-b=189/0.2MB web-c-d=86/0.4MB`,
  // THE SECRET SCAN. Notable and not benign: whether the public host was scanned during a run is
  // worth reading, even though every one of these was answered `404` and nothing was served.
  // Verbatim from the pass-2 window of the MSG x5 of 2026-08-15, which is the run they made dirty.
  '[404] GET /.env',
  '[404] GET /.env.production',
  '[404] GET /.git/HEAD',
  '[404] GET /credentials.json',
  '[404] GET /service-account.json',
  '[404] GET /bundle.js',
  '[404] GET /static/js/main.js',
  // THE CMS SWEEP, verbatim from the TYPE run of 2026-08-16 - four stacks in one burst, all 404.
  // One fixture per stack, because the rule is one alternation and a stack with no fixture is a
  // branch that can rot.
  '[404] GET /administrator/manifests/files/joomla.xml',
  '[404] HEAD /wp-login.php',
  '[404] HEAD /_ignition/health-check',
  '[404] HEAD /_next/webpack-hmr',
  '[404] GET /media/system/js/core.js',
  '[404] GET /language/en-GB/en-GB.xml',
  // THE ONE DELETE IN THE PRODUCT THAT LEAVES NO TOMBSTONE, both of its forms. MUT-8 produces the
  // plain one and MUT-9 the moderated one, and the two are separate fixtures because the difference
  // between them - who destroyed whose message - is the whole value of the line.
  `${NEST}[ChannelService] [CHANNEL] message deleted channel=00000000-0000-4000-8000-000000000001 message=00000000-0000-4000-8000-000000000002 by=a1b2c3d4`,
  `${NEST}[ChannelService] [CHANNEL] message deleted channel=00000000-0000-4000-8000-000000000001 message=00000000-0000-4000-8000-000000000002 by=a1b2c3d4 (moderation)`,
  // ALL THREE LEVELS, because the rule names them and a fourth would be a product change this must
  // notice rather than absorb. MENTION-2 and MENTION-3 set these, and until they ran no check ever
  // had - which is why an entire phase read SERVER NOT CLEAN for its own four lines.
  `${NEST}[ChannelService] [CHANNEL_PUSH] level set channel=00000000-0000-4000-8000-000000000001 user=a1b2c3d4 level=mentions`,
  `${NEST}[ChannelService] [CHANNEL_PUSH] level set channel=00000000-0000-4000-8000-000000000001 user=a1b2c3d4 level=none`,
  `${NEST}[ChannelService] [CHANNEL_PUSH] level set channel=00000000-0000-4000-8000-000000000001 user=a1b2c3d4 level=all`,
  // THE RECOVERY THAT LETS A PRIVATE SALON WITH AN EMPTY ALLOWLIST BE REPAIRED. It is the one line
  // saying the read was served to someone the allowlist does not hold, so it must never be silent -
  // a fallback whose rate cannot be measured is a fallback nobody knows is load-bearing. COMM-23
  // flips a public salon private, which is the gesture that produces it.
  `${NEST}[ChannelService] [CHANNEL_ACCESS] settings served to manager a1b2c3d4 outside the allowlist of 00000000-0000-4000-8000-000000000001`,
  // ONE PER APP START, so any phase that relaunches the phone emits them - MENTION-3 arms it
  // twice and produced exactly two. It is the row that decides where a push can land.
  `${NEST}[PushController] [PUSH_REGISTER] user=a1b2c3d4 device=tauri-a1b2c3d4-0000 platform=android`,
];
// MALFORMED ADD-LOCK LINES ARE NEITHER (#2426's shapes, pinned by their controls): a flag or a number
// the server does not write must surface as unexplained, never ride a rule written for the real one.
for (const l of [
  `${NEST}[LocksController] [RELEASE_LOCK] group=00000000-0000-4000-8000-000000000001 owner=a:web-a-b released=false by=token via=jwt owed=1`,
  `${NEST}[LocksController] [RELEASE_LOCK] group=00000000-0000-4000-8000-000000000001 owner=a:web-a-b released=false by=token via=jwt owed=yes`,
  `${NEST}[LocksController] [ADD_LOCK] group=00000000-0000-4000-8000-000000000001 owner=a:web-a-b acquired=false retryAfterMs= via=jwt`,
]) {
  const ok = !matches(BENIGN_RULES, l) && !matches(NOTABLE_RULES, l);
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} malformed    ${l.slice(-72)}`);
}
// AND THE OWED RELEASE IS NOT ALSO NOTABLE: the slow-Add rule must not catch the flagged line.
{
  const owed = `${NEST}[LocksController] [RELEASE_LOCK] group=00000000-0000-4000-8000-000000000001 owner=a:web-a-b released=false by=token via=jwt owed=true`;
  const ok = !matches(NOTABLE_RULES, owed);
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} owed release is not a slow Add`);
}

// THE OVERDUE LIVE REPORT IS NOT BENIGN: the store commitment broken is the report's whole point.
{
  const overdue = '[Nest] 1  - 10/25/2026, 6:53:00 AM   ERROR [LiveReportAgeScheduler] [LIVE_REPORT_AGE] pending=2 overdue=1 oldest=30h working (40h wall): 1 live report(s) past the 24h working-day commitment to the stores - answer them in /admin/moderation';
  const ok = !matches(BENIGN_RULES, overdue);
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} an overdue live report is not benign`);
}

for (const l of NOTABLE_CASES) {
  const ok = matches(NOTABLE_RULES, l);
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} notable      ${l.slice(-72)}`);
}

// A CONFIGURATION THAT FLIPPED IS NOT THE BOOT THAT ANNOUNCED IT, and this is the assertion those
// three rules exist to survive. Each pins the VALUE it was read with, so the boot is forgiven and a
// CHANGE of it is not: `Lydia configured: yes` is the event WP-LYDIA-1 consists of, and `Stripe
// configured: no` is payments silently losing their configuration across a deploy. Both are announced
// exactly once per restart, in one line, with no other record anywhere - so a rule spanning both
// values would delete the only evidence either event will ever produce. Asserted in both directions
// because the comment on the rule claims it, and a claim in a comment is not a property of the code.
for (const [what, line] of [
  ['the Lydia flip this repo is waiting for', `${NEST}[LydiaPaymentProvider] Lydia configured: yes (https://lydia-app.com)`],
  ['the same flip still on homologation', `${NEST}[LydiaPaymentProvider] Lydia configured: yes (https://homologation.lydia-app.com)`],
]) {
  const ok = !matches(NOTABLE_RULES, line) && !matches(BENIGN_RULES, line);
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} unexplained  ${what} is not the boot that announced the old value`);
}

// A SCANNER PATH THAT ANSWERED IS NOT A SCANNER PATH THAT 404ed, and the rule's whole safety
// argument rests on that. `/administrator/` returning 200 on a SvelteKit host would mean something
// is serving a Joomla admin panel from this domain - the single most serious thing this family of
// lines could ever say - so it must fall through to `unexplained` rather than be forgiven as "the
// usual scan". Asserted here because the comment on the rule claims it, and a claim in a comment is
// not a property of the code.
const servedScan = '[200] GET /administrator/';
const scanOk = !matches(NOTABLE_RULES, servedScan) && !matches(BENIGN_RULES, servedScan);
if (!scanOk) failures++;
console.log(`${scanOk ? 'ok  ' : 'FAIL'} unexplained a scanner path that ANSWERED is not the 404 that ignored it`);

// THE ONE THAT MUST NOT BE FORGIVEN BY THE PATTERN THAT FORGIVES ITS SIBLING.
const failedPush = `${NEST}[InternalController] [INTERNAL_PUSH] type=channel user=aaaaaaaaaaaaaaaa sent=0 failed=2`;
const pushOk = !matches(BENIGN_RULES, failedPush) && matches(NOTABLE_RULES, failedPush);
if (!pushOk) failures++;
console.log(`${pushOk ? 'ok  ' : 'FAIL'} notable      a push that FAILED is not the push that succeeded`);

// THE SAME SEPARATION ON THE DEVICE-COUNT QUESTION, and zero is the only value that means anything:
// the caller compares against it and nothing else. A membership still lands, and the key DM behind it
// has nowhere to go - an invitee inside a community whose history they cannot read. Asserted both
// ways because the benign rule pins `count=[1-9]`, and a rule written `count=\d+` would have read
// that outcome as routine.
const noDevices = `${NEST}[InternalController] [INTERNAL_MLS_DEVICES] user=aaaaaaaa count=0`;
const devicesOk = !matches(BENIGN_RULES, noDevices) && matches(NOTABLE_RULES, noDevices);
if (!devicesOk) failures++;
console.log(`${devicesOk ? 'ok  ' : 'FAIL'} notable      an invitee with NO reachable device is not one with devices`);

// A PRIVATE SALON BECOMING PUBLIC, the four lines COMM-24 exists to produce, taken verbatim from its
// window of 2026-08-26. Asserted `notable` and never benign in either direction: the retirement of a
// salon's key group and a change to who may read or write it are the loudest quiet events in this
// service, and a rule that made them benign would erase the only record either leaves.
for (const [what, line] of [
  ['a key group appearing', `${NEST}[ChannelService] [CHANNEL_GRAINE] group ready channel=aaaaaaaa group=bbbbbbbb`],
  ['the same group retired for going public', `${NEST}[ChannelService] [CHANNEL_GRAINE] group retired channel=aaaaaaaa group=bbbbbbbb reason=made_public`],
  ['the access that opened it', `${NEST}[ChannelService] [CHANNEL] access granted channel=aaaaaaaa private=false announced=2`],
  ['the policy it settled on', `${NEST}[ChannelService] [CHANNEL] access updated channel=aaaaaaaa private=false writePolicy=everyone audience=2 mayWrite=2`],
]) {
  const ok = !matches(BENIGN_RULES, line) && matches(NOTABLE_RULES, line);
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} notable      ${what} is reported, never waved through`);
}

// AND THE REASON IS PINNED, because `made_public` is the only one a caller writes today. A salon
// losing its key group for a reason this rig has never seen must arrive under its own name rather
// than pre-forgiven by the rule written for the transition COMM-24 drives.
const retiredOther = `${NEST}[ChannelService] [CHANNEL_GRAINE] group retired channel=aaaaaaaa group=bbbbbbbb reason=members_gone`;
const retiredOk = !matches(BENIGN_RULES, retiredOther) && !matches(NOTABLE_RULES, retiredOther);
if (!retiredOk) failures++;
console.log(`${retiredOk ? 'ok  ' : 'FAIL'} unexplained  a retirement for an UNKNOWN reason is not the one going public`);

// THE ONE THAT STAYS UNEXPLAINED ON PURPOSE, and this assertion is what keeps it that way. COMM-24's
// window carries `served ... published=false base=none active=0 devices=0` one second after its salon
// was created, where nothing has published yet and the answer is ordinary. Pinning that exact shape
// would have closed the row's last dirt - and would also have forgiven the concurrent-join race,
// whose two callers BOTH read an unpublished group and so produce the identical sentence. There is no
// text separating the two, so the shape keeps costing COMM-24 a PASS-DIRTY rather than costing the
// rig the only detector it has for the race.
const servedFresh = `${NEST}[ChannelService] [CHANNEL_GRAINE] served channel=aaaaaaaa user=bbbbbbbb group=cccccccc published=false base=none active=0 devices=0`;
const freshOk = !matches(BENIGN_RULES, servedFresh) && !matches(NOTABLE_RULES, servedFresh);
if (!freshOk) failures++;
console.log(`${freshOk ? 'ok  ' : 'FAIL'} unexplained  an UNPUBLISHED graine read stays visible, race or not`);

// THE SAME SEPARATION ON THE PER-DEVICE HALF, and it needs asserting three times because the family
// fails three different ways and the benign rule pins only the two success words. `sent ` forgives a
// delivery; it must forgive nothing that says the delivery did not happen, the token was dead, or
// the whole capability is absent - the last of which would make every push row in the campaign a
// vacuous pass while every gate stayed green.
for (const [what, line] of [
  ['the send refused', `${NEST}[MessagingService] [SOCIAL_PUSH][social-push-5a2f8d1a] FCM failed user=a device=tauri-a-b-c err=Error`],
  ['a token the provider called dead', `${NEST}[MessagingService] [SOCIAL_PUSH][social-push-5a2f8d1a] deleted invalid token user=a device=tauri-a-b-c`],
  ['the capability absent entirely', `${NEST}[MessagingService] [SOCIAL_PUSH] Firebase not initialized - nothing sent`],
]) {
  const ok = !matches(BENIGN_RULES, line) && matches(NOTABLE_RULES, line);
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} notable      ${what} is not the per-device push that worked`);
}

// SAME SHAPE, ON THE PUBLIC ROUTES. `serving` is the success word and the rule carries it; a public
// read that did NOT serve must stay unexplained, or the bucket that exists to catch a broken public
// page is the bucket that hides it.
const posterMiss = `${NEST}[PosterService] getPublished: no published carte for 00000000-0000-4000-8000-000000000001`;
const posterOk = !matches(BENIGN_RULES, posterMiss);
if (!posterOk) failures++;
console.log(`${posterOk ? 'ok  ' : 'FAIL'} unexplained  a public read that served NOTHING is not the one that served`);

// AND THE SAME SHAPE ON THE 404s. Each guessed path is forgiven by name; a 404 on a route this site
// really does own must stay unexplained, or the bucket that would catch a broken page hides it.
// The two icons joined that list on 2026-08-17, and they are the reason it is worth re-reading when
// an asset ships: their rules used to forgive ANY status because nothing was served at either path.
// Now that both are, a 404 means the file fell out of the build, and forgiving it would silence the
// only evidence of that - on the one surface (a home screen, a tab) nobody checks after a deploy.
for (const ownedMiss of [
  '[404] GET /sitemap.xml',
  '[404] GET /robots.txt',
  '[404] GET /favicon.ico',
  '[404] GET /apple-touch-icon.png',
]) {
  const ownedOk = !matches(BENIGN_RULES, ownedMiss);
  if (!ownedOk) failures++;
  console.log(
    `${ownedOk ? 'ok  ' : 'FAIL'} unexplained  a 404 on a route we DO serve is not a crawler's guess  ${ownedMiss}`
  );
}

// AND THE SCANNER RULE AGAINST THE TWO THINGS IT MUST NOT REACH. `/service-worker.js` is the exact
// path a general `[404] GET /*.js` would have forgiven and SvelteKit really would own it, so it is
// the reason the three bundle guesses are spelt literally; `/chat` is an ordinary route of this
// application, and a 404 on one is the finding this bucket exists to surface.
for (const owned of ['[404] GET /service-worker.js', '[404] GET /chat']) {
  const ok = !matches(BENIGN_RULES, owned) && !matches(NOTABLE_RULES, owned);
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} unexplained  a 404 on a path we could own is not a scanner's guess  ${owned}`);
}

// THE LINE THAT REPLACED THE ONE THIS FILE USED TO PIN. `FALLBACK_MEMBERS_CACHE` was kept out of
// BENIGN because it fired on 100 % of sends and nobody had said that was the design; it wasn't -
// no caller has ever populated `recipients`, so the branch calling itself a cache miss was the
// only path a proto send has (WP-SENDPATH-1a). `MEMBERS_CACHE_REPAIRED` is what remains, and it
// fires ONLY when the reconciliation really added a device the gateway could not reach. It gets no
// rule at all: a defect report that a bucket forgives is a defect report nobody reads.
const repaired = `${NEST}[MessagingService] [SEND][send-33f8f65a] MEMBERS_CACHE_REPAIRED group=00000000-0000-4000-8000-000000000001 added=2 of=5 - these active devices were absent from the gateway routing set and unreachable by it`;
const repairedOk = !matches(BENIGN_RULES, repaired) && !matches(NOTABLE_RULES, repaired);
if (!repairedOk) failures++;
console.log(`${repairedOk ? 'ok  ' : 'FAIL'} unexplained  a routing set that HAD to be repaired is forgiven by nothing`);

// A REPAIR OF THE SAME FAMILY, and the reason it gets no rule either. `kick-stale-device` resets a
// device's membership to pending because its leaf is in the MLS tree and its local state is gone -
// the client only calls it on a DuplicateSignature. GRP's first pass of 2026-08-24 produced exactly
// one, for W2's own device, and no runner claims to arm that shape: until a row names it as its
// subject, it is a loss the server had to repair and it must keep stopping the run. Forgiving it here
// is how it would become invisible.
const kicked = `${NEST}[InvitationsController] [KICK] Reset device web-aaaaaaaaaaaaaaaa-msglwqh6-vegy of user aaaaaaaaaaaaaaaa in group 00000000-0000-4000-8000-000000000001 to pending`;
const kickedOk = !matches(BENIGN_RULES, kicked) && !matches(NOTABLE_RULES, kicked);
if (!kickedOk) failures++;
console.log(`${kickedOk ? 'ok  ' : 'FAIL'} unexplained  a stale leaf the server HAD to kick is forgiven by nothing`);

// A PIN VERIFIER THROWN AWAY ON PURPOSE, WHICH IS STILL NOT A THING TO HIDE. The legacy salt
// migration is correct and it costs the user a re-registration, so it is reported; what a rule cannot
// do is make the SECOND one for an account look like the first, which is why the pattern keeps the
// account in the line rather than collapsing to the sentence.
const pinSalt = `${NEST}[SecurityController] [PIN_SALT] new salt generated for aaaaaaaaaaaaaaaa (legacy=true)`;
const pinOk = matches(NOTABLE_RULES, pinSalt) && !matches(BENIGN_RULES, pinSalt);
if (!pinOk) failures++;
console.log(`${pinOk ? 'ok  ' : 'FAIL'} notable      a legacy PIN salt migration is reported, never waved through`);

// AND THE ONE SERVICE THE CAMPAIGN CANNOT CAUSE. Filed benign because no chat check reaches it, but
// filed at all so a change in its shape is a line somebody reads.
const formations = `[Nest] 1  - 08/14/2026, 12:43:51 PM   DEBUG [InternalUsersController] internal formations listing rows=3`;
const formationsOk = matches(BENIGN_RULES, formations) && !matches(NOTABLE_RULES, formations);
if (!formationsOk) failures++;
console.log(`${formationsOk ? 'ok  ' : 'FAIL'} benign       an internal listing from a service no check touches`);

// AND THE SAME DISPOSITION FOR A DIFFERENT PRODUCT'S QUESTION. Le Cercle asks Canari whether a user
// is a cotisant on every sign-in and session rotation; the campaign neither causes it nor can stop
// it. Pinned as benign - and pinned as NOT notable, because a rule keyed on `[CERCLE]` rather than
// on this sentence would also forgive whatever else that integration ever logs.
const cercle = `${NEST}[PublicController] [CERCLE] cotisant-status assoSlug=cercle sub=aaaaaaaa`;
const cercleOk = matches(BENIGN_RULES, cercle) && !matches(NOTABLE_RULES, cercle);
if (!cercleOk) failures++;
console.log(`${cercleOk ? 'ok  ' : 'FAIL'} benign       another product's inbound cotisant check`);

// AND THE SHARPEST OF THEM ALL, because the two lines come out of the SAME function twelve lines
// apart and differ only in wording. One says a concurrent refresh was tolerated; the other says a
// session was DELETED. A rule written to the service name rather than to the sentence would forgive
// both, and the forgiven one would be a user silently logged out - or a stolen cookie.
const replay = `${NEST}[AuthSessionsService] Refresh token replay detected sid=00000000-0000-4000-8000-000000000001 user=aaaaaaaaaaaaaaaa - session revoked`;
const replayOk = !matches(BENIGN_RULES, replay) && matches(SEVERE_RULES, replay);
if (!replayOk) failures++;
console.log(`${replayOk ? 'ok  ' : 'FAIL'} severe       a revoked session is not the grace window that avoided one`);

// THE ORDINARY END OF A WEB SESSION, AND THE SPELLING IT REPLACED. A browser reloading sends no
// close frame, and until 2026-09-15 the gateway called that an ERROR - so a whole forgiveness list
// existed to stop the campaign's own reloads dirtying every window. The gateway now classifies the
// reset and logs it at `info!`, the list was deleted on 2026-09-22 once all three estates served
// that build, and BOTH halves are asserted here: the new line is benign, and the OLD spelling is
// forgiven by nothing. Only a build from before the change can emit it, and a run against one must
// come out dirty rather than quietly clean.
const wentAway =
  '2026-09-22T00:19:51.859416Z  INFO chat_gateway::handlers: Client went away without a closing handshake';
const reset =
  '2026-08-14T12:45:19.892060Z ERROR chat_gateway::handlers: WebSocket Error from aaaaaaaaaaaaaaaa: WebSocket protocol error: Connection reset without closing handshake';
const resetOk =
  matches(BENIGN_RULES, wentAway) && !matches(BENIGN_RULES, reset) && !matches(NOTABLE_RULES, reset);
if (!resetOk) failures++;
console.log(`${resetOk ? 'ok  ' : 'FAIL'} benign       a client that vanished ends a session, and the old ERROR is excused by nothing`);

// THE PUSH FALLBACK IS NOTABLE, AND THE LINE NEXT TO IT IS NOT. `FCM sent` and `PUSH_DEFERRED` say
// a device was not keeping up; `No push token` says a device never registered one. The first draft
// of the rule matched the bare tag and swallowed both, which is how a real signal ends up in a
// bucket that does not break `clean`.
const fcmSent = `${NEST}[MessagingService] [PUSH_SEND][send-33f8f65a] FCM sent user=a device=tauri-a-b platform=android inlineProto=true`;
const noToken = `${NEST}[MessagingService] [PUSH_SEND][send-33f8f65a] No push token for user=a device=web-a-b`;
const pushSplitOk =
  matches(NOTABLE_RULES, fcmSent) && !matches(NOTABLE_RULES, noToken) && matches(BENIGN_RULES, noToken);
if (!pushSplitOk) failures++;
console.log(`${pushSplitOk ? 'ok  ' : 'FAIL'} notable      the FCM fallback is notable, a missing token is not`);

// THE SAME LOG SITE, FOUR CALLERS, AND THE RULE HAD NAMED ONE. `sendFcmForQueued`
// (`messaging.service.ts:490`) is entered from `send`, from its own deferred retry (`send-…-def`),
// from a Welcome (`welcome-send`) and from a reactivation catch-up (`reactivate`) - so a key spelt
// `send-` made the SAME successful push notable from one entry point and unexplained from three.
// It cost a 5-pass GRP run its first pass on 2026-08-25: thirteen unexplained lines, eleven
// `welcome-send-` and one `reactivate-`, none of them a defect. The BENIGN twin below had already
// been widened for this reason, in an edit that missed this one - which is why the pins are here and
// not in a comment: the live window cannot show it, a caller nobody exercised just never appears.
const fcmCallers = [
  ['a push from a message send', `${NEST}[MessagingService] [PUSH_SEND][send-33f8f65a] FCM sent user=aaaaaaaa device=tauri-a-b platform=android inlineProto=true`, 'notable'],
  ['a push from its own deferred retry', `${NEST}[MessagingService] [PUSH_SEND][send-33f8f65a-def] FCM sent user=aaaaaaaa device=tauri-a-b platform=android inlineProto=true`, 'notable'],
  ['a push from a Welcome', `${NEST}[MessagingService] [PUSH_SEND][welcome-send-33f8f65a] FCM sent user=aaaaaaaa device=tauri-a-b platform=android inlineProto=true`, 'notable'],
  // A COMMIT ADMITTING A NEWCOMER, and a send queueing it before it has joined (user, 2026-09-28).
  ['a commit admitting a device added while dead', `${NEST}[MessagingService] [COMMIT][commit-33f8f65a] ADMITS group=00000000-0000-4000-8000-000000000001 atEpoch=6 devices=aaaaaaaa:tauri-a-b`, 'notable'],
  ['a send queueing an admitted pending device', `${NEST}[MessagingService] [SEND][send-33f8f65a] PENDING_ADMITTED group=00000000-0000-4000-8000-000000000001 frameEpoch=6 devices=tauri-a-b@6`, 'notable'],
  ['an invitee enrolled by the commit that adds it', `${NEST}[MessagingService] [ADD_MEMBER][commit-1cb82c50] ENROLLED by commit group=00000000-0000-4000-8000-000000000001 user=c71e1a5b committer=f7a9bb80 decidedBy=invitation`, 'notable'],
  ['control: an ENROLLED line with more after it is read again', `${NEST}[MessagingService] [ADD_MEMBER][commit-1cb82c50] ENROLLED by commit group=00000000-0000-4000-8000-000000000001 user=c71e1a5b committer=f7a9bb80 decidedBy=invitation and then failed`, 'unexplained'],
  // AN ENROLMENT DATED BY ITS BASE EPOCH ALONE IS NEVER BENIGN: it stays visible (the epoch rule), and
  // ADM-3 and ADM-10 count it as a failure through `undatedAdmissions` (the ADM-3c rule).
  ['control: an enrolment dated by its base epoch alone is not benign (ADM-3c)', `${NEST}[MessagingService] [ADD_MEMBER][commit-1cb82c50] ENROLLED by commit group=00000000-0000-4000-8000-000000000001 user=c71e1a5b committer=f7a9bb80 decidedBy=base_epoch`, 'notable'],
  ['control: the pre-#2505 ENROLLED line, naming no decision, is read again', `${NEST}[MessagingService] [ADD_MEMBER][commit-1cb82c50] ENROLLED by commit group=00000000-0000-4000-8000-000000000001 user=c71e1a5b committer=f7a9bb80`, 'unexplained'],
  // A REMOVAL'S COMMIT QUEUED TO THE REMOVED DEVICE, and an addressed history answer (1.4.x).
  ['a removal commit queued to the parting device', `${NEST}[MessagingService] [COMMIT][commit-19b43467] PARTING group=2719fb2f removes=1 - commit also queued to 1 removed device(s): 223bc34e:web-223bc34e`, 'notable'],
  ['a removal commit that reached no parting device', `${NEST}[MessagingService] [COMMIT][commit-19b43467] PARTING group=2719fb2f removes=1 - commit also queued to 0 removed device(s)`, 'notable'],
  ['an addressed send narrowed to its reader', `${NEST}[MessagingService] [SEND][send-4acf9899] ADDRESSED group=00000000-0000-4000-8000-000000000001 matched=1 of 1 addressed, 3 member device(s) not addressed: 2`, 'notable'],
  ['an addressed conversation answer', `${NEST}[MessagingService] [SEND][send-4acf9899] ADDRESSED_CONVERSATION group=00000000-0000-4000-8000-000000000001 to=web-aaaa-mvn2mqtk-3phn - every addressee declared addressed-history-1`, 'notable'],
  ['control: a PARTING line with more after it is read again', `${NEST}[MessagingService] [COMMIT][commit-19b43467] PARTING group=2719fb2f removes=1 - commit also queued to 1 removed device(s): a:b and then failed`, 'unexplained'],
  // AND THE REFUSAL TWIN, a `warn` - a device a commit named and the server would not record is a
  // newcomer left out of every frame until it joins, and nothing forgives it.
  ['an admission the server refused is forgiven by nothing', `${NEST}[MessagingService] [COMMIT][commit-33f8f65a] ADMIT_REFUSED group=00000000-0000-4000-8000-000000000001 device=aaaaaaaa:tauri-a-b reason=no_key_package`, 'unexplained'],
  // A TOKEN BEING STORED IS NOT A NOTIFICATION BEING SENT. The handler 400s when the body carries
  // neither token, so this line always means a write happened and there is nothing to decide.
  // THE TURN METER'S HOURLY REPORT AS THE SERVER SPELLS IT, with the findings it must not swallow.
  // (The commit-rate report is no row's: `srvReport` lifts it out, pinned below and in
  // `archive/commitreport-selftest.mjs`.)
  ['the TURN meter under budget', `${NEST}[CallsService] [TURN-METER] 2026-10 (UTC calendar month): 0.62/950 GB metered egress (0.1%) - TURN available`, 'notable'],
  ['the TURN meter reading its dataset limits', `${NEST}[TurnUsageMeter] [ICE] TURN dataset limits: maxDuration=2764800s notOlderThan=2764800s`, 'notable'],
  ['control: unreadable cached TURN limits are a finding', `[Nest] 1  - 10/25/2026, 5:58:30 PM   ERROR [TurnUsageMeter] [ICE] cached TURN dataset limits are unreadable (x) - re-reading`, 'unexplained'],
  ['the TURN meter read in bytes',`[Nest] 1  - 08/14/2026, 12:43:51 PM   DEBUG [TurnUsageMeter] [ICE] TURN meter 2026-10: 615362488 egress bytes (account-wide)`, 'notable'],
  ['control: the TURN budget reached is a finding', `[Nest] 1  - 08/14/2026, 12:43:51 PM   ERROR [CallsService] [TURN-METER] 2026-10 (UTC calendar month): 951.00/950 GB metered egress (100.1%) - BUDGET REACHED, TURN is withheld from every call`, 'unexplained'],
  ['a device rotating its push token is routine', `${NEST}[PushController] [PUSH_REFRESH] user=aaaaaaaa device=tauri-a-b fcm=true voip=false`, 'benign'],
  // EACH ITEM IS ACCUSED ONCE (migration 049): the daily count of what a report already accused, and
  // an accused item leaving the report, are the estate's - notable. The accusations stay findings.
  ['the daily count of conversations already accused', `${NEST}[AppController] [CRON] reportSingleHolderGroups: daily summary - 14 conversation(s) with fewer than two holders already accused, unchanged since 2026-11-13T08:00:00.000Z (first accused 2026-11-13T08:00:00.000Z); a new item or a changed state is accused on the hour it appears`, 'notable'],
  ['the daily count of stranded devices, zero', `${NEST}[AppController] [CRON] reportStrandedDeviceMemberships: daily summary - 0 stranded device(s) already accused`, 'notable'],
  ['an accused stale base leaving the report', `${NEST}[AppController] [CRON] reportStaleExternalJoinBases: 1 item(s) accused earlier are no longer reported (healed, or gone with their group) and leave the ledger: g1(base 3/4, head commit recorded, accused 2026-11-13T08:00:00.000Z)`, 'notable'],
  ['control: a device accused once is still a finding', `[Nest] 1  - 08/14/2026, 12:43:51 PM    WARN [AppController] [CRON] reportStrandedDeviceMemberships: 1 device(s) hold a roster seat with no Welcome ever queued and no kick recorded - they were registered as members and never added to the MLS group, so they receive nothing and notify nothing (not accused before in this state; 2 device(s) accused earlier, unchanged). Oldest 1: tauri-a-b@g1(2026-11-01T00:00:00.000Z)`, 'unexplained'],
];
for (const [name, line, want] of fcmCallers) {
  const got = matches(NOTABLE_RULES, line) ? 'notable' : matches(BENIGN_RULES, line) ? 'benign' : 'unexplained';
  check(`${want.padEnd(11)}  ${name}`, got, want);
}

// THE INVITE-AND-JOIN FAMILY, seventeen unexplained lines on GRP's window of 2026-08-23 and the
// first phase in the campaign to build a group by LINK. Every pair below is one tag whose two
// spellings must land in opposite buckets - which is the only thing that can go wrong here, and it
// cannot be seen on a live window: a swallowed refusal just makes the pile SMALLER.
const invite = [
  // The capability is minted, and nothing has changed for anybody yet.
  ['an invite created is not an invite accepted', `${NEST}[InvitationsController] [GROUP_INVITE] created group=00000000-0000-4000-8000-000000000001 by=aaaaaaaa`, 'benign'],
  // Somebody became a member. This is the line that changes who can read the group.
  ['a join admits a person and says how many devices came with them', `${NEST}[InvitationsController] [GROUP_INVITE] accepted group=00000000-0000-4000-8000-000000000001 user=aaaaaaaa devices=2`, 'notable'],
  // The landing page resolving a token to a group name, anonymous and read-only, at DEBUG.
  // The last step of a join...
  ['a membership going active is the end of a join', `${NEST}[MessagingService] [MEMBERSHIP_ACTIVE] group=00000000-0000-4000-8000-000000000001 device=aaaaaaaa:web-aaaaaaaa-msglwqh6-vegy`, 'benign'],
  // ...and the branch twenty lines above it in the same function, which wears the SAME tag and means
  // a device that believes it joined will never be routed to.
  ['a membership REFUSED is not a membership active', `${NEST}[MessagingService] [MEMBERSHIP_ACTIVE] REFUSED group=00000000-0000-4000-8000-000000000001 device=aaaaaaaa:web-aaaaaaaa-msglwqh6-vegy reason=no_key_package`, 'notable'],
  // A membership destroyed. Both counts at zero is a removal that found nothing, not a quiet success.
  ['a member removed is reported whatever the counts say', `${NEST}[MembersController] [REMOVE_MEMBER] group=00000000-0000-4000-8000-000000000001 user=aaaaaaaa redisRemoved=0 deviceMembershipsDeleted=0`, 'notable'],
  // Rare, deliberate, and visible to every member at once.
  ['a rename is a change every member sees', `${NEST}[GroupsController] [RENAME_GROUP] group=00000000-0000-4000-8000-000000000001 newName="a name"`, 'notable'],
  // THE WELCOME PROTOCOL: the ask and the per-member walk are chatter...
  ['a welcome request arriving is not an outcome', `${NEST}[MessagingService] [WELCOME_REQ][welcome-req-81fb5450] START group=00000000-0000-4000-8000-000000000001 requester=aaaaaaaa:web-aaaaaaaa-msglwqh6-vegy members=3`, 'benign'],
  ['a candidate being weighed is not an outcome', `${NEST}[MessagingService] [WELCOME_REQ][welcome-req-81fb5450] Candidate=aaaaaaaa:web-aaaaaaaa-msglwqh6-vegy online=false`, 'benign'],
  // ...and the four outcomes are not. `NO_PEER_ONLINE` is a device that cannot decrypt anything
  // until somebody comes back; `REDIS_EMPTY`/`DB_FALLBACK` are the primary path having failed.
  ['a welcome forwarded is an outcome', `${NEST}[MessagingService] [WELCOME_REQ][welcome-req-81fb5450] FORWARDED target=bbbbbbbb:web-bbbbbbbb-msglwqh6-vegy group=00000000-0000-4000-8000-000000000001 requester=aaaaaaaa:web-aaaaaaaa-msglwqh6-vegy`, 'notable'],
  ['a welcome nobody can answer is an outcome', `${NEST}[MessagingService] [WELCOME_REQ][welcome-req-81fb5450] NO_PEER_ONLINE group=00000000-0000-4000-8000-000000000001 requester=aaaaaaaa:web-aaaaaaaa-msglwqh6-vegy - stored in Redis, FCM sent to peers`, 'notable'],
  ['the routing cache answering nothing is a fallback, not a path', `${NEST}[MessagingService] [WELCOME_REQ][welcome-req-81fb5450] REDIS_EMPTY - falling back to DB for group=00000000-0000-4000-8000-000000000001`, 'notable'],
  // THE PREKEY POOL, BOTH DIRECTIONS, AND THEY ARE NOT THE SAME KIND OF EVENT. Publishing refills
  // the pool and is high-volume chatter; pruning EMPTIES it, one id per Welcome the device consumed,
  // and the failure it leads to - a device nobody can add to a group any more - arrives as a
  // silence. DEL-7's cold start printed `deleted=12` and it was the only unexplained line in the
  // window, 2026-08-24.
  ['refilling the prekey pool is chatter', `${NEST}[DevicesController] [REGISTER_PREKEYS] user=aaaaaaaa device=web-aaaaaaaa-msglwqh6-vegy count=50`, 'benign'],
  ['spending the prekey pool is reported, with its count', `${NEST}[DevicesController] [PRUNE_PREKEYS] user=aaaaaaaa device=tauri-aaaaaaaa-msglwqh6-vegy deleted=12`, 'notable'],
  // A prune that deleted NOTHING is still the shape worth seeing: the device named ids the server
  // did not have, which is the two sides disagreeing about what was spent.
  ['a prune that found nothing is reported too', `${NEST}[DevicesController] [PRUNE_PREKEYS] user=aaaaaaaa device=tauri-aaaaaaaa-msglwqh6-vegy deleted=0`, 'notable'],
];
for (const [name, line, want] of invite) {
  const got = matches(NOTABLE_RULES, line) ? 'notable' : matches(BENIGN_RULES, line) ? 'benign' : 'unexplained';
  check(`${want.padEnd(11)}  ${name}`, got, want);
}

// AND THE ONE THIS FAMILY DELIBERATELY LEAVES ALONE. A member key that does not parse is corruption
// in the routing set itself; `unexplained` breaks `clean`, which is exactly where a run should stop.
const malformed = `${NEST}[MessagingService] [WELCOME_REQ][welcome-req-81fb5450] Malformed group member entry='nonsense' group=00000000-0000-4000-8000-000000000001`;
const malformedOk = !matches(BENIGN_RULES, malformed) && !matches(NOTABLE_RULES, malformed);
if (!malformedOk) failures++;
console.log(`${malformedOk ? 'ok  ' : 'FAIL'} unexplained a malformed member entry is forgiven by nothing`);

// THE NO-TOKEN RULE IS KEYED ON ITS LOG SITE, NOT ON ONE CALLER - and the pin that survives it.
// `messaging.service.ts:414` is reached by `send-`, `welcome-send-` and `reactivate-`; the rule
// named `send-` alone, so the same decision about the same device read benign from one caller and
// unexplained from another. Widening the prefix must not widen `device=(web|ios)-`: a WEB device
// has no FCM token by construction, an ANDROID one that has none is a phone nobody can reach.
const welcomeNoToken = `${NEST}[MessagingService] [PUSH_SEND][welcome-send-81fb5450] No push token for user=aaaaaaaa device=web-aaaaaaaa-msglwqh6-vegy`;
const androidNoToken = `${NEST}[MessagingService] [PUSH_SEND][welcome-send-81fb5450] No push token for user=aaaaaaaa device=tauri-aaaaaaaa-msglwqh6-vegy`;
const prefixOk =
  matches(BENIGN_RULES, welcomeNoToken) &&
  !matches(BENIGN_RULES, androidNoToken) &&
  !matches(NOTABLE_RULES, androidNoToken);
if (!prefixOk) failures++;
console.log(`${prefixOk ? 'ok  ' : 'FAIL'} benign       any caller may lack a web token, no android device may`);

// THE REST OF A BOOT, and the third-party warning that rides in with it. The route table was
// classified from a window that started mid-deploy; the deploy of 2026-08-24 landed at the top of
// one instead and the same single boot arrived with six shapes nobody had seen.
const boot = [
  ['nest announcing itself', `${NEST}[NestFactory] Starting Nest application...`, 'benign'],
  ['a module finishing its wiring', `${NEST}[InstanceLoader] TypeOrmCoreModule dependencies initialized +38ms`, 'benign'],
  // EVERY KAFKA SPELLING IS UNEXPLAINED NOW, AND THAT IS THE POINT. These six lines were forgiven
  // while chat-delivery connected a Kafka transport and chat-gateway consumed `post.created`. Both
  // went on 2026-08-31 along with the broker, so no service can print any of them: a rule still
  // forgiving them would forgive whatever RE-INTRODUCED a transport, silently, in a window nobody
  // reads twice. The kafkajs warning goes with them - the package is in no `package.json` at all.
  ['a microservice starting where none should', `${NEST}[NestMicroservice] Nest microservice successfully started +1ms`, 'unexplained'],
  ['a consumer group being joined', `${NEST}[ServerKafka] INFO [ConsumerGroup] Consumer has joined the group {"timestamp":"2026-08-21T20:06:21.247Z","groupId":"chat-delivery-consumer-server"}`, 'unexplained'],
  ['a kafka consumer coming up', `${NEST}[ServerKafka] INFO [Consumer] Starting {"timestamp":"2026-08-23T23:20:57.602Z","logger":"kafkajs","groupId":"chat-delivery-consumer-server"}`, 'unexplained'],
  // kafkajs 2.2.4 scheduled its throttle check at `this.throttledUntil - Date.now()` with
  // `throttledUntil = -1`, so the delay was minus the wall clock. Three lines, once per process.
  ["kafkajs's negative throttle timer", '(node:1) TimeoutNegativeWarning: -1787527257599 is a negative number.', 'unexplained'],
  ['the clamp it reports', 'Timeout duration was set to 1.', 'unexplained'],
  ['the hint Node prints after it', '(Use `node --trace-warnings ...` to show where the warning was created)', 'unexplained'],
  // A negative timeout of OUR OWN making was never forgiven either, and its case is kept because it
  // is the one this family could still plausibly produce.
  ['a negative timeout that is not the wall clock', '(node:1) TimeoutNegativeWarning: -4200 is a negative number.', 'unexplained'],
];
for (const [name, line, want] of boot) {
  const got = matches(NOTABLE_RULES, line) ? 'notable' : matches(BENIGN_RULES, line) ? 'benign' : 'unexplained';
  check(`${want.padEnd(11)}  ${name}`, got, want);
}

// And a line nobody has classified must match nothing at all, or `unexplained` can never fill.
const stranger = `${NEST}[SomethingService] a sentence no rule has ever seen`;
const strangerOk = !matches(BENIGN_RULES, stranger) && !matches(NOTABLE_RULES, stranger);
if (!strangerOk) failures++;
console.log(`${strangerOk ? 'ok  ' : 'FAIL'} unexplained an unknown line matches no rule`);

// THE ASSOCIATION CMS, twenty-three unexplained lines across a GRP-6 window on 2026-08-24 and the
// reason its server verdict was dirty on five passes out of six while every check inside it passed.
// The rules that forgive them are admitted only because prod is the test server, and the pairs below
// are what keeps that admission narrow: the two spellings that must stay UNEXPLAINED cannot be
// caught on a live window, because a rule grown too wide only makes the pile SMALLER.
const cms = [
  // Reads by an admin, at DEBUG, on routes the campaign owns no subject for.
  ['listing categories is a read', `${NEST}[AssociationCategoriesService] list categories`, 'benign'],
  ['listing poster projects is a read', `${NEST}[PosterService] list poster projects`, 'benign'],
  ['loading one poster layout is a read', `${NEST}[PosterService] get poster project a533b4f1-9c08-48e6-9a23-488be49207b2`, 'benign'],
  // Edits to the same layout. Forgiven because they name a poster, never one of our subjects.
  ['editing a poster layout changes nothing we measure', `${NEST}[PosterService] update poster project a533b4f1-9c08-48e6-9a23-488be49207b2`, 'benign'],
  ['publishing one is the same', `${NEST}[PosterService] publish poster project a533b4f1-9c08-48e6-9a23-488be49207b2`, 'benign'],
  ['and so is withdrawing it', `${NEST}[PosterService] unpublish poster project a533b4f1-9c08-48e6-9a23-488be49207b2`, 'benign'],
  ['reordering an association members is a mutation on an association', `${NEST}[AssociationsService] reorderMembers: 3 members reordered in bcdac607-eed0-4d94-b4f3-f44882897f52`, 'benign'],
  // THE TWO NEAR-MISSES, and the point of this table. `create` names a SUBJECT and `remove` destroys
  // one; both share every other word with the six lines above, so a rule anchored on the service
  // rather than the sentence would have swallowed them silently. Neither has appeared in a window
  // yet, and the day either does it must be a finding and not a forgiven line.
  ['creating a poster names the person who did it', `${NEST}[PosterService] create poster project by aaaaaaaa`, 'unexplained'],
  ['destroying one is never routine', `${NEST}[PosterService] remove poster project a533b4f1-9c08-48e6-9a23-488be49207b2`, 'unexplained'],
];

// THE SESSION/DEVICE PAIR, one function in `auth-sessions.service.ts` writing both, seven lines
// apart, and they must NOT share a bucket. The DEBUG one is the ordinary end of a login and was the
// last unexplained line in the GRP-6 window of 2026-08-24. The WARN one is sessions being DESTROYED
// because two of them claimed one device, and it reaches a reader through the broad `revoke` rule in
// NOTABLE - which is where this pair earns its keep: the new benign rule is spelt to the sentence,
// so widening it to the service would have moved a real revocation into the silent bucket and left
// only the harmless half visible.
const sessionDevice = [
  ['a session learning its device is the end of a login', `${NEST}[AuthSessionsService] Session sid=5d3174de-c729-40f1-8239-8b5005af27f7 bound to device web-aaaaaaaa-msg9s7q3-pvaj`, 'benign'],
  ['a session revoked for claiming a device reaches a reader', `${NEST}[AuthSessionsService] Revoked 2 unreachable session(s) claiming device web-aaaaaaaa-msg9s7q3-pvaj for user=aaaaaaaa - kept sid=5d3174de-c729-40f1-8239-8b5005af27f7`, 'notable'],
];
for (const [name, line, want] of sessionDevice) {
  const got = matches(NOTABLE_RULES, line) ? 'notable' : matches(BENIGN_RULES, line) ? 'benign' : 'unexplained';
  check(`${want.padEnd(11)}  ${name}`, got, want);
}
for (const [name, line, want] of cms) {
  const got = matches(NOTABLE_RULES, line) ? 'notable' : matches(BENIGN_RULES, line) ? 'benign' : 'unexplained';
  check(`${want.padEnd(11)}  ${name}`, got, want);
}

// THE COMMUNITY SURFACE, twelve unexplained lines on every COMM window until 2026-08-25 - the whole
// phase's server traffic, unclassified, because no earlier rung creates a community, invites anybody
// into one, polls in it or deletes it. Read once, named here, and pinned for the two ways it can rot:
// a spelling nobody re-reads, and a rule widened past the sentence it was written for.
const comm = [
  // THE ESTATE. A creation is the line every later sweep descends from; the group it is given is that
  // creation's own chatter, and the read a client does afterwards is one line per workspace load.
  ['a community coming into existence is the line an estate descends from', `${NEST}[ChannelService] [WORKSPACE] create name="A Name With Spaces" slug="a-name" (requested="a-name") by=aaaaaaaa`, 'notable'],
  ['the key group a creation is given is that creation talking', `${NEST}[ChannelService] [WORKSPACE] distribution group workspace=00000000-0000-4000-8000-000000000001 group=00000000-0000-4000-8000-000000000002`, 'benign'],
  // BOTH SPELLINGS OF `published=`, because the unpublished one is the state BEFORE an answer and
  // filing it as dirty would make the ordinary case break `clean` (COMM-22, 74 of them in one run).
  //
  // AND THE EPOCH PAIR THE SERVER ADDED AFTER THESE FIXTURES WERE TAKEN, which is the reason this
  // block is being rewritten rather than extended. The lines here were copied verbatim from
  // production on 2026-08-14; the server started printing `base=` and `active=` later, and because
  // the FIXTURE and the RULE both spoke the old dialect the self-test stayed green while every real
  // seed read on prod fell into `unexplained`. A fixture is only evidence for the sentence the
  // server is actually writing TODAY, so a rule change here is a fixture change too - always.
  ['an unpublished group with no devices is the ordinary state before an answer', `${NEST}[ChannelService] [DISTRIBUTION_GROUP] served workspace=00000000-0000-4000-8000-000000000001 user=aaaaaaaa group=00000000-0000-4000-8000-000000000002 published=false base=none active=4 devices=0`, 'benign'],
  ['and so is a published one with a roster', `${NEST}[ChannelService] [DISTRIBUTION_GROUP] served workspace=00000000-0000-4000-8000-000000000001 user=aaaaaaaa group=00000000-0000-4000-8000-000000000002 published=true base=4 active=4 devices=3`, 'benign'],
  // THE STALE BASE ITSELF, which is what the epochs were printed FOR: `published=true` says a seed
  // exists, `base < active` says the commit gate will refuse it every time (COMM-8). Forgiving this
  // alongside its healthy twin is the exact way a rule "matches too much", so it is pinned in the
  // one bucket that breaks `clean`.
  ['a published seed BEHIND the active epoch is the defect, not the ordinary case', `${NEST}[ChannelService] [DISTRIBUTION_GROUP] served workspace=00000000-0000-4000-8000-000000000001 user=aaaaaaaa group=00000000-0000-4000-8000-000000000002 published=true base=3 active=4 devices=3`, 'unexplained'],
  ['the graine half of the same read is forgiven only when its epochs agree', `${NEST}[ChannelService] [CHANNEL_GRAINE] served channel=00000000-0000-4000-8000-000000000001 user=aaaaaaaa group=00000000-0000-4000-8000-000000000002 published=true base=7 active=7 devices=2`, 'benign'],
  ['and stays visible when they do not', `${NEST}[ChannelService] [CHANNEL_GRAINE] served channel=00000000-0000-4000-8000-000000000001 user=aaaaaaaa group=00000000-0000-4000-8000-000000000002 published=true base=6 active=7 devices=2`, 'unexplained'],
  // THE DELIVERY-SIDE TWIN, a different service and a different field order. It carries `user=` and
  // `devices=` AFTER the epochs, so one regex could never have covered both and the pair has to be
  // pinned separately or half of it rots unnoticed - which is what happened.
  ['the internal read is the same sentence from the other service', `${NEST}[InternalController] [DISTRIBUTION_GROUP] read scope=channel:00000000-0000-4000-8000-000000000001 group=00000000-0000-4000-8000-000000000002 published=true base=9 active=9 user=aaaaaaaa devices=1`, 'benign'],
  ['and it is not forgiven with a base behind the active epoch either', `${NEST}[InternalController] [DISTRIBUTION_GROUP] read scope=channel:00000000-0000-4000-8000-000000000001 group=00000000-0000-4000-8000-000000000002 published=true base=8 active=9 user=aaaaaaaa devices=1`, 'unexplained'],
  // THE SEAT THE SERVER PRINTS SINCE #2358, and the boot's routine lines read on LEAF-REFRESH-2 (2026-11-16, `dev.68983e3`).
  ['a distribution group served with no seat asked is the ordinary read', `${NEST}[ChannelService] [DISTRIBUTION_GROUP] served workspace=00000000-0000-4000-8000-000000000001 user=aaaaaaaa group=00000000-0000-4000-8000-000000000002 published=true base=9 active=9 devices=3 seat=unasked`, 'benign'],
  ['and one for an active seat', `${NEST}[ChannelService] [DISTRIBUTION_GROUP] served workspace=00000000-0000-4000-8000-000000000001 user=aaaaaaaa group=00000000-0000-4000-8000-000000000002 published=true base=9 active=9 devices=3 seat=active`, 'benign'],
  ['a seat part-way through an admission is not the ordinary read', `${NEST}[ChannelService] [DISTRIBUTION_GROUP] served workspace=00000000-0000-4000-8000-000000000001 user=aaaaaaaa group=00000000-0000-4000-8000-000000000002 published=true base=9 active=9 devices=3 seat=pending`, 'unexplained'],
  ['a connection census line is one event per socket', '2026-11-16T02:38:21.553193Z  INFO chat_gateway::frame_census: [WS FRAMES] f7a9bb80:web-f7a9bb80-mwigaj8c-95fz closed after 356s: frames=47 heartbeats=44 bytes=844 largest=82 peakPerMinute=8', 'benign'],
  ['a Welcome answered for an addressable device', `${NEST}[MessagingService] [WELCOME][welcome-send-c2bb79c1] ADDRESSABILITY group=00000000-0000-4000-8000-000000000002 target=f7a9bb80:web-f7a9bb80-mvph014o-yj6l is addressable`, 'benign'],
  ['and for an offline one', `${NEST}[MessagingService] [WELCOME][welcome-send-c2bb79c1] ADDRESSABILITY group=00000000-0000-4000-8000-000000000002 target=f7a9bb80:tauri-f7a9bb80-mwh9w7si-d2hr is offline - the inviter sends it no addressed answer`, 'benign'],
  ['the guidance read of a boot', `${NEST}[HelpSeenService] [HELP_SEEN] read user=f7a9bb80 seen=15`, 'benign'],
  ['the birthday reads of a boot', `${NEST}[BirthdaysService] [BIRTHDAY] own read user=f7a9bb80 set=false`, 'benign'],
  ['and the day\'s celebrants', `${NEST}[BirthdaysService] [BIRTHDAY] today for f7a9bb80: 1 celebrant(s) on 2026-11-16`, 'benign'],
  ['the boot\'s one community read', `${NEST}[ChannelService] [BOOT_READS] user=f7a9bb80 communities=17 (asked 17)`, 'benign'],
  ['the bell\'s renderable types', `${NEST}[PostNotificationsService] [NOTIF] bell of f7a9bb80 for build 1.7.0-alpha.3: 14 renderable type(s)`, 'benign'],
  ['the trends the bell no longer shows', `${NEST}[PostNotificationsService] [TREND] bell: 1 of 2 naming(s) no longer hold, not shown`, 'benign'],
  ['an avatar answered 304 to a signed request is the cache working', `${NEST}[UsersController] [AVATAR] outcome=not-modified status=304 ms=8 target=f7a9bb80 access=signed`, 'benign'],
  ['a push registration queued to end with a sign-out', `${NEST}[SessionPushEndService] [PUSH_SESSION_END] queued user=c71e1a5b device=unnamed session=5e0886a4 cause=logout`, 'benign'],
  ['its first pass', `${NEST}[SessionPushEndService] [PUSH_SESSION_END] first pass done user=c71e1a5b device=unnamed session=5e0886a4 cause=logout removed=0 stale=none - final pass at 2026-11-16T03:05:37.000Z, once every access token of the session expired`, 'benign'],
  ['and its closing pass', `${NEST}[SessionPushEndService] [PUSH_SESSION_END] ended user=c71e1a5b device=web-c71e1a5b-mwim4yhi-wuiu session=5e0886a4 cause=logout removed=0 stale=none attempts=0`, 'benign'],
  ['a push registration that was NOT ended is not', `${NEST}[SessionPushEndService] [PUSH_SESSION_END] the push registration was NOT ended user=c71e1a5b device=unnamed session=5e0886a4 cause=logout attempts=3 error=timeout`, 'unexplained'],
  ['an avatar that was unavailable is not', `${NEST}[UsersController] [AVATAR] outcome=unavailable status=503 ms=8 target=f7a9bb80 access=signed`, 'unexplained'],
  // THE GRANT PAIR, the community twin of `[GROUP_INVITE]` above and split the same way: the preview
  // is an anonymous read, the acceptance is a person who can now read the community's traffic.
  ['a channel invite preview is a read', `[Nest] 1  - 08/14/2026, 12:43:51 PM   DEBUG [InternalInvitesController] internal channel invite preview token=fVcgu-Y-`, 'benign'],
  ['an invite minted says what it revoked', `${NEST}[ChannelService] [INVITE] created workspace=00000000-0000-4000-8000-000000000001 by=aaaaaaaa expiresAt=never maxUses=unlimited replaced=0`, 'notable'],
  ['an invite with a limit is the same event, not a new one', `${NEST}[ChannelService] [INVITE] created workspace=00000000-0000-4000-8000-000000000001 by=aaaaaaaa expiresAt=2026-09-01T00:00:00.000Z maxUses=5 replaced=2`, 'notable'],
  ['a join admits a person to everything the community says', `${NEST}[ChannelService] [INVITE] accepted workspace=00000000-0000-4000-8000-000000000001 user=aaaaaaaa voucher=no`, 'notable'],
  ['control: the pre-voucher spelling only a stale bundle prints stays visible', `${NEST}[ChannelService] [INVITE] accepted workspace=00000000-0000-4000-8000-000000000001 user=aaaaaaaa`, 'unexplained'],
  ['the standing of a new community creator', `${NEST}[ChannelService] [WORKSPACE] creator standing workspace=00000000-0000-4000-8000-000000000001 manage=true moderate=true manageChannels=true`, 'notable'],
  ['a role granted to a member', `${NEST}[ChannelService] [WORKSPACE] role set workspace=00000000-0000-4000-8000-000000000001 target=bbbbbbbb role="Administrateur" by=aaaaaaaa`, 'notable'],
  ['control: a role set but not announced is a failure, not narration', `${NEST}[ChannelService] [WORKSPACE] role set but not announced workspace=00000000-0000-4000-8000-000000000001 target=bbbbbbbb: boom`, 'unexplained'],
  // alpha.5's salon rows (RM-4..6, 2026-10-26): an entitlement's FIRST verdict of true, and a role's
  // permission edited then announced. A false verdict, a flip, and holders left untold stay visible.
  ['a first entitlement verdict', `${NEST}[InternalDistributionEntitlementController] [DISTRIBUTION_GROUP] entitlement workspace=eeb55c91-23a5-44e5-8f81-8c75f083610f user=f7a9bb80 entitled=true (first evaluation)`, 'notable'],
  ['... for a salon too', `${NEST}[InternalDistributionEntitlementController] [DISTRIBUTION_GROUP] entitlement channel=d4baea46-7971-4739-a2ad-de419dd462bc user=f7a9bb80 entitled=true (first evaluation)`, 'notable'],
  ['control: a first verdict of false stays visible', `${NEST}[InternalDistributionEntitlementController] [DISTRIBUTION_GROUP] entitlement workspace=eeb55c91-23a5-44e5-8f81-8c75f083610f user=f7a9bb80 entitled=false (first evaluation)`, 'unexplained'],
  ['control: a flip stays visible', `${NEST}[InternalDistributionEntitlementController] [DISTRIBUTION_GROUP] entitlement workspace=eeb55c91-23a5-44e5-8f81-8c75f083610f user=f7a9bb80 entitled=true (was false)`, 'unexplained'],
  ["a role's permission granted", `${NEST}[ChannelService] [ROLE] granted channel.manage role=72f19c26-9f8f-470c-9357-59acffa9efa6 by=f7a9bb80 perms=4`, 'notable'],
  ['... and its holders told', `${NEST}[ChannelService] [ROLE] standing announced role=72f19c26-9f8f-470c-9357-59acffa9efa6 holders=1 verdicts=1`, 'notable'],
  ['control: holders left untold stay visible', `${NEST}[ChannelService] [ROLE] permissions saved but holders not told role=72f19c26-9f8f-470c-9357-59acffa9efa6 holders=1: boom`, 'unexplained'],
  ['a departure begun by its first eviction', `${NEST}[ChannelService] [KEY_DISTRIBUTION] key distribution cut scope=channel:00000000-0000-4000-8000-000000000003 user=bbbbbbbb reason=removed_from_channel memberships=1 routes=1 queued=0 departure=1`, 'notable'],
  ['control: a cut that named no departure stays visible', `${NEST}[ChannelService] [KEY_DISTRIBUTION] key distribution cut scope=channel:00000000-0000-4000-8000-000000000003 user=bbbbbbbb reason=removed_from_channel memberships=1 routes=1 queued=0 departure=none`, 'unexplained'],
  ['the admission a key group commit asked for', `${NEST}[MessagingService] [COMMIT][commit-16f0f945] ADMITS_ASKED group=00000000-0000-4000-8000-000000000002 channel=00000000-0000-4000-8000-000000000003 people=1 entitled=1`, 'notable'],
  // THE POLL TRIPLET. Two are content; the third ends the thing and turns every further vote into a
  // 403, which is the whole subject of COMM-15.
  ['posting a poll is content', `${NEST}[ChannelService] [POLL] created channel=00000000-0000-4000-8000-000000000003 message=00000000-0000-4000-8000-000000000004 options=3 endsAt=none`, 'benign'],
  ['voting in one is a write into that content', `${NEST}[ChannelService] [POLL] vote channel=00000000-0000-4000-8000-000000000003 message=00000000-0000-4000-8000-000000000004 user=aaaaaaaa options=1`, 'benign'],
  ['retracting a vote is still a vote', `${NEST}[ChannelService] [POLL] vote channel=00000000-0000-4000-8000-000000000003 message=00000000-0000-4000-8000-000000000004 user=aaaaaaaa options=0`, 'benign'],
  ['closing one is an authority acting on a message', `${NEST}[ChannelService] [POLL] closed channel=00000000-0000-4000-8000-000000000003 message=00000000-0000-4000-8000-000000000004 by=aaaaaaaa`, 'notable'],
  // THE DESTRUCTION PAIR, and the reason the four reasons are spelt out rather than matched loosely.
  ['a community destroyed states what went with it', `${NEST}[ChannelService] [WORKSPACE] hard delete workspace=00000000-0000-4000-8000-000000000001 channels=2 privateGroups=0 reason=admin_deleted`, 'notable'],
  ['the last member leaving destroys it too', `${NEST}[ChannelService] [WORKSPACE] hard delete workspace=00000000-0000-4000-8000-000000000001 channels=2 privateGroups=1 reason=last_member_left`, 'notable'],
  // A FIFTH REASON WOULD BE A NEW CALLER NOBODY HAS CLASSIFIED, and that is a finding, not noise.
  ['a reason no caller writes is unexplained on purpose', `${NEST}[ChannelService] [WORKSPACE] hard delete workspace=00000000-0000-4000-8000-000000000001 channels=2 privateGroups=0 reason=something_new`, 'unexplained'],
  ['and the act names who asked and how many lost a room', `${NEST}[ChannelService] [WORKSPACE] delete workspace=00000000-0000-4000-8000-000000000001 slug="a-name" by=aaaaaaaa members=2`, 'notable'],
  // THE TWO SCANNER FAMILIES ADDED WITH THEM, and the near-miss that keeps the second one honest:
  // `/api/` is a namespace this application OWNS, so only the fingerprinted path itself is forgiven.
  ['a GeoServer probe is a scanner, like its five neighbours', '[404] GET /geoserver/web/', 'notable'],
  ['so is the version endpoint it tries next', '[404] GET /api/v1/version', 'notable'],
  ['but a 404 anywhere else under /api is ours to explain', '[404] GET /api/v1/channels', 'unexplained'],
  ['and a 200 on a scanned path is not a scanner finding nothing', '[200] GET /geoserver/web/', 'unexplained'],
];
for (const [name, line, want] of comm) {
  const got = matches(NOTABLE_RULES, line) ? 'notable' : matches(BENIGN_RULES, line) ? 'benign' : 'unexplained';
  check(`${want.padEnd(11)}  ${name}`, got, want);
}

// --- settleFirstLooks: the rule whose predicate is a COUNT, not a line ------------------------
// The one rule in this file that no per-line list can express, and therefore the one that would
// otherwise be untestable. Both directions are pinned, because forgiving the singleton is worthless
// if it also forgives the pair - that pair is the concurrent-join race, and the ONLY thing that has
// ever caught it.
const READ = (g) =>
  `${NEST}[InternalController] [DISTRIBUTION_GROUP] read scope=workspace:00000000-0000-4000-8000-000000000001 group=${g} published=false base=none active=1 user=aaaaaaaa devices=0`;
const G1 = '11111111-1111-4111-8111-111111111111';
const G2 = '22222222-2222-4222-8222-222222222222';
const OTHER = `${NEST}[MessagingService] something nobody has classified`;

check('one first look per group is narration', settleFirstLooks([READ(G1)]), [READ(G1)]);
check('two groups looked at once are two narrations, not a race', settleFirstLooks([READ(G1), READ(G2)]), [
  READ(G1),
  READ(G2),
]);
// THE WHOLE POINT. Two reads of the SAME group is the shape the rule exists for, and it has to
// survive its own relaxation.
check('TWO first looks at the SAME group is the race, and stays', settleFirstLooks([READ(G1), READ(G1)]), []);
check('the race is not forgiven by a third party being present', settleFirstLooks([READ(G1), READ(G1), READ(G2)]), [
  READ(G2),
]);
// A count-based rule that swept up its neighbours would be worse than the noise it removes.
check('it touches nothing else in the bucket', settleFirstLooks([OTHER]), []);
check('a published=true read is not its business', settleFirstLooks([READ(G1).replace('published=false', 'published=true')]), []);
// `devices=0` is load-bearing: a read reporting devices means somebody has already joined, which is
// a different sentence and not this rule's to move.
check('nor is a read that found devices', settleFirstLooks([READ(G1).replace('devices=0', 'devices=2')]), []);
// THE FIELDS THE SERVER ADDED BETWEEN `published=` AND `user=`. This predicate is anchored on both
// sides of them, so it stopped matching the moment they appeared and settled nothing at all - and a
// count-based rule fails SILENTLY in a way a per-line rule does not, because there is no bucket left
// holding its population to look wrong. Pinned so the next field lands as a red line here.
check(
  'a read written in the pre-epoch dialect is no longer the sentence the server writes',
  settleFirstLooks([READ(G1).replace(' base=none active=1', '')]),
  []
);
// THE SALON'S SOCIAL-SERVICE TWIN (`[CHANNEL_GRAINE] served`, RM-4 alpha.6): counted apart from the
// `read`, a singleton per group is narration and a pair is the race, exactly as above.
const SERVED = (g) =>
  `${NEST}[ChannelService] [CHANNEL_GRAINE] served channel=33333333-3333-4333-8333-333333333333 user=aaaaaaaa group=${g} published=false base=none active=0 devices=0`;
check("a salon's one served first look, beside its read, is narration", settleFirstLooks([READ(G1), SERVED(G1)]), [READ(G1), SERVED(G1)]);
check('control: two served first looks at the same salon group stay', settleFirstLooks([SERVED(G1), SERVED(G1)]), []);
check('control: a served look that found devices is not its business', settleFirstLooks([SERVED(G1).replace('devices=0', 'devices=2')]), []);

// --- namesOnlyOthers: WHOSE traffic a line is, which is what the gate is allowed to ignore -------
//
// This predicate lived as a closure inside `srvReport`, which shells out to `docker logs`, so the
// one rule that REMOVES lines from the gate was the only rule in this file nothing could pin. Its
// three answers pull in opposite directions and two of them have already been wrong in production:
// a line naming somebody else read as ours turned six GRP-6 windows NOT CLEAN while a stranger used
// the association CMS, and a line naming nobody read as third-party would forgive infrastructure.
const SUBJ = ['f7a9bb80', 'c71e1a5b'];

check('a line naming another user is theirs', namesOnlyOthers('[PERM] user=afc13486 holds flag=1', SUBJ), true);
check('a line naming a subject is ours', namesOnlyOthers('[PERM] user=f7a9bb80 holds flag=1', SUBJ), false);
// EIGHT AGAINST SIXTY-FOUR, in both directions: social-service truncates every id, the gateway
// prints them whole, and the subject list holds prefixes.
check(
  'a full id is matched against a subject prefix',
  namesOnlyOthers(`[SEND] sender=${'f7a9bb80'.padEnd(64, '0')} ok`, SUBJ),
  false
);
// THE FOUR LABELS ADDED 2026-09-05. A moderation line names both parties and neither is labelled
// `user=`; without them it named nobody the partition could see and read as ours to explain.
check('by= and target= name users', namesOnlyOthers('[MOD] removed by=afc13486 target=deadbeef', SUBJ), true);
check(
  'and one subject among them makes it ours',
  namesOnlyOthers('[MOD] removed by=afc13486 target=f7a9bb80', SUBJ),
  false
);
// THE SAFETY THE WHOLE RULE RESTS ON: eight hex is not an identity unless the line says it is. A
// trace id, a card id and an association id are all eight hex, and attributing on SHAPE would let a
// run's own correlation ids decide whose traffic a line was.
check('a trace id is not a user', namesOnlyOthers('[HISTORY_REQ][history-req-dc5922d1] START', SUBJ), false);
check(
  'nor is an association id',
  namesOnlyOthers('[SHOP] create product: association=abcdef12 type=x', SUBJ),
  false
);
check('a line naming nobody is infrastructure, always ours', namesOnlyOthers('[BOOT] mapped 42 routes', SUBJ), false);
// A PARTITION NOBODY SUPPLIED MUST NOT SILENTLY FORGIVE ANYTHING - a caller passing no subjects is
// asking about the whole window, not about a filtered one.
check('with no subjects, nothing is foreign', namesOnlyOthers('[MOD] by=afc13486', []), false);

/**
 * A RULE CARRYING AN INVISIBLE CHARACTER IS A RULE THAT CAN NEVER MATCH, AND IT SAYS NOTHING.
 *
 * Written after one did, on 2026-09-08. The `[DEVICE_MEMBERSHIPS]` rule was added through a text
 * edit that turned `\b` into a literal BACKSPACE (0x08) rather than a word boundary, so the list
 * gained a rule that looked right in every diff, in every review and in `grep`, and matched nothing
 * at all. The window stayed `NOT CLEAN` and the only account of why was that the four lines were
 * still unexplained - the rule's own failure was silent, and finding it took reading the bytes.
 *
 * **AND THE FIRST VERSION OF THIS GUARD DID NOT WORK EITHER**, which is the more useful half. It
 * tested `regex.source`, and `source` is specified to return text that PARSES BACK to the same
 * regex - so a raw 0x08 comes out of it as the four-character escape `\u0008` and no control
 * character is ever there to find. A guard that cannot see the thing it was written for is worse
 * than none: it converts an open question into a settled one. The bytes on disk are the only place
 * this is visible, so that is what is read.
 */
// THE ASSERTION ITSELF MOVED, AND WIDENED, on 2026-09-13.
// It named two files - these two, the ones that had been burnt - and the same defect then appeared
// three more times outside it, twice inside a frontend suite of 3900 tests that ran green
// throughout. A list of subjects is a list somebody will add to without telling the gate, which is
// this file's own standing lesson arriving from the other direction. The replacement enumerates
// nothing and reads what git would keep, which covers these two and 2284 others:
// `.github/scripts/tests/control-characters.test.mjs`.

// THE RULE THAT PROMPTED THE GUARD ABOVE, PINNED ON BOTH SIDES OF THE NUMBER THAT CARRIES THE
// FINDING. `stranded` counts the memberships the server holds that the DEVICE cannot serve itself
// out of, so forgiving the tag instead of the zero would have hidden the only thing this line is
// worth reading for.
check(
  'a device enumerating its memberships with nothing stranded is narration',
  matches(
    NOTABLE_RULES,
    '[Nest] 1 - LOG [InvitationsController] [DEVICE_MEMBERSHIPS] user=abc device=web-abc count=5 stranded=0 statuses=g1:active'
  ),
  true
);
check(
  'the same line with a stranded membership is NOT forgiven',
  matches(
    NOTABLE_RULES,
    '[Nest] 1 - LOG [InvitationsController] [DEVICE_MEMBERSHIPS] user=abc device=web-abc count=5 stranded=3 statuses=g1:active'
  ),
  false
);

// ── the scratch browser's previous device being deleted before a re-enrolment (NOTIF-20) ─────────
check(
  'a Welcome carried by reference is reported in every row - under the budget too (alpha.5 DUP-2)',
  matches(NOTABLE_RULES, '[Nest] 1 - DEBUG [MessagingService] [PUSH_SEND][welcome-send-07084c98] welcome carried by reference: 2184B, budget 3734B') &&
    rowVerdict('[Nest] 1 - DEBUG [MessagingService] [PUSH_SEND][welcome-send-07084c98] welcome carried by reference: 2184B, budget 3734B', 'DUP-2') === null,
  true
);
check(
  '... but not a lookalike with no sizes, nor key material',
  matches(NOTABLE_RULES, '[Nest] 1 - DEBUG [MessagingService] [PUSH_SEND][welcome-send-07084c98] welcome carried by reference: ?B') ||
    matches(NOTABLE_RULES, '[Nest] 1 - DEBUG [MessagingService] [PUSH_SEND][send-07084c98] key-material carried by reference: 9000B, budget 3734B'),
  false
);
check(
  'an avatar served or absent for a push is reported, a refused one is not',
  matches(NOTABLE_RULES, '[Nest] 1  - LOG [PushController] [PUSH_AVATAR] outcome=absent status=404 ms=6 device=true target=223bc34e') &&
    !matches(NOTABLE_RULES, '[Nest] 1  - WARN [PushController] [PUSH_AVATAR] outcome=rejected status=403 ms=6 device=true target=223bc34e'),
  true
);
check(
  'a device deletion is reported',
  matches(
    NOTABLE_RULES,
    '[Nest] 1 - LOG [DevicesController] [DELETE_DEVICE] user=abc device=web-abc reason=owner sessionsEnded=1 groupsCleaned=4 keyPackagesDeleted=1 oneTimeKeyPackagesDeleted=48 queuedMessagesDeleted=7 signalled=true'
  ),
  true
);
check(
  '... but not one the server could not signal',
  matches(
    NOTABLE_RULES,
    '[Nest] 1 - LOG [DevicesController] [DELETE_DEVICE] user=abc device=web-abc reason=owner sessionsEnded=1 groupsCleaned=4 keyPackagesDeleted=1 oneTimeKeyPackagesDeleted=48 queuedMessagesDeleted=7 signalled=false'
  ),
  false
);
check(
  'a session ended, its push binding read and its registrations deleted, is reported',
  matches(NOTABLE_RULES, '[Nest] 1 - DEBUG [InternalController] [PUSH_SESSION_END] binding read user=f7a9bb80 device=web-abc registered=false session=none') &&
    matches(NOTABLE_RULES, '[Nest] 1 - LOG [InternalController] [PUSH_SESSION_END] user=f7a9bb80 session=e4ab0cde device=unnamed ifBoundTo=n/a removedBySession=0 removedStale=0'),
  true
);
check(
  'its control signal reaching an absent device is reported',
  matches(
    NOTABLE_RULES,
    '2026-09-27T20:44:24Z  INFO chat_gateway::subscribers: [PubSub] abc:web-abc not connected to this gateway - control frame not delivered (it has no queue row; the device reads its state on reconnect).'
  ),
  true
);
check(
  'the MLS spelling of an offline recipient is NOT forgiven by that rule',
  NOTABLE_RULES.find((r) => r.source.includes('control frame not delivered')).test(
    '2026-09-27T20:44:24Z  INFO chat_gateway::subscribers: [PubSub] abc:web-abc not connected to this gateway - message stays in DB queue, will be fetched on reconnect (queuedId=7e2a91c0).'
  ),
  false
);
check(
  'the MLS spelling of an offline recipient is reported by its own rule',
  matches(
    NOTABLE_RULES,
    '2026-09-27T20:44:24Z  INFO chat_gateway::subscribers: [PubSub] abc:web-abc not connected to this gateway - message stays in DB queue, will be fetched on reconnect (queuedId=7e2a91c0).'
  ),
  true
);
check(
  'the same spelling naming NO queue row is NOT',
  matches(
    NOTABLE_RULES,
    '2026-09-27T20:44:24Z  INFO chat_gateway::subscribers: [PubSub] abc:web-abc not connected to this gateway - message stays in DB queue, will be fetched on reconnect (queuedId=).'
  ),
  false
);

// ── what a new device's enrolment and the v0.18.26 election print (NOTIF-19, 2026-09-27) ──────────
check(
  'the membership door narrating an activation is reported',
  matches(NOTABLE_RULES, '[Nest] 1 - LOG [MessagingService] [INVITATION_STATUS] group=2f49349b-6470-449a-a9a6-d834099c30d9 device=abc:web-abc'),
  true
);
check(
  'the same door removing a device from the tree is NOT',
  matches(NOTABLE_RULES, '[Nest] 1 - LOG [MessagingService] [INVITATION_STATUS] group=2f49349b-6470-449a-a9a6-d834099c30d9 device=abc:web-abc kicked'),
  false
);
check(
  'a signed-out boot asking for a refresh it cannot have is reported',
  matches(NOTABLE_RULES, '[Nest] 1 - DEBUG [AuthController] Refresh refused: no canari_refresh cookie. cookies=[] x-canari-refresh=absent client=0.18.27 origin=http://localhost:8081 ua=Mozilla'),
  true
);
check(
  "... and so is one carrying only the dev edge's cf_clearance cookie",
  matches(NOTABLE_RULES, '[Nest] 1 - DEBUG [AuthController] Refresh refused: no canari_refresh cookie. cookies=[cf_clearance] x-canari-refresh=absent client=1.4.1-alpha.4 origin=https://dev.canari-emse.fr ua=Mozilla'),
  true
);
check(
  '... but not one carrying any other cookie',
  matches(NOTABLE_RULES, '[Nest] 1 - DEBUG [AuthController] Refresh refused: no canari_refresh cookie. cookies=[canari_session] x-canari-refresh=absent client=1.4.1-alpha.4'),
  false
);
check(
  "a new device's signature key recorded at registration is reported",
  matches(NOTABLE_RULES, '[Nest] 1 - LOG [DeviceSignatureKeysService] [DEVICE_KEY] RECORDED source=register-device user=aaaaaaaa device=web-aaaa-mvodptr3-eou6 new=1'),
  true
);
check(
  '... and the reads that serve and date it',
  matches(NOTABLE_RULES, '[Nest] 1 - DEBUG [DeviceSignatureKeysService] [DEVICE_KEY] dated user=aaaaaaaa device=web-aaaa-mvodptr3-eou6 keys=1'),
  true
);
check(
  '... but never a refused one',
  matches(NOTABLE_RULES, '[Nest] 1 - WARN [DeviceSignatureKeysService] [DEVICE_KEY] REFUSED source=register-device user=aaaaaaaa device=web-aaaa'),
  false
);
check(
  'a refresh refused with a credential PRESENT is NOT',
  matches(NOTABLE_RULES, '[Nest] 1 - DEBUG [AuthController] Refresh refused: no canari_refresh cookie. cookies=[x] x-canari-refresh=present client=0.18.27'),
  false
);
check(
  'a sign-in finding no legacy cotisation is reported',
  matches(NOTABLE_RULES, '[Nest] 1 - DEBUG [LegacyCotisationService] [legacy] no match key for user=f7a9bb80 (promo=2024)'),
  true
);
check(
  'the seed-request election reading presence is reported, nobody online included',
  matches(NOTABLE_RULES, '[Nest] 1 - DEBUG [ChannelService] [ROSTER] presence read: 0/2 member(s) online'),
  true
);

// --- R6 (1.4.1 campaign): the lines EXPECTED IN ONE ROW AND DIRT IN EVERY OTHER --------------
// Every fixture below is the server's own template literal (origin/main, 2026-10-24) with its
// identifiers filled in. Each family is pinned three ways: expected in a row it names, dirt in a row
// it does not name (and with no row at all), and a LOOKALIKE - the same tag in a shape nobody has
// read, which is dirt everywhere. The throttled lines get a `repeat=` the throttle never prints.
{
  const W = (ctx, msg) => `[Nest] 1  - 10/24/2026, 12:43:51 PM    WARN [${ctx}] ${msg}`;
  const L = (ctx, msg) => `${NEST}[${ctx}] ${msg}`;
  const D = (ctx, msg) => `[Nest] 1  - 10/24/2026, 12:43:51 PM   DEBUG [${ctx}] ${msg}`;
  const E = (ctx, msg) => `[Nest] 1  - 10/24/2026, 12:43:51 PM   ERROR [${ctx}] ${msg}`;
  const G = '00000000-0000-4000-8000-000000000001';
  const DEV = 'web-aaaaaaaa-msglwqh6-vegy';
  const verdictIn = (line, row) => {
    const v = rowVerdict(line, row);
    return v === null ? 'unclaimed' : v.expected ? 'expected' : v.rule === null ? 'unread-shape' : 'out-of-row';
  };
  // [name, line, a row that expects it (or null: none may), a row that must not]
  const FAMILY = [
    ['a waiting seat refused a member route', W('MembersController', `[ROSTER_READ] REFUSED group=${G} caller=aaaaaaaa - the caller's seat awaits a member's admission (409 awaiting_admission, repeat=1, said at 1, 10, 100...)`), 'ADM-1', 'FLOOR-1'],
    ['... with its target, at the 100th refusal', W('MembersController', `[MEMBERSHIP] REFUSED group=${G} caller=aaaaaaaa target=bbbbbbbb - the caller's seat awaits a member's admission (409 awaiting_admission, repeat=100, said at 1, 10, 100...)`), 'ADM-4', 'ADM-7'],
    ['... on a calls scope', W('CallsService', `[ring-end] REFUSED group=${G} caller=aaaaaaaa - the caller's seat awaits a member's admission (409 awaiting_admission, repeat=10, said at 1, 10, 100...)`), 'ADM-4', 'DUP-1'],
    ['the external-join base withheld', L('MessagingService', `[GROUP_INFO] group=${G} user=${'a'.repeat(64)} awaits a member's admission - base withheld (repeat=1, said at 1, 10, 100...)`), 'ADM-5', 'DEV-1'],
    ['... and in a waiting row that asks it itself', L('MessagingService', `[GROUP_INFO] group=${G} user=${'a'.repeat(64)} awaits a member's admission - base withheld (repeat=1, said at 1, 10, 100...)`), 'ADM-1', 'ADM-8'],
    ["a waiting seat's ask relayed", L('MessagingService', `[WELCOME_REQ][welcome-req-81fb5450] START group=${G} requester=aaaaaaaa:${DEV} members=3 ask=awaiting-member repeat=10 (said at 1, 10, 100...)`), 'ADM-6', 'DEV-1'],
    ["a member's Decline withdrew the ask", L('MembersController', `[JOIN_DECLINE] group=${G} caller=aaaaaaaa target=bbbbbbbb outcome=withdrawn`), 'ADM-2', 'ADM-1'],
    ["... ADM-4's closing Decline", L('MembersController', `[JOIN_DECLINE] group=${G} caller=aaaaaaaa target=bbbbbbbb outcome=withdrawn`), 'ADM-4', 'ADM-8'],
    ['the ask announced to the members', L('JoinAsk', `[JOIN_ASK] ANNOUNCED group=${G} asker=aaaaaaaa ask=c80e3db4 devices=5`), 'ADM-1', 'DEV-1'],
    ['the ask settled', L('JoinAsk', `[JOIN_ASK] SETTLED group=${G} asker=aaaaaaaa ask=c80e3db4 outcome=declined devices=5`), 'ADM-3', 'ADM-8'],
    ["ADM-4's call-initiate probe", D('CallsService', `[calls] initiateCall user=${'a'.repeat(64)} group=${G}`), 'ADM-4', 'ADM-1'],
    ["BIG-3's kick", L('ChannelService', `[WORKSPACE] kick workspace=${G} target=223bc34e by=f7a9bb80`), 'BIG-3-noI1', 'BIG-1-noI1'],
    ['... and in RM-5 still', L('ChannelService', `[WORKSPACE] kick workspace=${G} target=223bc34e by=f7a9bb80`), 'RM-5', 'RM-4'],
    ["BIG-3's kick cutting private salons", L('ChannelService', `[CHANNEL_GRAINE] private salons to cut workspace=${G} user=223bc34e reason=kicked salons=0/0`), 'BIG-3', 'BIG-2'],
    ["BIG-3 sets its history to joined", L('ChannelService', `[WORKSPACE] historyVisibility=joined workspace=${G} by=f7a9bb80`), 'BIG-3-noI1', 'COMM-1'],
    ["BIG-3's newcomer reads a short page", D('ChannelService', `[HISTORY] channel=${G} short page (4/50): silent rows below the oldest body included`), 'BIG-3', 'LIST-1'],
    ['a real call initiated, in a CALL-WEB row', D('CallsService', `[calls] initiateCall user=${'a'.repeat(64)} group=${G}`), 'CALL-WEB-1', 'KILL-3'],
    ["ADM-4's ring probe is not a CALL-WEB row's", D('CallsService', `[ring] ringGroup caller=${'a'.repeat(64)} group=${G} call=adm4-probe`), 'ADM-4', 'CALL-WEB-1'],
    ['a call invite', L('CallsService', `[call] invite room=${G} user=${'a'.repeat(64)} group=${G}`), 'CALL-WEB-4', 'ADM-4'],
    ['a seat asking for ICE servers', D('CallsController', `[ICE] ice-servers request user=${'a'.repeat(64)} group=${G} call=${G}`), 'CALL-WEB-2', 'FLOOR-1'],
    ['TURN credentials fetched', D('CallsService', '[ICE] Cloudflare returned 2 ICE server(s)'), 'CALL-WEB-8', 'ADM-4'],
    ['a signalling session ended by its client', `2026-10-26T22:31:35.175149Z  INFO call_service: [call] session end room=${G} peer=${'a'.repeat(64)}:${G} mode=p2p disposition=client-close duration_ms=11489 paired_ms=10028 offer_in=1 answer_out=1`, 'CALL-WEB-1', 'DUP-1'],
    ['... never paired (an unanswered ring)', `2026-10-26T22:31:35.175149Z  INFO call_service: [call] session end room=${G} peer=${'a'.repeat(64)}:${G} mode=p2p disposition=client-close duration_ms=61000 paired_ms=- offer_in=0`, 'CALL-WEB-6', 'ADM-4'],
    ['a p2p pairing', `2026-10-26T22:31:25.146464Z  INFO call_service: [call] p2p paired room=${G} initiator=${'a'.repeat(64)}:${G} polite=${'b'.repeat(64)}:${G} resumed=false`, 'CALL-WEB-7', 'RM-5'],
    ["ADM-4's ring probe", D('CallsService', `[ring] ringGroup caller=${'a'.repeat(64)} group=${G} call=adm4-probe`), 'ADM-4', 'DUP-1'],
    ['a minted device before it is seated', L('InvitationsController', '[DEVICE_MEMBERSHIPS] user=aaaaaaaa device=web-aaaa count=2 stranded=2 statuses=04ff59c8:pending(welcome=false,adding=false),098bfb7f:pending(welcome=false,adding=false)'), 'DEV-4', 'ADM-1'],
    ['an Add refused whole: the person, Decline dated', W('MessagingService', `[ADD_MEMBER][commit-7be79bc7] NOT_ENROLLED group=${G} user=bbbbbbbb reason=departed_since_decision decidedAtSeatGeneration=3 decidedBy=invitation seat=none committer=aaaaaaaa - the commit is refused whole`), 'ADM-10', 'ADM-1'],
    ['... undated, an awaiting seat', W('MessagingService', `[ADD_MEMBER][commit-7be79bc7] NOT_ENROLLED group=${G} user=bbbbbbbb reason=departed_since_decision decidedAtSeatGeneration=3 decidedBy=base_epoch seat=awaiting committer=aaaaaaaa - the commit is refused whole`), 'ADM-3', 'ADM-9'],
    ['... departed and undated, the v1.4.0 member', W('MessagingService', `[ADD_MEMBER][commit-7be79bc7] NOT_ENROLLED group=${G} user=bbbbbbbb reason=departed_and_undated decidedBy=base_epoch seat=awaiting committer=aaaaaaaa - the commit is refused whole`), 'ADM-6', 'ADM-5'],
    ['an Add refused whole: the commit', W('MessagingService', `[COMMIT][commit-7be79bc7] REJECT admit_refused group=${G} baseEpoch=4 users=bbbbbbbb - the commit would give them a leaf no seat holds; nothing advanced`), 'ADM-10', 'ADM-2'],
    ['a KEY GROUP\'s whole-commit refusal (RM-5 races a kick against the salon grant)', W('MessagingService', `[COMMIT][commit-7be79bc7] REJECT admit_refused group=${G} baseEpoch=4 users=bbbbbbbb - key group: the commit would give them a leaf no seat holds; nothing advanced`), 'RM-5', 'RM-4'],
    ['a conversation row must not take the key group tail', W('MessagingService', `[COMMIT][commit-7be79bc7] REJECT admit_refused group=${G} baseEpoch=4 users=bbbbbbbb - key group: the commit would give them a leaf no seat holds; nothing advanced`), null, 'ADM-10'],
    ['... its per-device narration, not entitled', W('MessagingService', `[COMMIT][commit-7be79bc7] ADMIT_REFUSED group=${G} device=bbbbbbbb:${DEV} reason=not_entitled`), 'RM-5', 'RM-4'],
    ['... its per-device narration, departure in progress', W('MessagingService', `[COMMIT][commit-7be79bc7] ADMIT_REFUSED group=${G} device=bbbbbbbb:${DEV} reason=departure_in_progress`), 'RM-5', 'ADM-10'],
    ['... naming two people', W('MessagingService', `[COMMIT][commit-7be79bc7] REJECT admit_refused group=${G} baseEpoch=4 users=bbbbbbbb,cccccccc - the commit would give them a leaf no seat holds; nothing advanced`), 'ADM-6', 'ADM-1'],
    ["the refused Add's Welcome", W('MessagingService', `[COMMIT][commit-7be79bc7] REJECT welcome_target_not_admitted group=${G} target=bbbbbbbb:${DEV} - the Welcome it carries is for a person this commit may not admit`), 'ADM-3', 'ADM-5'],
    ["... the v1.4.0 member's, whose Add carries it inline too", W('MessagingService', `[COMMIT][commit-7be79bc7] REJECT welcome_target_not_admitted group=${G} target=bbbbbbbb:${DEV} - the Welcome it carries is for a person this commit may not admit`), 'ADM-6', 'ADM-9'],
    ['an ask answered by an undated Add', W('MessagingService', `[ADD_MEMBER][commit-7be79bc7] ADMITTED_UNDATED group=${G} user=bbbbbbbb committer=aaaaaaaa decidedBy=base_epoch decidedAtSeatGeneration=2 seat=awaiting - an Add with no invitation generation answered an ask`), 'ADM-6', 'ADM-1'],
    ['the member-add route refusing a person not admitted', W('MembersController', `[ADD_MEMBER][add-member-c3adcdfe] REFUSED not_admitted group=${G} user=bbbbbbbb reason=no_seat caller=aaaaaaaa - no accepted commit admitted them; nothing written`), 'ADM-10', 'ADM-9'],
    ['... an awaiting seat, no caller', W('MembersController', `[ADD_MEMBER][add-member-c3adcdfe] REFUSED not_admitted group=${G} user=bbbbbbbb reason=awaiting_admission caller=none - no accepted commit admitted them; nothing written`), 'ADM-3', 'ADM-4'],
    ['a re-invited joiner declined then admitted', L('MembersController', `[JOIN_DECLINE] group=${G} caller=aaaaaaaa target=bbbbbbbb outcome=withdrawn`), 'ADM-9', 'ADM-8'],
    ['... not in a row that never mints and seats one (DEV-7)', L('InvitationsController', '[DEVICE_MEMBERSHIPS] user=aaaaaaaa device=web-aaaa count=2 stranded=2 statuses=04ff59c8:pending(welcome=false,adding=false),098bfb7f:pending(welcome=false,adding=false)'), 'DEV-6', 'DEV-7'],
    ["ADM-4's closing Decline answered already-admitted is not its own", L('MembersController', `[JOIN_DECLINE] group=${G} caller=aaaaaaaa target=bbbbbbbb outcome=already-admitted`), 'ADM-3', 'ADM-4'],
    ["the base withheld is not ADM-6's (its joiner never asks)", L('MessagingService', `[GROUP_INFO] group=${G} user=${'a'.repeat(64)} awaits a member's admission - base withheld (repeat=1, said at 1, 10, 100...)`), 'ADM-10', 'ADM-6'],
    ['a Decline answered already-admitted', L('MembersController', `[JOIN_DECLINE] group=${G} caller=aaaaaaaa target=bbbbbbbb outcome=already-admitted`), 'ADM-3', 'ADM-5'],
    ['a Decline refused to a non-member', W('MembersController', `[JOIN_DECLINE] REJECT group=${G} caller=none target=bbbbbbbb - not an admitted member, or their own ask`), 'ADM-4', 'ADM-2'],
    ["a member's Add admitted the joiner", L('MessagingService', `[COMMIT][commit-1234abcd] ADMITTED group=${G} users=1 door=admits - a member's Add answered their invitation-link ask`), 'ADM-1', 'FLOOR-2'],
    ['a stored Welcome admitted the joiner', L('MessagingService', `[BG_WELCOME][bg-wlc-1234abcd] ADMITTED group=${G} users=1 door=welcome - a member's Add answered their invitation-link ask`), 'ADM-6', 'DEV-7'],
    ["the waiting seat's own commit refused", W('MessagingService', `[COMMIT][commit-1234abcd] REJECT committer_not_member group=${G} device=aaaaaaaa:${DEV} kind=external reason=awaiting_admission`), 'ADM-4', 'ADM-5'],
    ['a ring skipping an unadmitted callee', L('CallsService', `[ring] call=c-1 group=${G} not rung: 1 callee(s) hold no admitted seat: aaaaaaaa`), 'ADM-4', 'FLOOR-1'],
    ['an uninvited-entry report from a non-member', W('MessagingController', `[UNINVITED_ENTRY] REJECT not-a-member reporter=aaaaaaaa group=${G}`), 'ADM-7', 'ADM-1'],
    ['an UNINVITED ENTRY recorded', W('MessagingController', `[UNINVITED_ENTRY] kind=new-person reporter=aaaaaaaa group=${G} entrant=bbbbbbbb epoch=4 key=abcd1234`), null, 'ADM-7'],
    ['... and its repeat', D('MessagingController', `[UNINVITED_ENTRY] repeat reporter=aaaaaaaa group=${G} entrant=bbbbbbbb epoch=4 - already counted`), null, 'ADM-4'],
    ['a background Welcome starting', L('PushController', `[BG_WELCOME][bg-wlc-1234abcd] START group=${G} sender=aaaaaaaa:tauri-aaaa target=bbbbbbbb:${DEV} baseEpoch=4`), 'DEV-7', 'DEV-1'],
    ['... its commit accepted', L('PushController', `[BG_WELCOME][bg-wlc-1234abcd] commit accepted -> activeEpoch=5`), 'DEV-7', 'FLOOR-3'],
    ['... its Welcome stored', L('PushController', `[BG_WELCOME][bg-wlc-1234abcd] DONE Welcome stored with the commit`), 'DEV-7', 'KILL-3'],
    ['... a stale phone refused', W('PushController', `[BG_WELCOME][bg-wlc-1234abcd] REJECT commit epoch_mismatch (server epoch: 6, sent base: 4) - no Welcome, answered 409`), 'DEV-7', 'OFF-5'],
    ['our own commit answered duplicate', L('MessagingService', `[COMMIT][commit-1234abcd] DUPLICATE group=${G} device=${DEV} baseEpoch=4 - already accepted, answered again`), 'DUP-1', 'FLOOR-1'],
    ['... in a TOK row too, by family', L('MessagingService', `[COMMIT][commit-1234abcd] DUPLICATE group=${G} device=${DEV} baseEpoch=4 - already accepted, answered again`), 'TOK-2', 'CC-1'],
    ['a revoked device committing', W('MessagingService', `[COMMIT][commit-1234abcd] REJECT device_revoked group=${G} device=${DEV} sender=aaaaaaaa`), 'DEV-2', 'DEV-1'],
    ['a removal exceeding the actor', W('ChannelService', `[WORKSPACE] refused removal - target holds more than the actor workspace=w-1 target=bbbbbbbb by=aaaaaaaa locked=true`), 'RM-6', 'RM-4'],
    ['an access rewrite refused, salon changed', W('ChannelService', `[CHANNEL_ACCESS] refused - the salon changed since it was read channel=c-1 by=aaaaaaaa base=1 current=2`), 'RM-4', 'RM-6'],
    ['privacy refused, minted group kept', W('ChannelService', `[CHANNEL_GRAINE] privacy refused, minted group kept channel=c-1 group=g-1 by=aaaaaaaa`), 'RM-4', 'RM-6'],
    ['a departure superseded, retried', W('ChannelService', `[KEY_DISTRIBUTION] departure superseded, retrying workspace=w-1 user=bbbbbbbb reason=kicked attempt=1/3`), 'RM-5', 'RM-4'],
    ['a departure SUPERSEDED for good', W('ChannelService', `[KEY_DISTRIBUTION] departure SUPERSEDED - granted a private salon since its read workspace=w-1 user=bbbbbbbb reason=kicked salons=1`), 'RM-5', 'RM-6'],
    ['a departure cancelled before its roster write', W('ChannelService', `[KEY_DISTRIBUTION] departure CANCELLED before its roster write scope=channel:c-1 user=bbbbbbbb departure=d-1 reason=access_removed - rolled back, retryable`), 'RM-4', 'RM-6'],
    ['a departure abandoned, settling what it began', W('ChannelService', `[KEY_DISTRIBUTION] departure ABANDONED reason=kicked begun=1: The departure could not be completed, retry. - settling what it began`), 'RM-5', 'FLOOR-1'],
    ['a salon grant refused', W('ChannelService', `[CHANNEL] grant refused channel=c-1 user=bbbbbbbb outcome=not_allowed`), 'RM-5', 'RM-4'],
    // RM-5's race, read on alpha.6 (2026-10-26): the grant the kick beat, the kick, its cut, the rejoin's cancel.
    ['a grant refused because the kick landed first', W('ChannelService', `[CHANNEL_ACCESS] refused - the rewrite grants 1 non-member(s) channel=c-1 by=aaaaaaaa first=bbbbbbbb revision=5 locked=true`), 'RM-5', 'RM-4'],
    ['... refused before the lock, when the kick was answered first (RM-5 --order kick-first)', W('ChannelService', `[CHANNEL_ACCESS] refused - the rewrite grants 1 non-member(s) channel=c-1 by=aaaaaaaa first=bbbbbbbb revision=5 locked=false`), 'RM-5', 'RM-4'],
    ['a member kicked', L('ChannelService', `[WORKSPACE] kick workspace=w-1 target=bbbbbbbb by=aaaaaaaa`), 'RM-5', 'RM-6'],
    ["a kick cutting the target's private salons", L('ChannelService', `[CHANNEL_GRAINE] private salons to cut workspace=w-1 user=bbbbbbbb reason=kicked salons=0/1`), 'RM-5', 'RM-4'],
    ["a kick's departure cancelled (social)", L('ChannelService', `[KEY_DISTRIBUTION] departure outcome group=${G} user=bbbbbbbb departure=1 outcome=cancelled`), 'RM-5', 'RM-4'],
    ['... its abandoned departure settled', L('ChannelService', `[KEY_DISTRIBUTION] abandoned departure settled scope=workspace:w-1 user=bbbbbbbb departure=1 reason=kicked outcome=cancelled settled=true`), 'RM-5', 'RM-6'],
    ['... the distribution group cancel', L('DistributionGroup', `[DISTRIBUTION_GROUP] cancel workspace=w-1 user=bbbbbbbb departure=1 settled=true`), 'RM-5', 'RM-4'],
    ['... and its chat-delivery face', L('MessagingService', `[DISTRIBUTION_GROUP] departure cancelled group=${G} user=bbbbbbbb departure=1 settled=true`), 'RM-5', 'DEV-6'],
    ['the kicked member is not a reader of the salon', L('InternalDistributionEntitlementController', `[DISTRIBUTION_GROUP] entitlement channel=${G} user=bbbbbbbb entitled=false (first evaluation) - not a reader of the salon`), 'RM-5', 'RM-4'],
    ['a salon gone before its roster write', W('ChannelService', `[CHANNEL] salon gone before its roster write channel=c-1 user=bbbbbbbb`), null, 'RM-5'],
  ];
  for (const [name, line, row, other] of FAMILY) {
    if (row) check(`R6 expected   ${name} (${row})`, verdictIn(line, row), 'expected');
    check(`R6 dirt       ${name} (in ${other})`, verdictIn(line, other), 'out-of-row');
    check(`R6 dirt       ${name} (no row named)`, verdictIn(line, null), 'out-of-row');
  }
  // LOOKALIKES: the family's tag in a shape nobody read - dirt even in the row the family serves.
  const LOOKALIKE = [
    ['a refusal said at the 2nd retry: the throttle is broken', W('MembersController', `[ROSTER_READ] REFUSED group=${G} caller=aaaaaaaa - the caller's seat awaits a member's admission (409 awaiting_admission, repeat=2, said at 1, 10, 100...)`), 'ADM-1'],
    ['a base withheld at repeat=11', L('MessagingService', `[GROUP_INFO] group=${G} user=aaaaaaaa awaits a member's admission - base withheld (repeat=11, said at 1, 10, 100...)`), 'ADM-5'],
    ['an ask relayed at repeat=3', L('MessagingService', `[WELCOME_REQ][welcome-req-81fb5450] START group=${G} requester=aaaaaaaa:${DEV} members=3 ask=awaiting-member repeat=3 (said at 1, 10, 100...)`), 'ADM-1'],
    ['a Decline with an outcome nobody declared', L('MembersController', `[JOIN_DECLINE] group=${G} caller=aaaaaaaa target=bbbbbbbb outcome=evicted`), 'ADM-2'],
    ['an ask settled with an outcome nobody declared', L('JoinAsk', `[JOIN_ASK] SETTLED group=${G} asker=aaaaaaaa ask=c80e3db4 outcome=lost devices=5`), 'ADM-2'],
    ['a door nobody declared', L('MessagingService', `[COMMIT][commit-1234abcd] ADMITTED group=${G} users=1 door=link - a member's Add answered their invitation-link ask`), 'ADM-1'],
    ['an uninvited-entry line of a new kind', W('MessagingController', `[UNINVITED_ENTRY] ACCEPT reporter=aaaaaaaa group=${G}`), 'ADM-7'],
    ['a background Welcome line nobody read', W('PushController', `[BG_WELCOME][bg-wlc-1234abcd] Welcome LOST group=${G}`), 'DEV-7'],
    ['a departure line of a new outcome', W('ChannelService', `[KEY_DISTRIBUTION] departure SUPERSEDED twice workspace=w-1`), 'RM-5'],
    ['a grant refused with an undeclared outcome', W('ChannelService', `[CHANNEL] grant refused channel=c-1 user=bbbbbbbb outcome=banned`), 'RM-5'],
    ['a rewrite refused for TWO non-members is not the race RM-5 plays', W('ChannelService', `[CHANNEL_ACCESS] refused - the rewrite grants 2 non-member(s) channel=c-1 by=aaaaaaaa first=bbbbbbbb revision=5 locked=true`), 'RM-5'],
    ['a key-group admit refused for a reason no race produces', W('MessagingService', `[COMMIT][commit-7be79bc7] ADMIT_REFUSED group=${G} device=bbbbbbbb:${DEV} reason=no_key_package`), 'RM-5'],
    ['a departure outcome other than cancelled', L('ChannelService', `[KEY_DISTRIBUTION] departure outcome group=${G} user=bbbbbbbb departure=1 outcome=lost`), 'RM-5'],
    ['salons cut for a reason RM-5 does not play', L('ChannelService', `[CHANNEL_GRAINE] private salons to cut workspace=w-1 user=bbbbbbbb reason=left salons=0/1`), 'RM-5'],
    ['an abandoned departure settled for another reason', L('ChannelService', `[KEY_DISTRIBUTION] abandoned departure settled scope=workspace:w-1 user=bbbbbbbb departure=1 reason=left outcome=cancelled settled=true`), 'RM-5'],
    ['a cancel not settled', L('DistributionGroup', `[DISTRIBUTION_GROUP] cancel workspace=w-1 user=bbbbbbbb departure=1 settled=false`), 'RM-5'],
    ["a Decline answered not-awaiting is no row's", L('MembersController', `[JOIN_DECLINE] group=${G} caller=aaaaaaaa target=bbbbbbbb outcome=not-awaiting`), 'ADM-3'],
    ['a person refused for a reason no row plays: blocked', W('MessagingService', `[ADD_MEMBER][commit-7be79bc7] NOT_ENROLLED group=${G} user=bbbbbbbb reason=blocked committer=aaaaaaaa - the commit is refused whole`), 'ADM-10'],
    ['a person refused because the committer is off the roster', W('MessagingService', `[ADD_MEMBER][commit-7be79bc7] NOT_ENROLLED group=${G} user=bbbbbbbb reason=committer_not_on_roster committer=aaaaaaaa - the commit is refused whole`), 'ADM-3'],
    ['a commit refused because its committer is off the roster', W('MessagingService', `[COMMIT][commit-7be79bc7] REJECT committer_not_on_roster group=${G} baseEpoch=4 users=bbbbbbbb - the commit would give them a leaf no seat holds; nothing advanced`), 'ADM-10'],
    ['the pre-#2505 refusal that dropped admits and kept the commit', W('MessagingService', `[ADD_MEMBER][commit-7be79bc7] NOT_ENROLLED group=${G} user=bbbbbbbb reason=departed_since_base baseSeatGeneration=0 committer=aaaaaaaa - its admits dropped, the leaf has no seat`), 'ADM-10'],
    ['an undated admission of a seat that was not awaiting', W('MessagingService', `[ADD_MEMBER][commit-7be79bc7] ADMITTED_UNDATED group=${G} user=bbbbbbbb committer=aaaaaaaa decidedBy=base_epoch decidedAtSeatGeneration=2 seat=none - an Add with no invitation generation answered an ask`), 'ADM-6'],
    ['the member-add route refusing for an undeclared reason', W('MembersController', `[ADD_MEMBER][add-member-c3adcdfe] REFUSED not_admitted group=${G} user=bbbbbbbb reason=banned caller=aaaaaaaa - no accepted commit admitted them; nothing written`), 'ADM-10'],
  ];
  for (const [name, line, row] of LOOKALIKE) check(`R6 lookalike  ${name}`, verdictIn(line, row), 'unread-shape');

  // A MINTED DEVICE LINE WITH ONE GROUP BEING ADDED is not the all-pending starting state: no row rule
  // claims it, so it falls to the general classifier (stranded is not 0) and stays dirt in DEV-4 too.
  check('R6 unclaimed   a minted device line with one group being added (in DEV-4)', verdictIn(L('InvitationsController', '[DEVICE_MEMBERSHIPS] user=aaaaaaaa device=web-aaaa count=2 stranded=2 statuses=04ff59c8:pending(welcome=false,adding=false),098bfb7f:pending(welcome=false,adding=true)'), 'DEV-4'), 'unclaimed');

  // THE OTHER BY-REFERENCE REASONS ARE NOT THIS RULE'S: a key-material frame or a long text stays with
  // the general classifier, in an admission row too.
  check('R6 unclaimed   key material carried by reference (in ADM-3)', verdictIn(D('MessagingService', '[PUSH_SEND][send-9c1d2e3f] key-material carried by reference: 9000B, budget 3734B'), 'ADM-3'), 'unclaimed');
  check('R6 unclaimed   a long frame carried by reference (in DEV-2)', verdictIn(D('MessagingService', '[PUSH_SEND][send-9c1d2e3f] long frame carried by reference: 5000B, budget 3734B'), 'DEV-2'), 'unclaimed');
  // A REVOKED SESSION'S TOKEN REFUSED: the revocation rows' own.
  {
    const refused = D('AuthController', 'Access refused again: session sid=e24f05df-47fc-4b42-92ed-627d08b86a5f has ended');
    check('R6 expected   a revoked session refused (DEV-3)', verdictIn(refused, 'DEV-3'), 'expected');
    check('R6 dirt       a revoked session refused (in ADM-1)', verdictIn(refused, 'ADM-1'), 'out-of-row');
    const noTok = D('MessagingService', '[PUSH_SEND][send-08c0b1e4] No push token for user=f7a9bb80 device=tauri-f7a9bb - send #100 to it');
    check('R6 expected   a phone install without a push token (LEAF-REFRESH-1)', verdictIn(noTok, 'LEAF-REFRESH-1'), 'expected');
    check('R6 dirt       a phone install without a push token (in COMM-14)', verdictIn(noTok, 'COMM-14'), 'out-of-row');
  }
  // TWO RULES READ ONE LINE: the one naming the row judges it (ADM-3's Decline winning, alpha.5).
  {
    const withdrawn = L('MembersController', `[JOIN_DECLINE] group=${G} caller=aaaaaaaa target=bbbbbbbb outcome=withdrawn`);
    check('R6 expected   a Decline that won the ADM-3 race (ADM-3)', verdictIn(withdrawn, 'ADM-3'), 'expected');
    check('R6 expected   ... and the same line in ADM-2', verdictIn(withdrawn, 'ADM-2'), 'expected');
    check('R6 dirt       ... and in a row no rule names (ADM-1)', verdictIn(withdrawn, 'ADM-1'), 'out-of-row');
  }
  // A MINTED DEVICE BEING SEATED (alpha.5 DEV-2): consistent mid-join lines are the DEV rows' own.
  {
    const seating = L('InvitationsController', '[DEVICE_MEMBERSHIPS] user=aaaaaaaa device=web-aaaaaaaa count=3 stranded=2 statuses=04ff59c8:pending(welcome=false,adding=false),10ddf2b7:active,1589de4c:pending(welcome=false,adding=false)');
    check('R6 expected   a minted device being seated (DEV-2)', verdictIn(seating, 'DEV-2'), 'expected');
    check('R6 dirt       a minted device being seated (in ADM-1)', verdictIn(seating, 'ADM-1'), 'out-of-row');
    check('R6 unclaimed   a seating line whose stranded disagrees with its statuses (in DEV-2)', verdictIn(seating.replace('stranded=2', 'stranded=1'), 'DEV-2'), 'unclaimed');
    check('R6 unclaimed   a seating line whose count disagrees (in DEV-2)', verdictIn(seating.replace('count=3', 'count=4'), 'DEV-2'), 'unclaimed');
    check('R6 unclaimed   a seating line with a welcome queued (in DEV-2)', verdictIn(seating.replace('10ddf2b7:active', '10ddf2b7:pending(welcome=true,adding=false)').replace('stranded=2', 'stranded=3'), 'DEV-2'), 'unclaimed');
    check('R6 unclaimed   every group active is stranded=0, the general rule (in DEV-2)', verdictIn(L('InvitationsController', '[DEVICE_MEMBERSHIPS] user=aaaaaaaa device=web-aaaaaaaa count=1 stranded=0 statuses=10ddf2b7:active'), 'DEV-2'), 'unclaimed');
  }

  // NEVER JUDGED PER ROW: an ERROR line gates as it always did, in the row of its family too.
  check('R6 [ADMISSION] at ERROR is never a row line', verdictIn(E('MessagingService', `[ADMISSION] group=${G} user=aaaaaaaa holds 1 active device(s) under a seat still flagged awaitingAdmission - a Welcome reached them past the lift; read as admitted`), 'ADM-1'), 'unclaimed');
  check('R6 an ERROR carrying a family tag is still an ERROR', verdictIn(E('PushController', `[BG_WELCOME][bg-wlc-1234abcd] DONE Welcome stored with the commit`), 'DEV-7'), 'unclaimed');
  // AND THE ORDINARY SIBLINGS ARE NOT CLAIMED: the plain START, a committer_not_member with no
  // awaiting reason.
  check('R6 a plain WELCOME_REQ START is not an ask', verdictIn(`${NEST}[MessagingService] [WELCOME_REQ][welcome-req-81fb5450] START group=${G} requester=aaaaaaaa:${DEV} members=3`, null), 'unclaimed');
  check('R6 a non-member external commit is not a waiting seat', verdictIn(W('MessagingService', `[COMMIT][commit-1234abcd] REJECT committer_not_member group=${G} device=aaaaaaaa:${DEV} kind=external`), null), 'unclaimed');
  check('R6 FAMILY-* names a family, not a prefix of a longer word', rowNamed(['DUP-*'], 'DUPX-1'), false);
  check('R6 an exact id is exact', rowNamed(['ADM-5'], 'ADM-50'), false);
  check('R6 every rule names its rows as ids or families', ROW_RULES.every((r) => r.rows.every((x) => /^[A-Z]+(-[A-Z]+)?-(\d+|\*)(-\*)?$/.test(x))), true);
  check('R6 BIG-3-* names BIG-3-noI1, and not BIG-30', rowNamed(['BIG-3', 'BIG-3-*'], 'BIG-3-noI1') && !rowNamed(['BIG-3', 'BIG-3-*'], 'BIG-30'), true);
  check('R6 BIG-3 sets shared: not forgiven', verdictIn(L('ChannelService', `[WORKSPACE] historyVisibility=shared workspace=${G} by=f7a9bb80`), 'BIG-3'), 'unread-shape');
  check('R6 CALL-WEB-* names CALL-WEB-7', rowNamed(['CALL-WEB-*'], 'CALL-WEB-7'), true);
  check('R6 CALL-WEB-* is not CALL-1', rowNamed(['CALL-WEB-*'], 'CALL-1'), false);
  const serverEnded = `2026-10-26T22:31:35.175149Z  INFO call_service: [call] session end room=${G} peer=${'a'.repeat(64)}:${G} mode=p2p disposition=server-timeout duration_ms=61000 paired_ms=- offer_in=0`;
  check('R6 a session the SERVICE ended is not forgiven in CALL-WEB-6', verdictIn(serverEnded, 'CALL-WEB-6'), 'unread-shape');

  // THE NEW NOTABLE LINES: narration in every row.
  for (const [name, line] of [
    ['the hourly sweep of invitation-link asks', L('AppController', `[CRON] cleanupStalePendingInvitations: 0 invitation-link ask(s) awaiting a member - {}`)],
    ['the community removal lock taken', D('ChannelService', `[WORKSPACE] removal lock held workspace=w-1`)],
    ['a removal of a non-member', D('ChannelService', `[WORKSPACE] removal of a non-member, nothing to compare workspace=w-1 target=bbbbbbbb`)],
  ])
    check(`R6 notable    ${name}`, matches(NOTABLE_RULES, line) && verdictIn(line, null) === 'unclaimed', true);

  // AND THE BUCKETS srvReport BUILDS FROM THEM, over an injected reader (no estate is reached).
  const dup = L('MessagingService', `[COMMIT][commit-1234abcd] DUPLICATE group=${G} device=${DEV} baseEpoch=4 - already accepted, answered again`);
  const asRow = (row) => srvReport((s) => (s === 'chat-delivery-service' ? [dup] : []), '1m', { row })['chat-delivery-service'];
  const inDup = asRow('DUP-1');
  check('R6 srvReport: DUP-1 keeps its own line, reported and clean', [inDup.clean, inDup.expectedCount, inDup.outOfRowCount ?? 0, inDup.notableCount ?? 0], [true, 1, 0, 0]);
  const inFloor = asRow('FLOOR-1');
  check('R6 srvReport: FLOOR-1 is NOT clean on the same line', [inFloor.clean, inFloor.outOfRowCount, inFloor.lines], [false, 1, 1]);
  check('R6 srvReport: the out-of-row line says which rows expect it', /expected only in DUP-\*/.test(inFloor.outOfRow[0]), true);
  check('R6 srvReport: no row named is not clean either', asRow(null).clean, false);
  // THE HOURLY COMMIT REPORT IS LIFTED OUT OF EVERY ROW'S WINDOW (DEV-6, alpha.6): a busy group, a
  // hole, even a failed report - none gates a row, and the count says they were there.
  const hourly = [
    L('AppController', '[CRON] reportCommitLogHealth: commit rate over the last hour - 248 commit(s) in 20 group(s); per group p50=4 p90=20 max=40; busiest single committer per group p50=2 p90=10 max=20; 1 group(s) at >= 8 by one device'),
    W('AppController', `[CRON] reportCommitLogHealth: 1 group(s) have a HOLE in their commit log - 2 epoch(s) between the oldest retained commit and the head were accepted and never recorded, so no device below one can replay past it and only a re-Welcome reaches the head. Newest 1 of 1: ${G}(first hole at 4, 2 missing, log 1..9, after 2026-10-26T20:00:00.000Z)`),
  ];
  for (const row of ['DEV-6', 'KILL-1', null]) {
    const r = srvReport((s) => (s === 'chat-delivery-service' ? hourly : []), '1m', { row })['chat-delivery-service'];
    check(`R6 srvReport: the hourly commit report is no row's (${row ?? 'no row'})`, [r.clean, r.hourlyCommitReportCount, r.lines, r.outOfRowCount ?? 0, r.errorCount ?? 0], [true, 2, 0, 0, 0]);
  }
  // WHICH ROW A PASS'S WINDOW IS JUDGED AS (`run.mjs`): the one row it recorded, else none.
  check('R6 windowRow: a single-row pass owns its window', windowRow([{ id: 'DUP-1' }]), 'DUP-1');
  check('R6 windowRow: the same row recorded twice is still one row', windowRow([{ id: 'CC-2' }, { id: 'CC-2' }]), 'CC-2');
  check('R6 windowRow: two rows cannot share a window - strict', windowRow([{ id: 'DUP-1' }, { id: 'FLOOR-1' }]), null);
  check('R6 windowRow: a pass that recorded nothing names no row', windowRow([]), null);
}


console.log(failures ? `\n${failures} FAILURE(S)` : '\nall good');
process.exit(failures ? 1 : 0);
