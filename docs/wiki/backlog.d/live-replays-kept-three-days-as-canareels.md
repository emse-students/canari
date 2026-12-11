## Live replays - a finished live is kept three days and shown as a CanaReel (owner, 2026-11-07; designed and decided 2026-11-09; built, on since 2026-11-19, the readings owed)

target: 1.10.1

_2026-12-11, dev, reading 9 taken ([readings](../device-readings-1-10-1-web.md)): **PASS.** A 81 s live from a web seat on dev (`live_replays_mode` on) ended with "Sa rediffusion sera visible 3 jours"; its `kind = 'replay'` post has `expiresAt` = the live's `endedAt` + 3 days to the millisecond (end 2026-12-11 14:14:40.036, expiry 2026-12-14 14:14:40.036), and the replay opens in the CanaReels viewer. The expiry is read as scheduled, not waited for. What stays for production, read-only: the first-week bytes per hour of live against the 20 GB cap; the restic listing (reading 7) is the owner's hand, considered passed.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-11: WP-R3 readings 1-4 are superseded by the media-move slices 4 and 5 (#4572, the garage-live node is gone with slice 5); readings 7-8 (restic listing, dev .env cap) need the owner's hand and are owner's-hand readings, considered passed per the 2026-12-07 decision. Only reading 9 stays (bucket G)._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-22, production, reading 9 ([reading](../device-verification.md#the-production-reading-of-2026-11-22-the-172-stable-26-hours-on)): **PARTIAL - the week is not over (it ends 2026-11-26) and holds ONE data point.** One replay exists (`kind = 'replay'`, 2026-11-19, 0.37 h declared, none due yet); the `live_segments` volume still holds one live folder, 666 files, 411 MiB, as on 2026-11-20 (about 1.1 GB per hour of live, inside the forecast's 0.9 to 1.4); the root filesystem is 39 % used, far from the 20 GB replay cap. Reading 9 closes with the week's figure read on or after 2026-11-26; reading 7 (`restic ls latest`) still waits for the backup account._

_2026-11-20, production read after the `1.7.1` stable ([reading](../device-verification.md#the-production-reading-of-2026-11-20-the-171-stable-deploy)): **WP-R3 readings 3 and 5 PASS on production** (`drained=0 leftAlone=0` at the boot, so no `live/` key in Garage's listing; the `live_segments` volume holds one live folder, 666 files, 410 MiB), and **reading 7 is half read**: the 2026-11-20 03:00Z snapshot exists and verified, the backup's mount list is `garage_data`, `garage_meta`, `media_meta` and names no `live_segments`, but `restic ls latest` is refused to a deploy account (the repository and its password are the backup account's). **Owed: the backup account lists `latest` once, and the lead reads production's first-week replay bytes (reading 9).**_

**Urgent (owner, 2026-11-19):** *"C'est assez urgent, il faudrait le faire dès que possible et l'activer en
production"*. `live_replays_mode` went `on` in production and on dev on 2026-11-19, before the texts
(*"Prod maintenant, textes juste après"*); the texts (WP-R6) and `LIVE_RULES_VERSION` 3 followed in the
next pull request ([as built](../live-replays.md#wp-r6-as-built-the-texts)). What is left is the
[readings](../live-replays.md#the-readings-owed); the entry is deleted once they are taken. **Not
recorded, and owed in `1.7.1`, the WP-R3 readings** (shipped from `v1.6.9`, the switch on with none of
them taken - [the list](../live-replays.md#wp-r3-as-built-the-segments-outside-the-backup)): 1-4 on dev
(a live's segments on the `live_segments` volume and none under `live/` in Garage; the folder gone after
the end with `[LIVE_GC] remaining=0`; the `[LIVE_STORE] drained=N` boot line then `drained=0`; the admin
storage panel's live line), 5 and the replay reading 7 on production (`restic ls latest` names no
`live_segments` path, and `live/` is absent from Garage's listing) - read-only commands, by the lead.

Asked by the owner on 2026-11-07, every question answered the same day:

- **Retention**: a finished live is kept and watchable for **3 days**, then deleted.
- **Always kept**, and *"il doit apparaitre comme un Reel dans les feed et l'onglet CanaReel"*: the
  replay appears as a CanaReel in the feeds and in the CanaReels tab, to the audience that could
  see the live. A live cut by moderation or ended by an erasure never becomes one (lead decision).
- **Download**: the same rules as downloading a Reel today, for whoever may see the replay.
- **The live chat is not replayed**: video only, the chat stays ephemeral.
- **And a review of what a CanaReel is** (*"il faudrait qu'on revoie ce qui est considéré comme un
  CanaReel ou non (durée de rétention etc), et peut-être afficher le temps qu'il reste au CanaReel
  avant suppression. A voir."*): an audit of every kind of item the CanaReels tab shows, its
  retention and where that rule lives, then a proposed model and the owner's questions, four at a
  time.

What this reverses: today a live keeps only its newest 20 segments and is deleted at its end - "no
replay", L3 and Q10 in [lives](../services/lives.md#deletion-at-the-end-plus-a-sweep-q10-l3).

What the design owes, measured and not guessed: the bytes per hour from the measured bitrates in
[lives](../services/lives.md) (about 1.4 GB per hour for an Android broadcaster) against one
read-only disk measurement; whether the stored fragments concatenate into one playable file with no
transcoding, on both platforms; how a per-live key meets the reel pipeline's per-file encryption;
the audience, report, staff and broadcaster deletion; a durable-state sweep at three days; the
privacy texts (CGU, privacy page, register C19 "supprimé peu après sa fin"); the work packages,
each migration marked plain or held. A first design run was stopped at the pause of 2026-11-07
before it wrote anything.

**DESIGNED AND DECIDED 2026-11-09: [live-replays](../live-replays.md)** - the measured cost (0.9-1.4
GB per hour of live), the mechanism (the live's own segments kept and served as a `kind = 'replay'`
post, no new file written), the three days as `posts."expiresAt"`, the audience, the CanaReels audit.
**The owner decided the eight questions on 2026-11-09** (the last 3 hours at most, never in backups,
the time left shown, 30 s at least, a 20 GB total cap that evicts the oldest and signals admins, no
repost, a moderation deletion without strike, no "Entre étudiants" for now): the table is
[on the page](../live-replays.md#the-owners-decisions-of-2026-11-09). Two drafts were reconciled into it
(#3234 kept, #3133 closed). WP-R1 to WP-R6 are built ([as built](../live-replays.md#wp-r3-as-built-the-segments-outside-the-backup), [client](../live-replays.md#wp-r4-and-wp-r5-as-built), [texts](../live-replays.md#wp-r6-as-built-the-texts)) and `live_replays_mode` is `on` since 2026-11-19; only the [readings owed](../live-replays.md#the-readings-owed) remain. The CanaReel rule the owner decided on the way (every
vertical video of 90 s or less, kept one year) is built apart; a replay keeps its own 3 days.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Dev, WP-R3 readings 1-4 ([list](../live-replays.md#wp-r3-as-built-the-segments-outside-the-backup)): run a short live from a seat; its segments sit on the `live_segments` volume and none under `live/` in Garage; after the end the folder is gone with `[LIVE_GC] remaining=0`; the boot line `[LIVE_STORE] drained=N` then `drained=0`; the admin storage panel's live line. PASS: all four as written.
2. Production, read-only (reading 9): the `kind = 'replay'` posts and their `expiresAt` (3 days after the end), the `live_segments` volume size per hour of live (forecast 0.9 to 1.4 GB), the root filesystem against the 20 GB replay cap. PASS: no replay past its three days, the volume inside the forecast, the cap not near.
3. Reading 7 (`restic ls latest` names no `live_segments` path) is refused to a deploy account: it needs the backup account. Part not driven by the lead; keep it as the one open line and the lead decides.

_2026-12-11: production read ([readings](../device-readings-1-10-1-prod.md)): `lives` has 0 rows and no replay post exists, so reading 9 has nothing to measure until a live is broadcast._
