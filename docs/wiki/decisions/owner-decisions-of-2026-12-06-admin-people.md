## The owner's decisions of 2026-12-06: the admin "Personnes" rework

Recorded so no question answered here is asked again. Charter principle 1, *your messages are yours*,
and principle 3, *your attention is not for sale* ([principes](../../principes.md)), bound what the
person page may show: no message content, no blocks, no follows, no per-person activity, presence or
time ([register C31](../compliance/register-of-processing.md)), and no session, IP or user agent
([register C2](../compliance/register-of-processing.md)). Visibility rather than walls
([moderation-authority](../moderation-authority.md)) is what orders the journal of decision 3.

1. **ONE hub, "Personnes"**, at `/admin/people`, with a person page `/admin/people/[id]` (tabs Profil,
   Roles et acces, Corrections, Identite Alumni, Moderation). `/admin/users` redirects there.
2. **The two queues become filtered views**: `?view=corrections` (the request beside the current
   profile, a link to the person) and `?view=duplicates` (the Alumni duplicates panel, merges showing
   NAMES, not uuids). `/admin/profile-corrections` and `/admin/alumni-duplicates` redirect (client
   `goto` with replace in `onMount`, logged, query kept): the push notice `admin_profile_correction`
   and the `admin-alumni-duplicates` native deep link must keep working. Server queue keys unchanged.
3. **Granting or removing platform admin** takes a CONFIRMATION that names the consequence (sessions
   are closed on removal; buttons labelled by outcome) AND a DURABLE JOURNAL row: who granted or
   removed what to whom, and when (a server table).
4. **Profile edit history** (`ProfileChange`, `profile-edit.service.ts`) is shown to global admins in
   the Profil tab; a line is added to register of processing row C1.
5. **No sessions or devices tab**; only an "end sessions" action when suspension arrives.
6. **"Ouvrir dans l'admin"** on `/profile/[id]` for global admins only; the member endpoint gains no
   admin field.
7. **Directory**: formation is a closed picker over `FORMATIONS`; campus an inline two-value control;
   filters inline on wide screens and a tray on phones; the association list is scoped to the
   reader's directory (not `all`); compact rows and search-on-submit (no timer) stay, and "Ta promo"
   stays before a search.
8. **BDE moderators do NOT get Personnes**; they keep `/admin/moderation`.
9. **The hub rows are homogeneous** (owner, same day): every row has a subtitle, one short sentence in
   the infinitive saying what the admin can DO there, no final period, plain words (no WebSocket,
   Redis, Adminer, "legacy"), titles in French. A subtitle is a REQUIRED field of the section type,
   and a test asserts every title and subtitle exists in both locales.

## Slices

| Slice | What | Target |
| --- | --- | --- |
| S1 | Hub regrouped: A traiter, Personnes, Communaute, Observatoire, Configuration, Raccourcis; homogeneous rows | 1.9.1 |
| S2 | `/admin/users` safe: confirmation, durable journal, toast, Toggle and Button, profile link, admins-only filter | 1.9.1 |
| S3 | Directory condensed (decision 7) | shipped in PR #4516 |
| S4 | Person page v1 on existing endpoints, the redirect, the link from the profile | shipped (draft PR of `feat/admin-person-page`) |
| S5 | Server paged admin search, summary, profile changes (register C1 line) | 1.9.2 |
| S6 | Queues folded in as views, redirects | 1.9.2 |
| S7 | Tabs filled | 1.9.2 |
| S8 | Suspension controls and "Voir en tant que" | 1.10.0 |

Each slice but S3 has an entry in `backlog.d/` until it is built (S3 lives in its own pull request).

## Facts the study found

- Fifteen admin routes, registry `frontend/src/lib/admin/adminSections.ts`.
- `/admin/users` listed everyone unpaginated, flipped the admin flag with no confirmation (the server
  ends the sessions on removal and wrote only a log line) and cleared its success text with a 2 s
  `setTimeout`, against the no-clock rule.
- `/admin/spaces`, with its server search and keyset paging, is the model for the People list.
- Profile edits and Alumni merges answer 403 on dev (`PROFILE_EDIT_DEV_ESTATE`): proved by component
  tests with a mocked fetch, plus a production reading by a global admin.
- D51 keeps e-mail and last sign-in disclosure on the Alumni duplicates page only (register C1): it
  stays ONLY in the Identite Alumni tab.
- The observatory row (`/admin/status`, `/admin/usage`, `/admin/storage` as one) is built on branch
  PR #4513; until it merges the hub carries a placeholder `observatory` row pointing at
  `/admin/status`.

## Sources

- NN/g, confirmation dialogs: https://www.nngroup.com/articles/confirmation-dialog/
- NN/g, mobile faceted search: https://www.nngroup.com/articles/mobile-faceted-search/
- NN/g, filter categories and values: https://www.nngroup.com/articles/filter-categories-values/
- MoJ, filter a list: https://design-patterns.service.justice.gov.uk/patterns/filter-a-list
- Discourse moderation guide, parts 2-3: https://meta.discourse.org/t/discourse-moderation-guide-part-2-managing-users/406265
- Mastodon moderation: https://docs.joinmastodon.org/admin/moderation/
- Unsourced: rows over cards.
