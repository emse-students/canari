## The VSS reporting scheme in Canari - end-to-end encrypted dossiers, anonymous chat, signed referent chain (owner, 2026-12-15)

target: 1.12.5

_2026-12-17: retargeted from `1.11.0` (shipped 2026-12-16); the sealing redesigned, [vss-dossiers](../protocols/vss-dossiers.md).
2026-12-19: retargeted from `1.12.1`, which carries the production switch-on; slices 1 to 4 are merged, what is left is what the first real scheme owes._

Designed with the owner on 2026-12-15 ([design](../vss-reporting.md),
[decisions](../decisions/2026-12-15/the-vss-reporting-scheme-framing.md)). It replaces
a hosted web form with dossiers only the named referents can read: one key per dossier,
anonymous or identified deposit, a chat with the referents, a referent chain signed from the
salaried referent and verified by the app, handover by cooptation, multi-campus dispositifs.

Slices 1 to 4 are built and merged (core and server, bindings and deposit, the referents' space #5033, files and notes #5043, the referent key #5048, the life cycle #5063; [referents' space reading](../vss-referents-space.md#bench-reading-2026-12-19), [slice 4 reading](../protocols/vss-life-cycle.md#read-on-dev-2026-12-20-1121-alpha2-pass), [decision](../decisions/2026-12-19/vss-the-life-cycle-of-a-dossier.md)).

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

The dev half was read on `1.12.1-alpha.1` (2026-12-19): `200` on dev.canari-emse.fr, `404` on dev's loopback
with `Host: canari-emse.fr` and with `Host: canari.emse.fr`. The production half passed 2026-12-28 (`200`, an empty list).

**Owed before the first REAL scheme opens** (none blocks the switch-on with no scheme, since nobody can
deposit before a scheme exists):

- **The host's reverse proxy writes no line for `/api/public/vss/` and `/vss`**: an exemption in the
  host's virtual hosts, asked of the school's IT department in writing BEFORE (the host is theirs,
  [durable-rules](../durable-rules.md)). The owner sends the request.
- **The numbers the referents still owe**: the answer delay in the acknowledgement, the form's
  questions, the emergency resources. (Retention 5 years and erase delay 14 days are decided and
  changeable per scheme; the privacy policy states them.)

### What still blocked the switch-on, read 2026-12-21 (corrected 2026-12-23: `1.12.1` shipped it, the tag carries `VSS_ENABLED` `literal:true`)

The switch is already MERGED: `VSS_ENABLED` is `literal:true` on both estates in
`infrastructure/deploy/env-manifest.tsv` (#5060), so the stable that followed, `1.12.1`, opened the
routes, with no scheme. Nothing below blocks the DEPLOY by a gate; each line is a condition to meet before
the owner's go, or a reason to set that row back to `false` for the cut.

**Readings:** none owed (the production check passed 2026-12-28).

**The first real scheme (owner, 2026-12-23): the ordered runbook, the fingerprint screen on the root's Team page and `tools/vss-pin` are built ([vss-first-scheme](../vss-first-scheme.md), [decision](../decisions/2026-12-23/vss-the-first-real-scheme.md)); what stays is the hands below.**

**Owner-only steps, none blocking the switch-on with no scheme, all blocking the FIRST REAL scheme:**

- The written request to the school's IT department to exempt `/api/public/vss/` and `/vss` from the host
  proxy's access log (the host is theirs).
- Creating the school's scheme with the real salaried referent as root, and shipping its root fingerprint
  in an app release ([why](../protocols/vss-dossiers.md#the-referent-chain)).
- The numbers the referents owe: the answer delay, the form's questions, the emergency resources.

**Built 2026-12-29: the depositor's page notices a log served shorter or forked than it saw**
([decision](../decisions/2026-12-29/vss-the-depositor-page-notices-a-cut-off-log.md),
[how](../protocols/vss-dossiers-anonymous-path.md#the-depositors-page-notices-a-cut-off-log)), within a visit.
**Blocked on an owner question: the memory ACROSS visits.** It is a record on the device, which the decision of
2026-12-19 refused. Recommended: one opaque record per dossier (hash of the dossier id, count, hash of the last
entry, never the code) and a "forget on this device" action, with that decision amended; the alternative is to
keep nothing and detect within a visit only. The wiring is small: `OwnDossier` seeds its `#entries` count and head
from the store before the first read.
