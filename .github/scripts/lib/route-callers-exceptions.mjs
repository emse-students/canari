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
 *   and `docs/wiki/backlog.d/route-callers-orphans.md` is the entry that empties it. NEVER add a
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
 */
export const CATEGORIES = {
  'external-callback': [],
  'internal-service': [],
  'operations-tool': [],
  'legacy-shim': ['removal'],
  'public-api': ['callerRepo'],
  'edge-alias': [],
  'built-indirectly': ['evidence'],
};

export const EXCEPTIONS = [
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
    route: 'GET /api/auth/handoff/jwks',
    category: 'public-api',
    callerRepo: 'MiGallery, Sky, Le Cercle, Portail-etu',
    reason:
      'the public keys a sibling site verifies a sign-in handoff with (`createRemoteJWKSet` in libs/handoff), fetched by the site, never by the app',
  },
  {
    route: 'GET /api/public/cotisant-status',
    category: 'public-api',
    callerRepo: 'Le Cercle',
    reason: 'the inbound cotisant-status check, X-Api-Key gated (docs/wiki/cercle-link.md)',
  },
  {
    route: 'GET /api/public/carte',
    category: 'public-api',
    callerRepo: 'Portail-etu',
    reason:
      'the public showcase reads the published map (`?space=`); the no-space branch is a legacy shim with its own removal entry in docs/wiki/legacy-compatibility.md',
  },
  {
    route: 'POST /api/external/gallery/notices',
    category: 'external-callback',
    reason: 'MiGallery announces new photos here, x-api-key gated (docs/wiki/migallery-notices.md)',
  },
  {
    route: 'POST /api/internal/media/classify-unclassified',
    category: 'operations-tool',
    reason:
      'the one-off classification pass an operator runs with the internal secret (docs/wiki/runbooks/media-reclaim-switch-on.md)',
  },
  {
    route: 'GET /ws',
    category: 'edge-alias',
    reason:
      'call-service answers it, the client opens it as `/api/call` and the edge location of that name rewrites it (Dockerfile.frontend `location /api/call`)',
  },
  {
    route: 'POST /api/associations/calendar/feed-signature',
    category: 'legacy-shim',
    removal:
      'fewer than 10 distinct pair links over 7 days AND floor at the token release (docs/wiki/legacy-compatibility.md, "the `sig` agenda link")',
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
];

/** The date the owner asked for the list below to be decided. */
export const ORPHANS_DECIDED_ON = '2026-12-23';

export const ORPHANS_TO_DECIDE = [
  {
    route: 'PUT /api/calls/sfu/tracks/close',
    found:
      'chat-delivery proxies Cloudflare `tracks/close` for the caller own session (cloudflare-sfu.controller.ts); the client proxy `callCloudflareApi.ts` exposes session, tracks and renegotiate only, and has since the leg landed (#4598, 2026-12-08): no screen ever closed a track by hand',
    recommendation:
      'remove, or wire the leg to close a track when a camera or microphone is switched off mid-call; decide with the group-call chantier',
  },
  {
    route: 'GET /api/associations/me/push-mutes',
    found:
      'last client caller removed with the bell control (#3156, 2026-11-08); documented in docs/wiki/legacy-compatibility.md ("an association mute set by a build older than the bell", no date); the floor is 1.12.0, past the first stable that carries the bell',
    recommendation:
      'remove now (legacy condition met), together with `:id/push-mute` GET/PUT/DELETE if they too have no caller, and plan the held drop of `association_push_mutes`',
  },
  {
    route: 'GET /api/posts/me/suggested-posts',
    found:
      'the client-placed suggested posts of Mon espace; last caller removed 2026-11-10 (#3299, Pour toi replaces it); legacy entry "Suivis and the client-placed suggested posts" asks a floor of 1.6.9, the floor is 1.12.0',
    recommendation:
      'remove now (legacy condition met), with `PostsService.listSuggestedPosts` and its spec cases',
  },
];
