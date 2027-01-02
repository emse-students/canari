# The server must see as little as possible, without overkill (seven decisions)

Owner, 2026-12-30, reading [what the server sees](../../../user-guide/ce-que-voit-le-serveur.md): the server
should see the least it can, now that MLS works well; *"si ca ne vaut pas le coup, pas faire trop
complique, pas d'overkill"*. The lead put seven questions to him, each answered with the recommended option.
Charter principle 1 (your messages are yours) first, then 7 (simplicity: nothing here hides what moderation,
payments or recovery need).

1. **A reaction's emoji travels inside the encrypted frame.** The author's device composes the
   notification ("X a reagi <emoji>") from the frame it decrypts. The server learns only a clear
   `notifyUserId` hint on the frame (who is to be woken visibly), never the emoji. Built in this
   change ([reaction notification](../../protocols/content-free-push-2026-12.md#the-server-no-longer-reads-a-reactions-emoji-2026-12-30)).
2. **Link safety by partial hash prefixes.** An opened link is checked against Safe Browsing by sending
   only short hash prefixes of its canonical forms (the Update API's model), so neither this server nor
   Google receives the address. Built 2026-12-30 ([privacy](../../services/chat-delivery-link-privacy.md)); its live check passed on 2027-01-02 ([reading](../../services/chat-delivery-link-privacy.md#the-live-check-on-dev-2027-01-02)).
3. **Link previews are fetched once, by the sender,** through the server relay, and travel inside the
   encrypted message (Signal's model). A reader fetches nothing, so the server no longer learns who saw
   which link. Built 2026-12-30 ([privacy](../../services/chat-delivery-link-privacy.md)); checked by [the same reading](../../services/chat-delivery-link-privacy.md#the-live-check-on-dev-2027-01-02).
4. **Group pictures are encrypted like attachments, then community photos** once the sealed names E3 and
   E4 have shipped. **Community photos (owner, 2026-12-30: "Chiffree, plus une miniature si listee"):**
   the photo is always sealed for members; a small thumbnail readable by the server exists only for a
   community that opts into being listed in search. Backlog: [group-pictures-encrypted](../../backlog.d/group-pictures-encrypted.md),
   [community-photos-encrypted](../../backlog.d/community-photos-encrypted.md).
5. **Salon mentions are decided on the device, like groups,** after the sealed names and nicknames. The
   server then no longer tells who is mentioned; the "Mentions" counter is computed on the phone.
   Backlog: [salon-mentions-on-the-device](../../backlog.d/salon-mentions-on-the-device.md).
6. **Sizes are rounded.** MLS frames carry openmls padding (256-byte buckets) and a Graine plaintext is
   padded to the same buckets, so the server's size column no longer tells a reaction or a receipt from
   a long text. Receivers ignore the padding. A held group is padded when its device loads it, so the
   page's claim is exact: "messages sent by an up-to-date app (1.12.6 and after) have a rounded size".
   Built in this change
   ([padding](../../protocols/message-size-padding.md)).
7. **Everything else stays visible, and the page says so plainly:** the directory, who is in which
   group, schedules, posts, forms, lives and the associations' documents. Hiding them would break
   moderation, payments or recovery. The page also loses two stale lines (group names, reaction
   notifications). Built in this change; the Art. 30 register row C3 changes with it.
