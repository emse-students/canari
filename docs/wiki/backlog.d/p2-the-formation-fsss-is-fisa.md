## P2 - the formation FSSS is FISA: the production steps around the 1.8.3 deploy

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped. 2026-11-29: only the Le Cercle half remains._

The owner settled on 2026-11-26 that FSSS and FISA are the same population (the apprentices,
"Formation d'Ingenieur Sous statut d'Apprenti"), that its name is FISA, and that ISTP is mentioned
nowhere ([profiles-and-access, D4](../profiles-and-access.md)). Canari's code, its three lists, the
MiConnect enrolment prompt and every stored value moved in one release: migration 187
(`apps/social-service/src/migrations/187_formation_fsss_is_fisa.sql`), shipped in `1.8.3`.

**Done.** Steps 1-4 of the order (pre-release on dev, then the identity provider's rewrite BEFORE the
stable, then the stable, then the read-only counts): the identity provider's FSSS values were rewritten
on 2026-11-28 at 16:04Z, and a re-count on 2026-11-29 read zero FSSS there and in Canari's 187 counts,
with no `[UNKNOWN_FORMATION]` line in core-service. The MiGallery half of step 5 is done (41 grants
and 8 users, 2026-11-28). Step 6, the store floor, is done: `minClientVersion` reads `1.8.3` on both
estates since 2026-11-29, once both stores served it.

**What is left: Le Cercle only** - 3503 legacy ISTP rows and 3 FSSS rows (its merge request !43), each
repository's own formation list changing with them. The entry is deleted once that is measured at zero.

**Links that stop working, and why that is accepted.** `?space=FSSS:<campus>` on
`/api/public/associations` and `/api/public/carte` answers the typed 400 `PUBLIC_SPACE_INVALID`: the
one consumer, the portail-etu showcase, names `ICM:saint-etienne`. A legacy `sig` agenda link of an
FSSS pair ([legacy-compatibility](../legacy-compatibility.md)) answers a 400 (`Unknown formation`,
`parseSpaceSelection`); its holder subscribes again and gets a token link. No shim either way: a
second spelling accepted for ever is the fallback the rules refuse, for a population of a few links. A token link is rewritten by 187 and keeps serving.
