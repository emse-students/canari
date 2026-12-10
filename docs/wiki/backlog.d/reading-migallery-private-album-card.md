## Reading owed - a PRIVATE MiGallery album link draws its own card (title, date, place, wide cover)

target: 1.10.1

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

Built (2026-11-27): chat-delivery reads MiGallery's read-scoped `GET /api/albums/[id]/preview` instead of
`/info`, which became the staff's in MiGallery v2.23.1 and had turned every album card generic
([chat-delivery](../services/chat-delivery.md#who-carries-the-migallery-key-and-who-does-not)). Unit and
controller specs pin it; nothing has read it against a real MiGallery. **It needs MiGallery's own release
carrying the route** (MiGallery pull request "a read-scoped album preview").

What closes it, on the first pre-release that carries it and with MiGallery's route deployed: a link to a
PRIVATE album posted in a dev conversation shows the album's name, its date and place, and the 1200x630
cover in the banner (not the generic MiGallery card); chat-delivery's log carries no `[LINK_PREVIEW]
MiGallery` WARN or ERROR line for it. A `refused the album preview (403)` line means the dev key lacks
the read scope; `no preview route yet` means MiGallery's release is not deployed.

**2026-12-02: NOT PRODUCIBLE on the web lane.** It needs the id of a PRIVATE MiGallery album and MiGallery's release that carries the read-scoped preview route; chat-delivery's dev log holds no `[LINK_PREVIEW]` line for MiGallery in 72 hours, so nothing says whether the route is deployed. Whoever holds MiGallery's staging album ids takes it: post that link in a dev conversation and read the card and the log.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Confirm MiGallery's release carrying the read-scoped `GET /api/albums/[id]/preview` route is deployed (its repo is `../MiGallery`) and that dev's key holds the read scope.
2. Take the id of a PRIVATE MiGallery staging album and post its link in a dev conversation.
3. PASS: the card shows the album's name, its date and place and the 1200x630 cover in the banner (not the generic MiGallery card), and chat-delivery's dev log carries no `[LINK_PREVIEW] MiGallery` WARN or ERROR line for it.
4. A `refused the album preview (403)` line means the key lacks the read scope; `no preview route yet` means MiGallery's release is not deployed: record which one.
