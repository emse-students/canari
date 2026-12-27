/**
 * THE COPIES THIS REPOSITORY KEEPS ON PURPOSE, AND THE ONE LIST OF THEM.
 *
 * Two gates read this and they ask opposite questions. `declared-duplicates.test.mjs` asks whether
 * every copy in a group still AGREES - a group that drifts is the "three of the four agree" state
 * this repo calls the worst a convention can be in. `undeclared-duplicates.test.mjs` asks the
 * converse: whether a duplicate body it FOUND is one of these, or one nobody decided on.
 *
 * It is one list because the two questions share one answer. A second copy of it would be a
 * declared duplicate of the declared-duplicate list, which is the joke this file exists to avoid.
 *
 * `exact` - byte for byte, comments included. For a file copied wholesale between packages.
 * `code`  - identical once comments and blank lines are dropped. For two files that legitimately
 *           introduce themselves differently but must BEHAVE identically.
 *
 * TO ADD A GROUP: name the files and say WHY they are duplicated rather than shared. To REMOVE
 * one: delete the entry in the same change that deletes the duplication.
 *
 * A COPIED MODULE NEEDS ONE SPEC, NOT ONE PER COPY (WP-TEST-TOOLING-REFORM, 2026-10-21). An
 * `exact` group pins every copy to the same bytes, so a spec run against the FIRST file of the
 * group proves the behaviour of all of them; a byte-identical spec beside each other copy ran the
 * same assertions on the same text and caught nothing more. The spec lives beside the first file,
 * and the copies' specs were deleted. The ONE exception is a spec that builds its input with a
 * dependency each service resolves for itself: `http-error-log.spec.ts` constructs an `AxiosError`
 * from THAT service's `axios`, so each copy of it asks a question the other cannot (does this
 * service's axios produce an error the renderer reads without leaking), and both stay, declared
 * below. Read docs/wiki/test-suite-reform.md, section 7.2, before re-adding a copied spec.
 */
