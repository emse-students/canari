## Chat media retention: keep the 90-day idle rule, re-upload before eviction (owner, 2026-12-06)

The decision record behind [the media cache question](../open-questions.md#should-the-media-caches-sole-copies-count-against-its-cap---decided-owner-2026-12-06). The owner wants retention policies motivated by literature and benchmarks, so every claim below carries its source. Facts about the device cache are in [media-service](../services/media-service.md#the-local-copy-follows-the-cap-owner-2026-12-10).

### The decision

> **SUPERSEDED IN PART (owner, 2026-12-10): points 2 and 3 below no longer hold.** There is no re-upload before eviction and no copy stays outside the cap: [the local copy follows the cap](2026-12-10/media-cache-follows-the-cap.md). Point 1 (the server keeps its 90-day idle rule) and the research below stand.

1. **The server keeps its 90-day idle rule** for chat attachments: a copy nobody has opened for 90 days is purged.
2. **A device evicts a local copy only after confirming that the server still holds it, or after re-uploading it** ("re-upload before eviction"). A copy the server no longer has is re-uploaded from the device first, so the last copy is never the one deleted. No app documents this mechanism: it is Canari's own design.
3. **Until a copy is confirmed or re-uploaded, it stays outside the cap**: the cap bounds only what the device may evict. A copy the server lost without a re-upload is REPORTED with an accusing log.

Charter principle 2 (the essential is never lost) is the reason a sole copy is never evicted blindly; principle 7 (simple, light) is why the server rule does not change.

### What others do

| Service | Server retention of media | Source |
| --- | --- | --- |
| WhatsApp | up to 30 days, to aid delivery and forwarding | [privacy policy (EEA)](https://www.whatsapp.com/legal/privacy-policy-eea) |
| Threema | until delivered, or 14 days | [message storage](https://threema.com/en/faq/message-storage) |
| Session | two weeks | [self-deleting messages](https://getsession.org/self-deleting-messages) (via search summary) |
| Wire | personal-account assets kept one year | [support article](https://support.wire.com/hc/en-us/articles/17980607887133) (via search summary) |
| Matrix/Synapse | `media_retention` lifetimes, default null (keep), purge after a period without access, example 90d | [Synapse configuration](https://element-hq.github.io/synapse/latest/usage/configuration/config_documentation.html) |
| Telegram | cloud chats stored on the servers; the local cache is clearable and re-fetched | [privacy](https://telegram.org/privacy), [FAQ](https://telegram.org/faq) |
| Signal | no server archive of old media; Secure Backups are free for text and the last 45 days of media | [storage management](https://signal.org/blog/storage-management-for-android/), [Secure Backups](https://signal.org/blog/introducing-secure-backups/) |

Messenger made end-to-end encryption the default with secure storage ([announcement](https://about.fb.com/news/2023/12/default-end-to-end-encryption-on-messenger/)); no retention figure is cited from it. The range runs from 14 days to "for ever", and the closest design to Canari's (a server that purges on idle time, with clients that keep what they hold) is Matrix/Synapse at 90 days.

### The law

GDPR Article 5(1)(e), storage limitation: personal data is kept in identifiable form no longer than necessary for the purpose ([text](https://gdpr-info.eu/art-5-gdpr/)). The CNIL asks for a retention duration justified per purpose ([durees de conservation](https://www.cnil.fr/fr/les-durees-de-conservation-des-donnees)). 90 days idle is the shortest window that still lets a member reopen a conversation after a term break; a longer one would need a purpose written down.

### What production measures (aggregates, 2026-12-06)

3.14 GB in 1,952 objects: ephemeral chat 1.27 GB, reels 1.13 GB, archive 0.68 GB. Per uploader: median 9 MB, p90 50 MB, max 320 MB. About 1 GB a month of chat intake (November to December). Nothing has aged out at 90 days yet: the first wave is expected around February 2027. Garage keeps three replicas of each object ([Garage](https://garagehq.deuxfleurs.fr/documentation/cookbook/real-world/)), so the raw disk is three times these figures. Object-store list prices for comparison: [Backblaze B2](https://www.backblaze.com/cloud-storage/pricing), [Hetzner](https://www.hetzner.com/storage/object-storage/).

Unbounded app caches are a documented problem on Android ([Illinois measurement study](https://experts.illinois.edu/en/publications/where-did-my-256-gb-go-a-measurement-analysis-of-storage-consumpt/)), which is why the device cap stays and only its treatment of sole copies changes.

### Options rejected

- **Twelve months (Wire's window).** Four times the storage and a longer exposure for the same files; no member need was measured that 90 days does not cover once a lost copy is re-uploaded.
- **A short window plus member backups (Signal).** It moves the preservation work onto the member and needs a backup product Canari does not have; it would also make "the essential is never lost" depend on a gesture.
- **Store for ever (Telegram).** It contradicts Article 5(1)(e) without a stated purpose and its cost grows with every send.
- **Counting sole copies against the cap (the status quo).** A device over its cap by its sole copies caches nothing new.
- **Evicting a sole copy on the cap alone.** It deletes the last copy; refused by principle 2.

### Not verified

Signal's server attachment retention (only an anecdotal 45 days); the WhatsApp cache and backup help pages; iMessage and iCloud retention; Messenger media retention; Instagram, Slack and Olvid; any study of per-user messaging media volume or of eviction effectiveness. The owner also asked how the cache stays bounded once server copies expire: the first expiries are due around February 2027 and the measurement continues until then.
