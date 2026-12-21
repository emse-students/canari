## The VSS reporting scheme in Canari - end-to-end encrypted dossiers, anonymous chat, signed referent chain (owner, 2026-12-15)

target: 1.12.2

_2026-12-17: retargeted from `1.11.0` (shipped 2026-12-16); the sealing redesigned, [vss-dossiers](../protocols/vss-dossiers.md).
2026-12-19: retargeted from `1.12.1`, which carries the production switch-on; slice 4 is built (draft pull request, deep review owed), what is left is what the first real scheme owes._

Designed with the owner on 2026-12-15 ([design](../vss-reporting.md),
[decisions](../decisions/2026-12-15/the-vss-reporting-scheme-framing.md)). It replaces
a hosted web form with dossiers only the named referents can read: one key per dossier,
anonymous or identified deposit, a chat with the referents, a referent chain signed from the
salaried referent and verified by the app, handover by cooptation, multi-campus dispositifs.

Four slices, each a DRAFT pull request, the crypto ones deep-reviewed: (1, BUILT) the Rust core and the
server - dispositifs, the chain, the unauthenticated channel, proof-of-work; (2, BUILT) the bindings,
the depositor's form, deposit and chat; (3a, BUILT) the referents' space, the team, cooptation face to
face, the handover walk, the signed document; (3b, BUILT) files in a report, the identity checked, the
referents' notes, the neutral push, the referent key's own keystore path
([its reading](../vss-referents-space.md#bench-reading-2026-12-19)); (4, BUILT, 2026-12-19) the states and their
reminder, retention (5 years after closure), deferred erase (14 days), consented export, each number
changeable per scheme ([decision](../decisions/2026-12-19/vss-the-life-cycle-of-a-dossier.md)).

**Switched on in production with `1.12.1`, with no scheme** (owner, 2026-12-19,
[decision](../decisions/2026-12-19/vss-switched-on-in-production-without-a-scheme.md)): nothing shows
until an administrator creates one, and the owner creates the school's scheme himself, with the real
referent. The owner's answers of 2026-12-19 are recorded:
[nothing kept on the phone](../decisions/2026-12-19/vss-the-tracking-code-is-never-kept-on-the-phone.md),
[the creator's name as written](../decisions/2026-12-19/vss-the-creator-name-stays-as-written.md),
[the short signing hint](../decisions/2026-12-19/vss-the-signing-hint-is-the-short-one.md).

**The checks owed before the switch, measured on 2026-12-19** (read-only):

- **The routes answer on one name.** `VssEnabledGuard` answers a 404 on any host but `FRONTEND_URL`'s
  (`canari.emse.fr` in production, the name the store apps are built with). The legacy name already
  sends every page navigation, `/vss` included, to the canonical one.
- **PostgreSQL logs no statement**, on either estate: `log_statement` `none`, no duration or sampled
  statement logging, no per-role or per-database override; no line names a `vss_` table in 30 days of
  either container's log. A statement that FAILS is still logged (`log_min_error_statement` `error`),
  without its parameters.
- **The edge**: the legacy names cross Cloudflare (free plan, no Logpush job on the zone or the
  account), which is why the routes refuse them. The canonical name reaches the host directly.
- **The shared host's reverse proxy, which the school manages, writes an access line (address, time,
  path) for every request on all three names, `/api/public/vss/` and `/vss` included.** Our own nginx
  writes none. So the promise "no address kept for an anonymous deposit" is true of Canari's services
  and not yet of the host.

**After `1.12.1` deploys on production**: one anonymous `GET https://canari.emse.fr/api/public/vss/dispositifs`
answers `200` (an empty list), which proves the host's proxy passes `Host` through as the guard expects
(its virtual hosts set `proxy_set_header Host $host`, read 2026-12-19). It cannot be a `Reading owed`
entry: gate 9 would refuse the very stable that makes it readable. The dev half was read on `1.12.1-alpha.1` (2026-12-19): `200` on dev.canari-emse.fr, `404` on dev's loopback
with `Host: canari-emse.fr` and with `Host: canari.emse.fr`.

**Owed before the first REAL scheme opens** (none blocks the switch-on with no scheme, since nobody can
deposit before a scheme exists):

- **The host's reverse proxy writes no line for `/api/public/vss/` and `/vss`**: an exemption in the
  host's virtual hosts, asked of the school's IT department in writing BEFORE (the host is theirs,
  [durable-rules](../durable-rules.md)). The owner sends the request.
- **Slice 4 is done**: merged (#5063) and read on dev on 2026-12-20, PASS ([the reading](../protocols/vss-life-cycle.md#read-on-dev-2026-12-20-1121-alpha2-pass)).
- **The numbers the referents still owe**: the answer delay in the acknowledgement, the form's
  questions, the emergency resources. (Retention 5 years and erase delay 14 days are decided and
  changeable per scheme; the privacy policy states them.)

### What still blocks the switch-on, read 2026-12-21 (`1.12.2` is the stable that ships it)

The switch is already MERGED: `VSS_ENABLED` is `literal:true` on both estates in
`infrastructure/deploy/env-manifest.tsv` (#5060), so the next stable that production deploys opens the
routes, with no scheme. Nothing below blocks the DEPLOY by a gate; each line is a condition to meet before
the owner's go, or a reason to set that row back to `false` for the cut.

**Code (this pull request removes the first line; the rest is not blocking):**

1. ~~The void reason crossed the boundary as the bare `would-be-void`~~ - carried as `would-be-void:<rule>`
   since this pull request (core, wasm, Tauri, the three worded rules). A referent hitting a void entry was
   told a specific message that was wrong for author, authority and proposal; with no scheme this cannot
   reach a user, but with a real scheme it would.
2. Nothing else in the code is open for the switch-on with no scheme: slices 1 to 4 are merged, read on dev
   (slice 4 PASS 2026-12-20, the menu entry PASS 2026-12-21).

**Readings:** none owed against the version in the plan (gate 9 would refuse the stable). The one
production check cannot be a `Reading owed` entry (see above): after `1.12.2` deploys,
`GET https://canari.emse.fr/api/public/vss/dispositifs` must answer `200` with an empty list.

**Owner-only steps, none blocking the switch-on with no scheme, all blocking the FIRST REAL scheme:**

- The written request to the school's IT department to exempt `/api/public/vss/` and `/vss` from the host
  proxy's access log (the host is theirs).
- Creating the school's scheme with the real salaried referent as root, and shipping its root fingerprint
  in an app release ([why](../protocols/vss-dossiers.md#the-referent-chain)).
- The numbers the referents owe: the answer delay, the form's questions, the emergency resources.