export const DECLARED_GROUPS = [
  {
    what: 'semver precedence (`compareSemver`), pre-releases included',
    compare: 'exact',
    why: 'the client floor (`minClientVersion`) is judged on the client and guarded on core-service, and a floor naming a pre-release (`1.8.3-alpha.1`) locks out the wrong builds if the two order versions differently. No shared TS package, for the reason the CORS allowlist below gives; the comparison sits alone in its file so the copies are identical, and its spec sits beside the core-service copy (`semver.spec.ts`). A THIRD hand-written precedence copy, `tools/version-report/lib.mjs` (`compareVersions`), cannot import TS: the three must move together.',
    files: [
      'frontend/src/lib/utils/semverCompare.ts',
      'apps/core-service/src/platform/semver-compare.ts',
    ],
  },
  {
    what: 'the unwrap of a request body a client packed as one text leaf to pass the edge WAF leaf wall (`unpackJsonBody`)',
    compare: 'exact',
    why: 'no shared TS package, for the reason the CORS allowlist below gives; each image must carry the middleware itself. A copy that drifted would unpack differently from the other, which `packed-body-copies.test.mjs` also asserts together with the spec.',
    files: [
      'apps/chat-delivery-service/src/packed-body.ts',
      'apps/social-service/src/packed-body.ts',
    ],
  },
  {
    what: 'the SIGTERM drain a release relies on to retire a replica without dropping a request',
    compare: 'exact',
    why: 'no shared TS package, for the reason the CORS allowlist below gives; each image must carry the handler itself',
    files: [
      'apps/chat-delivery-service/src/drain-on-sigterm.ts',
      'apps/core-service/src/drain-on-sigterm.ts',
      'apps/media-service/src/drain-on-sigterm.ts',
      'apps/social-service/src/drain-on-sigterm.ts',
    ],
  },
  {
    what: 'the review cohort: which accounts are the store reviewers, the SQL that names them, and the refusal at its boundary',
    compare: 'exact',
    why: 'core-service keeps the cohort apart in search, the directory and profiles; social-service in posts, lives, follows, mentions, the shop and booking spaces; chat-delivery-service in conversations and calls. The three must agree on who is in it, from one secret. No shared TS package, for the reason the CORS allowlist below gives; the file imports only @nestjs/common, which every copy resolves the same. Its spec sits beside the core-service copy.',
    files: [
      'apps/core-service/src/review-cohort.ts',
      'apps/social-service/src/review-cohort.ts',
      'apps/chat-delivery-service/src/review-cohort.ts',
    ],
  },
  {
    what: 'whether TypeORM may build the schema from the entities: an explicit TYPEORM_SYNCHRONIZE=1, refused next to NODE_ENV=production',
    compare: 'exact',
    why: 'each service that owns a schema must refuse it itself at boot; no shared TS package, for the reason the CORS allowlist below gives. Its spec sits beside the core-service copy.',
    files: [
      'apps/core-service/src/typeorm-synchronize.ts',
      'apps/social-service/src/typeorm-synchronize.ts',
      'apps/chat-delivery-service/src/typeorm-synchronize.ts',
      // No TypeORM here: the same switch lets the local and CI estates apply the media index's own
      // schema files at boot (media-index-postgres.ts), and refuses it next to production.
      'apps/media-service/src/typeorm-synchronize.ts',
    ],
  },
  {
    what: 'the declaration of path parameters and the global guard that reads it',
    compare: 'exact',
    why: 'no shared TS package, for the reason the CORS allowlist below gives; each service provides the guard in its own AppModule (route-params-wired.test.mjs), and the one spec sits beside the first copy',
    files: [
      'apps/social-service/src/common/route-params.ts',
      'apps/core-service/src/common/route-params.ts',
      'apps/media-service/src/common/route-params.ts',
      'apps/chat-delivery-service/src/common/route-params.ts',
    ],
  },
  {
    what: 'the CORS origin allowlist every service applies',
    compare: 'exact',
    why: 'no shared TS package; one would add a build stage and the --install-links trap to four production images (see the docblock in any copy)',
    files: [
      'apps/chat-delivery-service/src/cors-origins.ts',
      'apps/core-service/src/cors-origins.ts',
      'apps/media-service/src/cors-origins.ts',
      'apps/social-service/src/cors-origins.ts',
    ],
  },
  {
    what: 'the NestJS framework-boot assertion',
    compare: 'exact',
    why: 'each app must assert its OWN resolved tree, so the test has to live in each app; only the assertion is shared',
    files: [
      'apps/chat-delivery-service/src/framework-boot.spec.ts',
      'apps/core-service/src/framework-boot.spec.ts',
      'apps/media-service/src/framework-boot.spec.ts',
      'apps/social-service/src/framework-boot.spec.ts',
    ],
  },
  {
    what: 'the server-to-server secret check every exposed internal route makes',
    compare: 'code',
    why: 'one credential, three services, and no shared TS package - each copy introduces itself with the routes IT gates, which is why this is compared as code rather than exactly',
    files: [
      'apps/core-service/src/internal/internal-secret.util.ts',
      'apps/media-service/src/media/internal-secret.util.ts',
      'apps/social-service/src/internal/internal-secret.util.ts',
    ],
  },
  {
    what: 'the per-user X-Internal-Token HMAC nginx mints, as each auth guard verifies it',
    compare: 'exact',
    why: 'three guards with three DIFFERENT refusal policies (backlog, "THREE SERVICES REFUSE AN UNSIGNED CALLER") share one signature check, and no shared TS package exists to hold it; the policies stay in each guard, only the HMAC is this file',
    files: [
      'apps/chat-delivery-service/src/guards/internal-token.ts',
      'apps/core-service/src/common/guards/internal-token.ts',
      'apps/social-service/src/common/guards/internal-token.ts',
    ],
  },
  {
    what: 'the block check that refuses to pull a blocker into a shared space',
    compare: 'code',
    why: 'the same refusal at two different mutations - a group add and a salon invitation - so each copy names its own call site in prose and must decide identically',
    files: [
      'apps/chat-delivery-service/src/utils/user-blocks.ts',
      'apps/social-service/src/common/user-blocks.ts',
    ],
  },
  {
    what: 'the rendering of a failed outbound HTTP call for a log line, and its spec',
    compare: 'exact',
    why: 'an AxiosError carries the x-internal-secret header of the call; both services call each other and a divergence would let one of them log it again. No shared TS package exists, so the copies and the spec that proves they leak nothing are identical.',
    files: [
      'apps/core-service/src/common/http-error-log.ts',
      'apps/social-service/src/common/http-error-log.ts',
    ],
  },
  {
    what: 'the spec of the failed-call log renderer',
    compare: 'exact',
    why: 'the one copied spec kept on purpose: it builds its AxiosError with the axios THIS service resolved, so each copy proves the no-leak property against its own dependency tree, which a spec run in the other service cannot (see the header of this file)',
    // Read by tools/test-inventory: a copy of this spec is NOT a deletion candidate.
    keepEachCopy: true,
    files: [
      'apps/core-service/src/common/http-error-log.spec.ts',
      'apps/social-service/src/common/http-error-log.spec.ts',
    ],
  },
  {
    what: 'the RFC 5545 primitives, client and server',
    compare: 'exact',
    why: 'a person can export an .ics from the app AND subscribe to the association feed the server serves; the two must describe the same evening - same UID, same UTC stamps, same one-hour default - and no shared TS package exists to hold the rules once',
    files: ['frontend/src/lib/calendar/ics.ts', 'apps/social-service/src/associations/ics.ts'],
  },
  {
    what: 'the Minesweeper engine, client and server',
    compare: 'code',
    why: 'the server replays a ranked game to decide whether a score is a cheat, so it must reach the SAME verdict as the client that produced it - a divergence rejects honest players or accepts dishonest ones',
    files: [
      'frontend/src/lib/minesweeper/game.ts',
      'apps/social-service/src/minesweeper/engine/game.ts',
    ],
  },
  {
    what: 'the evidence of a Minesweeper cheat (pace and odds), client and server',
    compare: 'exact',
    why: 'the client judges a ranked game as it is played and springs the trap, the server judges the log it receives and refuses the win: they must reach the SAME verdict from the same moves, or an honest player is trapped on a board the server would have accepted, or a cheat the server refuses never meets the trap. The file imports nothing (the engine is a different import path on each side), which is what lets the copies be identical; docs/wiki/frontend/modules/minesweeper.md, "Cheat evidence".',
    files: [
      'frontend/src/lib/minesweeper/cheat.ts',
      'apps/social-service/src/minesweeper/cheat.ts',
    ],
  },
  {
    what: 'the packed move log of a Minesweeper submit, client and server',
    compare: 'exact',
    why: 'the client packs the log and the server unpacks it: the two halves of one wire format, so a drift corrupts every ranked win. The file imports nothing, which is what lets the copies be identical.',
    files: [
      'frontend/src/lib/minesweeper/movePacking.ts',
      'apps/social-service/src/minesweeper/movePacking.ts',
    ],
  },
  {
    what: 'the one name precedence, on the server side',
    compare: 'exact',
    why: 'one question - "what is this person called" - answered by a push notification title, a ring banner, a member list and a post notification, across two services. A third implementation exists in the frontend and CANNOT be a copy (different runtime, localized fallback), so the two halves of the guarantee are different mechanisms: identical text here, identical ANSWERS through libs/contracts/user-display-name.cases.json, which the two specs (chat-delivery and the frontend) read - the social-service copy is proven by being these bytes. The file declares the minimal row shape itself rather than the model on either side, which is what lets the copies be identical.',
    files: [
      'apps/chat-delivery-service/src/utils/user-display-name.ts',
      'apps/social-service/src/utils/user-display-name.ts',
    ],
  },
  {
    what: "a booking space's wall clock (D25), server and screen",
    compare: 'exact',
    why: "one question - \"what instant is this local time in the space's zone, and back\" - answered by the server for every rule and booking and by the organiser's and booker's screens for every date they show or take, which must not disagree on a DST night. No shared TS package between the NestJS service and the SvelteKit app, and the file has no import, which is what lets the copies be identical.",
    files: [
      'apps/social-service/src/bookings/zoned-time.ts',
      'frontend/src/lib/bookings/zonedTime.ts',
    ],
  },
  {
    what: 'the presence-audience question, validated on both answering services',
    compare: 'exact',
    why: 'the gateway asks chat-delivery (shared conversations) and social-service (shared communities) ONE question, `{ viewerId, userIds }`, and takes the union of the answers - so the two must parse it identically, or one half refuses what the other answers and every presence read is a 503. No shared TS package; the cap is the same number as MAX_PRESENCE_USERS in the gateway, pinned by libs/contracts/presence-audience.cases.json, which the chat-delivery spec and presence.rs read (the social-service copy is these bytes).',
    files: [
      'apps/chat-delivery-service/src/utils/presence-audience.ts',
      'apps/social-service/src/utils/presence-audience.ts',
    ],
  },
  {
    what: 'which path a sign-in handoff may land on, server and client',
    compare: 'exact',
    why: 'one question - "may a handoff land on this path" - answered by core-service, which refuses a mint for any other dest, and by the client, which hands off a link tapped in a message and passes a return path to a site sign-in only for such a path; the two must not disagree. No shared TS package between the NestJS service and the SvelteKit app; the file imports nothing, which is what lets the copies be identical. Its spec sits beside the core-service copy and reads libs/contracts/handoff-dest.cases.json.',
    files: [
      'apps/core-service/src/auth/handoff/handoff-dest.ts',
      'frontend/src/lib/navigation/handoffDest.ts',
    ],
  },
  {
    what: "a booking space's booking window (D26), server and screen",
    compare: 'exact',
    why: 'one question - "may this range be booked now" - decided by the server on its own clock and drawn by the grid on the device clock, which must not disagree on a rule or its order. No shared TS package between the NestJS service and the SvelteKit app; the file takes plain numbers rather than either side\'s model, which is what lets the copies be identical, and both specs read libs/contracts/booking-window.cases.json.',
    files: [
      'apps/social-service/src/bookings/booking-window.ts',
      'frontend/src/lib/bookings/bookingWindow.ts',
    ],
  },
  {
    what: 'what a name may hold: invisible characters judged per grapheme, a nickname normalized, a role name refused',
    compare: 'exact',
    why: 'one question - "is this text writing or hiding" - answered by the client before a nickname frame or a role name is sent, by every reader of an MLS frame (no server checks those), and by the server for a community nickname or a role name; the two must not disagree. No shared TS package; the file takes plain strings and imports nothing, which is what lets the copies be identical, and both specs read libs/contracts/conversation-nickname.json.',
    files: [
      'frontend/src/lib/utils/users/visibleText.ts',
      'apps/social-service/src/channels/visible-text.ts',
    ],
  },
  {
    what: 'the reading of a submitted form answer, screen and spreadsheet',
    compare: 'exact',
    why: 'one question - "what did this person answer" - asked by the responses table and by the XLSX export an hour later, and those two must not be able to disagree. No shared TS package, and the file declares the minimal question shape itself rather than the model on either side, which is what lets the copies be identical.',
    files: ['frontend/src/lib/forms/answerText.ts', 'apps/social-service/src/forms/answer-text.ts'],
  },
  {
    what: 'what a formatted short form answer (number, phone, e-mail) may say, and what is stored for it',
    compare: 'exact',
    why: 'one question - "may this text be sent" - asked by the fill page before the send and by the server before it stores, which is authoritative; they must not disagree, or a person is told yes and refused. No shared TS package; the file imports nothing, like the answer reading above.',
    files: [
      'frontend/src/lib/forms/answerFormat.ts',
      'apps/social-service/src/forms/answer-format.ts',
    ],
  },
  {
    what: 'which form options rule each other out (anonymous, public, payment, grant, audience, file) and the tier a guest pays',
    compare: 'exact',
    why: 'the editor shuts a switch and the server refuses a save by the SAME pairs, so the answer cannot depend on the order the switches were clicked (owner, 2026-11-06). No shared TS package, for the reason the answer reading above gives; the file imports nothing. Its spec sits beside the frontend copy.',
    files: [
      'frontend/src/lib/forms/formOptionRules.ts',
      'apps/social-service/src/forms/form-option-rules.ts',
    ],
  },
  {
    what: 'where the cursus of an anonymous form answer came from (the account or the respondent), and when the list and the export say so',
    compare: 'exact',
    why: 'the export (server) and the responses list (screen) read ONE snapshot key by ONE rule, so a certified promo is never mixed silently with a declared one (review, 2026-11-21). No shared TS package, for the reason the option rule above gives; the file imports nothing. Its specs sit beside both copies.',
    files: [
      'frontend/src/lib/forms/respondentSource.ts',
      'apps/social-service/src/forms/respondent-source.ts',
    ],
  },
  {
    what: 'the priced grid (`product_grid`): its stored shape, its refusal codes, the rule a definition and an answer obey, and how a quantity becomes a priced line',
    compare: 'exact',
    why: 'the editor refuses what the save refuses, and the fill page totals what the submit charges, so both must read the grid by one rule; the server still recomputes every amount. No shared TS package, and the file imports nothing. Its spec sits beside the social-service copy.',
    files: [
      'apps/social-service/src/forms/product-grid-contract.ts',
      'frontend/src/lib/forms/productGridContract.ts',
    ],
  },
  {
    what: 'the rule an account id is minted under, read again where media-service is handed one (`userIdRuleBroken`)',
    compare: 'exact',
    why: 'core-service mints every account id under it; media-service refuses an id no account could carry at its account erasure route, before recording anything under it. Two NestJS packages with no shared library, like `drain-on-sigterm.ts`.',
    files: ['apps/core-service/src/users/user-id.ts', 'apps/media-service/src/media/user-id.ts'],
  },
  {
    what: 'the body-field decorators that bound a JSON body for the WAF leaf guard (`BoundedArray`, `BoundedString`, `NestedEach`, `NestedIfObject`, `OnlyKeys`, `NoStrayKeys`, `StrictBody`)',
    compare: 'exact',
    why: 'social-service, core-service and chat-delivery-service are two NestJS packages with no shared library, like `drain-on-sigterm.ts`; each declares its request bodies with them (docs/wiki/infrastructure/request-body-ceiling.md). `request-body-leaves-copies.test.mjs` pins the same bytes.',
    files: [
      'apps/social-service/src/common/loose-body.ts',
      'apps/core-service/src/common/loose-body.ts',
      'apps/chat-delivery-service/src/common/loose-body.ts',
    ],
  },
  {
    what: 'the counter that says a recurring log line once, then at each power of ten (`RepeatCounter`)',
    compare: 'exact',
    why: 'chat-gateway and call-service are two crates with no shared library; each counts its refused upgrades with it. A shared crate was judged not worth its Dockerfile, CI-filter and lockfile cost (roadmap, 2026-12-06): the byte-identity check is the guard.',
    files: ['apps/chat-gateway/src/log_repeat.rs', 'apps/call-service/src/log_repeat.rs'],
  },
  {
    what: 'which origins a socket upgrade may name (`UpgradeOrigins`)',
    compare: 'exact',
    why: 'chat-gateway and call-service are two crates with no shared library, and both sockets must read `ALLOW_ORIGIN` by one rule. Its tests sit in the file, so each crate runs them. A shared crate was judged not worth its Dockerfile, CI-filter and lockfile cost (roadmap, 2026-12-06): the byte-identity check is the guard.',
    files: ['apps/chat-gateway/src/origin.rs', 'apps/call-service/src/origin.rs'],
  },
  {
    what: 'the one lock-wait loop of the integration suites: reached, settled without waiting, or bounded with a dump',
    compare: 'code',
    why: 'social-service and chat-delivery are two packages with no shared TS package, and both suites must fail a wait that never comes by ONE rule (a message, never a jest timeout). Each file introduces itself with the folder its own build excludes, which is why this is compared as code.',
    files: [
      'apps/social-service/src/common/lock-wait.it-fixture.ts',
      'apps/chat-delivery-service/src/testing/lockWait.ts',
    ],
  },
  {
    what: 'the one way an integration spec builds a table: every migration that shapes it, in filename order (`applyMigrationsShaping`)',
    compare: 'code',
    why: 'core-service and chat-delivery are two build units (each `rootDir` is its own package) with no shared TS package, and both suites must build a table by ONE rule - a spec naming one migration file missed the column a later one added, twice (review of #4427). Each file introduces itself with the folder its own build excludes, which is why this is compared as code.',
    files: [
      'apps/core-service/src/testing/migrations.it-fixture.ts',
      'apps/chat-delivery-service/src/testing/migrations.ts',
    ],
  },
];

