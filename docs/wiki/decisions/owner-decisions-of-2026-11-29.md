## The owner's decisions of 2026-11-29

Recorded so no question answered here is asked again.

1. **Chat photos are sent at about 1600 px by default, with an HD switch** (owner, 2026-11-29): like WhatsApp and Signal. The
   preset is 1600 px / 0.85, the switch keeps 2560 px / 0.92, off by default and applying to the photos of that send. Charter
   principle 7 (simple, light) and the cost on a slow link; principle 2 is kept by the switch: the large format stays one tap away,
   and a photo under 2 MB that needs no resize is still sent as it is.
   [chat](../frontend/modules/chat.md#chat-photos-are-sent-at-1600-px-with-an-hd-switch-2026-11-29).

2. **Videos are compressed on the device to 720p by default** (owner, 2026-11-29): they are sent uncompressed today. Native work
   (Android `MediaCodec`, iOS `AVAssetExportSession`, through Tauri) is planned in
   [the backlog entry](../backlog.d/on-device-video-compression-to-720p.md).

3. **The media cache has no age-based retention** (owner, 2026-11-29): the size cap with least-recently-used eviction is enough. An
   age rule could not evict a copy that may be the only one (principle 2), so it would free nothing more than the cap.

4. **Received media is never saved to the phone gallery automatically** (owner, 2026-11-29): only the manual "Enregistrer" button.
   Principle 1: plaintext in shared storage can be read by other apps and goes into OS cloud backups.

5. **The media cache cap stays at 500 MB by default** (owner, 2026-11-29).

6. **A picture is always re-encoded; one that cannot be is refused** (lead, 2026-11-29, reversible; charter principles 1 and 7): no
   original bytes leave with their EXIF or GPS, GIF and SVG excepted, and the byte parser written first is deleted
   ([chat](../frontend/modules/chat.md#a-picture-is-always-re-encoded-and-one-that-cannot-be-is-refused-2026-11-29)).

   **Known, accepted residual (lead, 2026-11-29, reversible):** an ANIMATED WebP or an APNG is kept as it is, because a
   canvas would keep one frame, so its metadata is not stripped. Low frequency (a camera never makes one), no position field in
   practice (the formats carry EXIF/XMP, a phone animation tool rarely writes a GPS), and every such pass-through is logged at
   warn level so its rate is measurable. The allowlist rewriter that closes it is
   [planned for 1.8.5](../backlog.d/allowlist-rewriter-for-animated-webp-and-apng.md).

7. **Canari never writes a setting, rule, filter or preference to the member's Partage mailbox; no third party in the mail
   path** (owner, 2026-11-29: *"On ne modifie pas Partage, jamais."*). Lot 5 (Cloudflare Email Routing via a `canari-alerte`
   filter rule) is REFUSED, and its pull request (#4219) closed unmerged. Charter principle 1 (your messages are yours: the
   mailbox is the member's, and Canari only reads it with the member's own sign-in) and principle 4 (independence: no
   provider added between the school's mail server and the member's device). D11's device-only path - lots 4 and 4b, the
   phone's own connection to Partage - stays the only one ([mail-client](../mail-client.md), D11).
   What lot 5 set up outside the repository (the edge, the GitHub secrets) is inventoried by the lead and removed on the
   owner's yes; decision 4 of 2026-11-28 (rotate the mail-alert token) becomes that token's deletion. **Done 2026-11-29**
   (owner's yes): the Email Routing rules, the two alert subdomains and their records, subaddressing, the two Workers, the
   two GitHub secrets and the token are deleted, each re-read afterwards.

8. **Android keeps lot 4b's persistent watch, which is instant; the iPhone gets two paths** (owner,
   2026-11-29):

   - **(A), built now**: every ten minutes the server sends each iPhone whose member turned "Notifications
     de nouveaux mails" on a SILENT push (`content-available: 1`, `apns-push-type: background`, priority 5,
     a collapse id, nothing but `type: mail_check`), and the woken app runs ONE mail check - the path the
     background refresh already takes. The server stores one boolean per device registration
     (`push_token."mailCheck"`, migration 061), removed with the registration at every session end,
     revocation, erasure and `Unregistered` answer. No admin switch: the existing `mail_mode` gates it.
     Charter principle 1 (the push carries nothing, the check runs on the device, the password stays
     sealed there) and principle 8 (it works without a third party, on mechanisms Apple documents)
     ([lot 4c](../mail-client-transport.md#as-built---lot-4c-the-iphones-periodic-mail-check-ios-path-a)).
   - **(B), later**: once Apple grants the notification-filtering entitlement the owner is requesting, an
     alert push with `mutable-content` that the notification service extension checks the mailbox for and
     drops when nothing is new - instant, and unaffected by a force-quit. Designed, not built
     ([backlog entry](../backlog.d/ios-new-mail-notifications-through-the-notification-filter.md)).

9. **The ten-minute cadence of (A) is the product, not a heal** (lead, 2026-11-29, reversible): the rule
   "idempotence from durable state, never from a clock" governs a clock standing in for a fact; this one
   decides how often an iPhone may look, and decides nothing about mail - what is new stays the device's
   durable cursor. What IS state is durable: the slot a replica claimed (`mail_check_round`, a
   compare-and-set on the database clock, so a deploy's overlapping replicas never send one slot twice)
   and the subscription. A round is cut into sixty ten-second slots, each waking the iPhones whose device
   id hashes to it, so the school's mail server never takes every subscriber's sign-in from one address at once (review of #4265, 2026-12-05).
   "Every ten minutes" is what is SENT; what wakes is iOS's to decide.

Items 3 to 5 and 7 close a question, so no backlog entry follows. They do not settle the media cache's other parked question,
whether the sole copies count against the cap ([open questions](../open-questions.md#should-the-media-caches-sole-copies-count-against-its-cap---decided-owner-2026-12-06)):
it stays parked there for the owner.
