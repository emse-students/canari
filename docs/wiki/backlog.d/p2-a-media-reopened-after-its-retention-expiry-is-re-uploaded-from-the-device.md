## P2 - a media reopened after its retention expiry is re-uploaded from the device

target: 1.10.2

**Decided by the owner, 2026-12-10** ([decision](../decisions/2026-12-10/media-cache-follows-the-cap.md#the-second-half-a-reopened-media-that-expired-is-re-uploaded-owner-2026-12-10-planned-for-1102)): the local cache follows the cap (shipped in #4713), and a copy the device still holds is sent back when the member reads it after the server purged it. Charter principle 2 is restored for any media that is reopened. Facts: [media-service](../services/media-service.md#the-local-copy-follows-the-cap-owner-2026-12-10).

### Design

- Trigger: the member opens a media from the local ciphertext cache and the media route answers HTTP 410 with a tombstone reason `retention_expired` or `reel_expired`. The touch-on-read half exists (`mediaTouch.ts`).
- The device re-uploads the SAME ciphertext under the SAME media id: the original message heals, its 90-day idle clock restarts.
- Never for `manual_delete`, `reel_deleted`, `reel_moderated`: a deliberate deletion never comes back, and the reason is read from the tombstone, never from a message string.
- Only a member of the conversation (or the reel's audience) holding the copy may do it; it is idempotent when two devices race; it is only possible while the tombstone exists (90 days after the purge).

### Server work

A re-upload-under-same-id route gated on (1) a retention tombstone for that id, (2) conversation membership of the caller, (3) idempotence: a second upload for an id already restored answers success without a second write. A size and content-hash check against the tombstone if it keeps one. Logs at entry, each refusal and the restore.

### Client work

On a 410 with a local copy: classify the tombstone reason as a type at the throw, call the route, then render from the copy. A refusal (deliberate deletion, not a member, tombstone gone) is logged and shown as the existing "media unavailable" state; the copy is not re-sent. One log line per restore.

### Tests

Server: restore after retention purge succeeds; each deliberate-deletion reason is refused; a non-member is refused; a double upload is idempotent; no tombstone is refused. Client: 410 plus copy triggers one upload under the same id; the other reasons do not; a failed upload still renders nothing silently (logged). Prove each refusal with a mutation.

### Readings owed

On dev: purge a test media by retention, reopen it from a device that still has the copy, and read that the original message shows it again; reopen a manually deleted one and read that it stays gone.
