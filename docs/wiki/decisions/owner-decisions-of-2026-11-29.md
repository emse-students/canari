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

Items 3 to 5 and 7 close a question, so no backlog entry follows. The parked media-cache question of #4223 is not on this branch's
`open-questions.md`; whoever merges it second closes that entry and points it here.
