# The Alumni link: the colle, the free window and the cotisant gate (D28, D42-D51)

**Purpose.** What the Alumni SSO is for: a student keeps their MiConnect account after the School CAS
ends by linking the Alumni identity to it. Not covered: the duplicate merge ([alumni-merge](alumni-merge.md))
and the MiConnect-side stages ([authentik](infrastructure/authentik-alumni-and-gates.md#the-alumni-sso-as-built),
[sign-in paths](infrastructure/miconnect-sign-in-paths.md)).

## Rules in force

- **D42 The free window.** A person whose cursus has entry year P signs in with no alumni condition
  until 31 August of P+5 (promo 2024: until 2029-08-31), because the promo is trustworthy enough: only an
  admin edits it after enrolment (D10).
- **D43 The cotisant gate.** After the window some applications are reserved to Alumni cotisants.
  MiConnect alone decides, application by application. `cotisant` is read from Alumnforce at EVERY Alumni
  sign-in, stored with its read date, counts only within the calendar year of that read and is never
  handed to an application. MinoWiki has the same policy (group `acces-mino-wiki`, engine mode `any`,
  plus a binding that admits the wiki's own `mino-*` roles,
  [mino-access](infrastructure/mino-access.md#who-may-enter-the-same-cotisant-gate-as-migallery-and-le-cercle)).
- **D44 The link is due mid second year.** For promo P with no Alumni link: a skippable reminder from
  1 September P+1, shown ONCE PER MiConnect SESSION (a marker in the session, never a clock or an account
  attribute), and a blocking step from 1 February P+2 at every authorization. Promos already past that
  date at launch are reminded only until 2027-02-01. Every student has an Alumnforce account from entry,
  so the blocking step has no "not yet" exit. The blocking stage is MiConnect's configuration, not this
  repository's.
- **D45** Both ways in are on the login page (the Alumni source is promoted beside the CAS).
- **D46** An account created through Alumni gets the username `alumni-<af_id>` and keeps the Alumni
  e-mail in MiConnect, never sent to applications (they keep the synthetic address).
- **D47 No duplicate by construction, a merge for the misses.** An Alumni identity with no link meets a
  routing page ("I have a working School account -> sign in with the CAS first, to link" or "I have none
  any more -> create"). "I have a School account" links the identity Alumnforce just asserted after the
  CAS sign-in with no second Alumnforce sign-in: at once when the names agree, after a page naming both
  otherwise. A created account whose name and promo match a CAS account is flagged to the admins in
  Canari ([alumni-merge](alumni-merge.md)).
- **D49 A link MiConnect did not propose names the account first**: every link outside the D44 step asks
  "Relier ton compte Alumni a ce compte MiConnect ?" (the settings "Connect" button included). The D44
  step writes a server-side offer whose nonce its link carries, which the link flow turns into a
  single-use proposal. It runs because the source's binding is `POST_AUTO`, which Alumnforce accepts.
- **D50 The gate stays declarative**: the window and the link step read the promo of
  `attributes.profile.cursus`, declared at enrolment and edited by an admin only; D43's cotisant is the
  one fact read from Alumnforce. A person lying about their promo to stay in the free window sees albums
  of a promo that is not theirs, which is no gain (owner). A malformed promo (a boolean, a string, an
  entry that is not an object) is ignored by both implementations, one case of
  `libs/contracts/alumni-access.json` each.
- The sign-in handoff answers the gate and the step itself from ONE case table,
  `libs/contracts/alumni-access.json`. The link cannot resume the authorization without authentik
  Enterprise's Source stage (a reversible decision).

## How it works in Canari

- **The claim** `alumni_linked` is a boolean read by `parseProfileClaims`; absent or malformed is `null`,
  UNKNOWN (logged when malformed). Stored at every sign-in (`users."alumniLinked"`, migration 028), served
  on the reader's OWN profile (`GET /users/me`) only. While `null`, nothing shows.
- **The reminder card** `components/posts/AlumniLinkCard.svelte` (the quiet line at the top of the feed,
  `FeedPromptCard`, shared with `BirthdayFeedCard`) is decided by `alumniLinkReminderDue`
  (`lib/profile/alumniLink.ts`, unit-tested on injected dates): an explicit `alumniLinked === false` and
  today on or after 1 September P+1, P being the EARLIEST promo of the cursus (no cursus: never). **The
  prompt is offered ONLY to members with an ICM or ISMIN cursus** (any one among several makes them
  eligible; FISA, PDIS, Autre, a post only and staff are never prompted); the rule is client-side in one
  place (read by the card, the settings row and the banner), no endpoint decides it, and it gates the
  PROMPT only: linking stays open to anyone. The button opens
  `<VITE_AUTHENTIK_URL>/if/user/#/settings;page-sources` and records nothing; the cross records the help
  `prompt-alumni-link` in `help_seen`, per account on the server (so a bench account dismisses it once and
  no "test" category is needed). The permanent way back is the settings row `SettingsAlumniLinkRow`
  (security section, same rule, never dismissed).
- **Not the link's job**: promoting or blocking. Linking works because authentik links a source to the
  account that is ALREADY signed in, which is exactly the colle.

## How to verify

`libs/contracts/alumni-access.json` run on both sides; `lib/profile/alumniLink.test.ts`; the MiConnect
half is driven in CI by `test-enrollment-flow.py`.

## See also

[alumni-merge](alumni-merge.md), [model](profiles-and-access-model.md),
[authentik-alumni-and-gates](infrastructure/authentik-alumni-and-gates.md),
[legacy-compatibility](legacy-compatibility.md) (WP9: the shims go).
