/**
 * THE SERVED ROUTES THAT HAVE NO CALLER IN THIS REPOSITORY, AND WHY EACH MAY STAND (owner, 2026-12-23).
 *
 * `route-callers.test.mjs` fails on a served route with no caller that is not named here, and on
 * an entry here whose route is no longer served or has gained a caller (no stale entry, no
 * redundant one). Two lists, because they answer two different questions:
 *
 * - `EXCEPTIONS` - the route is DECIDED to stand without an in-repo caller. A category and a one
 *   line reason say who calls it instead (or until when it stays).
 * - `ORPHANS_TO_DECIDE` - the route is NOT decided: nobody calls it and nobody has said it may
 *   stay. It is listed so the gate lands green, dated, with what was found and a recommendation,
 *   and a backlog entry empties it (the list is empty today). NEVER add a
 *   new orphan here to get past the gate: a new route needs its caller (or an exception) in the
 *   pull request that adds it.
 *
 * The same table is on the wiki page `docs/wiki/route-callers.md`; change both.
 */

/**
 * The categories, and what each entry of one MUST also carry.
 * - `external-callback` - a third party calls it (a payment provider, a mail relay).
 * - `internal-service` - another service or an operator reaches it with the internal secret.
 * - `operations-tool` - a runbook or a `tools/` script a human runs.
 * - `legacy-shim` - kept for older apps; `removal` names the condition or date
 *   (docs/wiki/legacy-compatibility.md).
 * - `public-api` - a sibling repository calls it; `callerRepo` names which.
 * - `edge-alias` - the edge rewrites a public name onto it.
 * - `built-indirectly` - a caller exists but assembles the path across statements or files, which
 *   a text scan cannot join; `evidence: { file, includes }` names it and the test re-reads it, so
 *   an entry whose caller is deleted fails.
 * - `built-ahead` - a route built before the screen that will call it, in a named slice of a decided
 *   plan: `callerSlice` names that slice, `evidence` is a docs/wiki/backlog.d entry with a `target:` line whose
 *   text names the route in backticks, re-read by the test: deleting that entry when the slice ships (or the caller
 *   landing, which the redundant-entry check catches) fails the declaration, so it never outlives its slice.
 */
export const CATEGORIES = {
  'external-callback': [],
  'internal-service': [],
  'operations-tool': [],
  'legacy-shim': ['removal'],
  'public-api': ['callerRepo'],
  'edge-alias': [],
  'built-indirectly': ['evidence'],
  'built-ahead': ['callerSlice', 'evidence'],
};