/**
 * Shared idioms that are NOT shared decisions, and which extracting would make worse.
 *
 * A group belongs here only when the two copies would still have to be read together after the
 * extraction - when the thing they have in common is a SHAPE, not a rule. Clearing a timer you
 * own is that: a helper named `clearLongPressTimer` imported by two unrelated components would
 * have to take the timer as an argument and give it back, which is longer than the four lines it
 * replaces and makes each component's own state readable from somewhere else.
 *
 * THE BAR IS DELIBERATELY HIGHER THAN FOR A DECLARED GROUP. A declared group says "these must
 * agree"; an entry here says "these agreeing means nothing", so it must say why a divergence
 * would be HARMLESS. If a divergence would be a defect, it is a declared group instead.
 */
export const ACKNOWLEDGED_IDIOMS = [
  {
    what: 'the IPv4 and IPv6 address classification of the SSRF guard (`embeddedIpv4`, `BLOCKED_IPV6`, `isPrivateIpv6`)',
    why: 'chat-delivery-service and social-service share no package (the CORS allowlist group explains why), and the SSRF address tables must stay in step in both: the mirror comment in `ssrf-guard.ts` names the other copy, and each side has its own spec of the private ranges.',
    files: [
      'apps/chat-delivery-service/src/utils/url-guard.ts',
      'apps/social-service/src/common/ssrf-guard.ts',
    ],
  },
  {
    what: 'how a typed answer of a CanaQuiz is compared (`normalizeTypedAnswer`), editor and server',
    why: 'social-service and the frontend share no package, and the rule is four chained string calls. Both copies are pinned together by `libs/contracts/canaquiz-question.cases.json` (the accepted_duplicate cases) which each side runs, so a divergence fails a spec; docs/wiki/frontend/modules/canaquiz.md, "One validator, two implementations".',
    files: [
      'frontend/src/lib/canaquiz/validate.ts',
      'apps/social-service/src/canaquiz/canaquiz-question.ts',
    ],
  },
  {
    what: 'clearing a long-press timer the component owns',
    why: 'the shape is shared, the decision is not - one cancels a message action sheet, the other a Minesweeper flag, and neither would be wrong if the other changed. Extracting it would hand each component its own state back through an argument.',
    files: [
      'frontend/src/lib/components/messages/MessageBubble.svelte',
      'frontend/src/lib/components/settings/MinesweeperModal.svelte',
    ],
  },
  {
    what: 'the calendar date in Europe/Paris (`parisDate`), an Intl.DateTimeFormat call',
    why: 'one idiom in two runtimes that share no package: the browser decides whose birthday ring to draw today, core-service which Lydia contract year today falls in. Neither decision follows the other, and the body is the standard library formatting a date - extracting it would mean a package for six lines.',
    files: [
      'frontend/src/lib/birthdays/birthdaysToday.svelte.ts',
      'apps/core-service/src/platform/lydia-contract.ts',
    ],
  },
  {
    what: 'adding one group of possible mine counts to the sums reached so far (Minesweeper, the mines-left reasoning)',
    why: 'the engine (`game.ts` and its server twin) is frozen per generator and imports nothing, so it cannot share a function with the client-only bulb (`hint.ts`, owner 2026-11-25). A divergence would only change what the bulb lights in an unranked game, never a board or a replay, and `hint.test.ts` pins the bulb on its own; docs/wiki/frontend/modules/minesweeper.md, "The bulb".',
    files: [
      'frontend/src/lib/minesweeper/game.ts',
      'frontend/src/lib/minesweeper/hint.ts',
      'apps/social-service/src/minesweeper/engine/game.ts',
    ],
  },
  {
    what: 'the Meta in-app browser gate: which user agent is a Messenger, Facebook, Instagram or Threads browser, which request it is refused, and the one page that sends it away',
    compare: 'exact',
    why: 'ONE definition enforced by every site of the ecosystem and by MiConnect (owner, 2026-11-25): libs/leave-in-app-browser is the source, tested there and generating the nginx gate of MiConnect; each SvelteKit site carries a byte-identical copy at its own path (the copy of each GitHub sibling joins tools/ecosystem-shape in the pull request that vendors it). The frontend cannot import it from libs/ into the client bundle it ships; docs/wiki/frontend/leaving-in-app-browsers.md.',
    files: ['libs/leave-in-app-browser/detect.ts', 'frontend/src/lib/leaveInAppBrowser/detect.ts'],
  },
  {
    what: 'the Meta in-app browser gate, server half: the requests gated, the headers and hashed CSP of the interstitial',
    compare: 'exact',
    why: 'the source and its Canari copy, for the reason the group above gives.',
    files: ['libs/leave-in-app-browser/gate.ts', 'frontend/src/lib/leaveInAppBrowser/gate.ts'],
  },
  {
    what: 'the Meta in-app browser interstitial: the one static page, French and English, with its one hashed script',
    compare: 'exact',
    why: 'the source and its Canari copy, for the reason the group above gives; the copy MiConnect serves is written by libs/leave-in-app-browser/generate.ts and held by its --check.',
    files: [
      'libs/leave-in-app-browser/interstitial.html',
      'frontend/src/lib/leaveInAppBrowser/interstitial.html',
    ],
  },
];