export const EXCEPTIONS = [
  // --- a sibling repository calls it ---
  {
    route: 'GET /api/auth/handoff/jwks',
    evidence: {
      file: 'libs/handoff/handoff-verify.ts',
      includes: 'createRemoteJWKSet',
    },
    category: 'public-api',
    callerRepo: 'MiGallery, Sky, Le Cercle, Portail-etu',
    reason:
      'the public keys a sibling site verifies a sign-in handoff with (`createRemoteJWKSet` in libs/handoff), fetched by the site, never by the app',
  },
  {
    route: 'GET /api/public/cotisant-status',
    evidence: {
      file: 'docs/wiki/cercle-link.md',
      includes: 'GET /api/public/cotisant-status',
    },
    category: 'public-api',
    callerRepo: 'Le Cercle',
    reason: 'the inbound cotisant-status check, X-Api-Key gated (docs/wiki/cercle-link.md)',
  },
  {
    route: 'GET /api/public/carte',
    evidence: {
      file: 'docs/wiki/anonymous-surface.md',
      includes: 'GET /api/public/carte?space=',
    },
    category: 'public-api',
    callerRepo: 'Portail-etu',
    reason:
      'the public showcase reads the published map (`?space=`); the no-space branch is a legacy shim with its own removal entry in docs/wiki/legacy-compatibility.md',
  },
  {
    route: 'GET /api/public/associations/:id/members',
    evidence: {
      file: 'docs/wiki/anonymous-surface.md',
      includes: 'GET /api/public/associations/:id/members',
    },
    category: 'public-api',
    callerRepo: 'Portail-etu',
    reason: 'the showcase roster (docs/wiki/anonymous-surface.md)',
  },
  {
    route: 'GET /api/public/members/:memberId/avatar',
    evidence: {
      file: 'docs/wiki/anonymous-surface.md',
      includes: 'GET /api/public/members/:memberId/avatar',
    },
    category: 'public-api',
    callerRepo: 'Portail-etu',
    reason:
      'the roster photo, an URL the server itself puts in the roster rows (public-member.ts); a browser of the showcase fetches it',
  },
  // --- a third party or a client outside the app calls it ---
  {
    route: 'POST /api/external/gallery/notices',
    category: 'external-callback',
    reason: 'MiGallery announces new photos here, x-api-key gated (docs/wiki/migallery-notices.md)',
  },
  {
    route: 'POST /api/payments/lydia-request-callback',
    category: 'external-callback',
    evidence: {
      file: 'apps/core-service/src/payment/lydia-payment-provider.ts',
      includes: '/api/payments/lydia-request-callback',
    },
    reason: 'Lydia answers a payment request here; the server builds the URL it hands to Lydia',
  },
  {
    route: 'POST /api/payments/lydia-business-webhook',
    category: 'external-callback',
    evidence: {
      file: 'apps/core-service/src/payment/lydia-payment-provider.ts',
      includes: 'lydia-business-webhook',
    },
    reason:
      'Lydia notifies a Business account event (BUSINESS_VALIDATED) at the URL given as `webhook`',
  },
  {
    route: 'GET /api/bookings/:bookingId/calendar.ics',
    category: 'external-callback',
    evidence: {
      file: 'apps/social-service/src/bookings/booking-calendar.ts',
      includes: 'calendar.ics?u=',
    },
    reason:
      'a calendar app fetches the signed link the booking shows; the app only displays the link',
  },
  // --- an operator or a script reaches it ---
  {
    route: 'POST /api/internal/media/classify-unclassified',
    category: 'operations-tool',
    reason:
      'the one-off classification pass an operator runs with the internal secret (docs/wiki/runbooks/media-reclaim-switch-on.md)',
  },
  {
    route: 'POST /api/media/internal/reclaim-orphans',
    category: 'operations-tool',
    reason:
      'the manual run of the orphan reconciler the hourly sweep also runs (docs/wiki/runbooks/media-reclaim-switch-on.md)',
  },
  {
    route: 'GET /api/internal/account-erasure/journal',
    category: 'operations-tool',
    evidence: {
      file: 'apps/core-service/src/account-erasure/restore-replay.ts',
      includes: '/api/internal/account-erasure',
    },
    reason:
      'infrastructure/backup/restore.sh reads the erasure journal through restore-replay.ts before a restore',
  },
  // --- the edge rewrites a public name onto it ---
  {
    route: 'GET /ws',
    evidence: {
      file: 'infrastructure/local/Dockerfile.frontend',
      includes: 'location /api/call {',
    },
    category: 'edge-alias',
    reason:
      'call-service answers it, the client opens it as `/api/call` and the edge location of that name rewrites it (Dockerfile.frontend `location /api/call`)',
  },
  // --- kept for older apps, each with its removal condition ---
  {
    route: 'POST /api/associations/calendar/feed-signature',
    category: 'legacy-shim',
    removal:
      'fewer than 10 distinct pair links over 7 days AND floor at the token release (docs/wiki/legacy-compatibility.md, the `sig` agenda link entry)',
    reason: 'signs the subscription URL a store build older than the token link still asks for',
  },
  {
    route: 'PUT /api/associations/read-grants/comments',
    category: 'legacy-shim',
    removal:
      'the floor passes the stable that carries the retirement (docs/wiki/backlog.d/withheld-client-branches-removal.md)',
    reason:
      'answers 204 and ignores the retired "voit les commentaires" switch for admin sheets of builds before 2026-12-23',
  },
  {
    route: 'GET /api/posts/my-scheduled',
    category: 'legacy-shim',
    removal:
      'floor past the release carrying scheduled-to-edit AND a week with no [LEGACY] line on production (docs/wiki/legacy-compatibility.md)',
    reason: 'builds before the new editors strip read it',
  },
  {
    route: 'GET /api/channels/workspaces/by-slug/:slug',
    category: 'legacy-shim',
    removal:
      'floor past the stable carrying "a community is read by its id" (#5222, 2026-12-23; docs/wiki/legacy-compatibility.md, the community-by-slug entry)',
    reason:
      'builds up to the release before #5222 open a community by slug; the client now asks by id',
  },
  // --- built ahead of the screen that will call it (VSS referents on a PC, slice 4) ---
  ...[
    'POST /api/vss/pairing/:address/claim',
    'POST /api/vss/pairing/:address',
    'GET /api/vss/pairing/:address',
    'POST /api/vss/pairing/:address/ack',
  ].map((route) => ({
    route,
    category: 'built-ahead',
    callerSlice: 'slice 4 of docs/wiki/protocols/vss-referent-pc-slices.md (the gesture and the web opening)',
    evidence: { file: 'docs/wiki/backlog.d/p2-vss-referents-on-a-pc.md', includes: `\`${route}\`` },
    reason:
      'the pairing mailbox of a referent PC, built ahead of slice 4, which draws the QR and scans it',
  })),
  // --- built ahead of the screen that will call it (recurring events, the exception screens) ---
  ...[
    'PUT /api/associations/:id/events/:eventId/occurrences/:key',
    'DELETE /api/associations/:id/events/:eventId/occurrences/:key',
  ].map((route) => ({
    route,
    category: 'built-ahead',
    callerSlice:
      'the exception screens of docs/wiki/backlog.d/calendar-recurrence-exception-screens.md (move, cancel or reword one session)',
    evidence: {
      file: 'docs/wiki/backlog.d/calendar-recurrence-exception-screens.md',
      includes: `\`${route}\``,
    },
    reason:
      'changes or restores one session of a recurring event, built with the series and ahead of the menu on the event detail that will call it',
  })),
  // --- a caller exists, but assembles the path where a text scan cannot join it ---
  {
    route: 'PUT /api/media/upload/session/:id/parts/:index',
    category: 'built-indirectly',
    evidence: { file: 'frontend/src/lib/utils/resumableUpload.ts', includes: '/parts/${i}' },
    reason:
      'the resumable upload sends each part through a port whose base (media.ts) is joined to this path in another file',
  },
  {
    route: 'POST /api/media/upload/session/:id/complete',
    category: 'built-indirectly',
    evidence: { file: 'frontend/src/lib/utils/resumableUpload.ts', includes: '/complete`' },
    reason:
      'the resumable upload completes its session through the same port, base and path joined in two files',
  },
  {
    route: 'POST /api/forms/:id/close',
    category: 'built-indirectly',
    evidence: { file: 'frontend/src/lib/forms/api.ts', includes: "closed ? 'close' : 'reopen'" },
    reason: 'one client function picks the last segment with a ternary',
  },
  {
    route: 'POST /api/forms/:id/reopen',
    category: 'built-indirectly',
    evidence: { file: 'frontend/src/lib/forms/api.ts', includes: "closed ? 'close' : 'reopen'" },
    reason: 'one client function picks the last segment with a ternary',
  },
  {
    route: 'GET /api/public/vss/dispositifs',
    category: 'built-indirectly',
    evidence: { file: 'frontend/src/lib/vss/anonymousApi.ts', includes: '/api/public/vss/${path}' },
    reason: 'the depositor client joins the base and the word in one helper (`call(path)`)',
  },
  {
    route: 'DELETE /api/internal/mls/distribution-groups/:scope/:scopeId/members/:userId',
    category: 'internal-service',
    evidence: {
      file: 'apps/social-service/src/channels/distribution-group.client.ts',
      includes: '/members/${encodeURIComponent(userId)}',
    },
    reason:
      'social-service removes a member through callDelivery; the two-part scope is one interpolation (`seg(scope)`)',
  },
  {
    route:
      'POST /api/internal/mls/distribution-groups/:scope/:scopeId/members/:userId/departures/:departure/cancel',
    category: 'internal-service',
    evidence: {
      file: 'apps/social-service/src/channels/distribution-group.client.ts',
      includes: '/departures/${departure}/cancel',
    },
    reason:
      'social-service cancels a departure through callDelivery; the two-part scope is one interpolation (`seg(scope)`)',
  },
  {
    route: 'POST /api/internal/forms/submissions/:submissionId/provider-confirm',
    category: 'internal-service',
    evidence: {
      file: 'apps/core-service/src/payment/social-internal-client.ts',
      includes: "'provider-confirm'",
    },
    reason:
      'core-service confirms a provider payment; the last segment is the `suffix` of internalSubmissionUrl',
  },
  {
    route: 'POST /api/internal/forms/submissions/:submissionId/cancel-pending',
    category: 'internal-service',
    evidence: {
      file: 'apps/core-service/src/payment/social-internal-client.ts',
      includes: "'cancel-pending'",
    },
    reason:
      'core-service cancels a pending payment; the last segment is the `suffix` of internalSubmissionUrl',
  },
  {
    route: 'GET /api/internal/payments/may-edit-a-price',
    category: 'internal-service',
    evidence: {
      file: 'apps/core-service/src/payment/social-internal-client.ts',
      includes: 'internal/payments/may-edit-a-price',
    },
    reason: 'core-service asks it with a query string whose quotes a text scan cannot read past',
  },
];

/** The date the owner asked for the list below to be decided. */
export const ORPHANS_DECIDED_ON = '2026-12-23';

/**
 * Nobody calls these and nobody has said they may stay. REMOVED on 2026-12-23 (owner: "Si certaines
 * choses sont utiles garde, sinon non"), so they are no longer here: `PUT calls/sfu/tracks/close`,
 * `GET associations/me/push-mutes` and the three `associations/:id/push-mute`,
 * `GET posts/me/suggested-posts`, `GET posts/my-reels`, `GET users/canaquiz-characters`,
 * `GET posts/health`, `POST mls/kick-stale-user`, `POST channels/roles`,
 * `POST media/internal/promote-public`, `GET forms/:id/submission` and
 * `GET associations/categories`. `GET posts/space-pins/:spaceId` got its screen (the moderation "Epingles" tab) and left the list on 2026-12-23. Nothing is left to decide.
 */
export const ORPHANS_TO_DECIDE = [];
