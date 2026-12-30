# Sealed group pictures (built 2026-12-30, target 1.12.6)

Owner decision of 2026-12-30: a group picture is encrypted like a conversation attachment, so the server stops being able to see it. Principle 1 of [Nos principes](../../principes.md) is why (a group picture is often a real photo of real people); it is the first of the two steps, the second being community photos, which follow the sealed names ([sealed-names](sealed-names.md)) and are NOT built here.

## What it is

- **The picture.** The device encrypts the image with a fresh key through the attachment path (`mediaService.encryptAndUpload`, a client-generated AES-256-GCM key, retention class `archive`). The server stores an opaque object.
- **The key travels in the MLS frame.** The frame is the ONLY carrier of the key. It is the existing `groupImageChanged` visible-notice event with one more field, `image: {key, iv, mimeType, size, width?, height?}` next to `mediaId`. Removal is the same frame with no `mediaId`.
- **Event name reused, deliberately (decision taken, reversible).** The brief named a new `groupImage` frame. A new event name would print "evenement de groupe (groupImage)" in the push text of an older native build (`format_system_event_text`, the `UnknownEvent` arm), whereas `groupImageChanged` already has its text there. A client that reads `image` opens the picture; an older one treats the id as a public id, draws a broken image that falls back to initials, and its list sync nulls it. Renaming the event is cheap if the owner prefers.
- **The server.** `dm_groups."imageSealed"` (migration 248, additive) says the id names a sealed object. A sealed id is NEVER served: not in the group list, not in the members user-groups list, not in the push `membership-active` answer, and the invite card stays generic. The setter (`PATCH` with `sealed: true`) checks ownership (`internal/owned`), keeps the object in retention class `archive` BEFORE writing the row (reserve before write), and takes no public pin. A replaced or removed sealed picture, and a group tombstone, release the object to class `ephemeral` (the reclaim keeps working on ids, see [media-reclaim-and-erasure](../services/media-reclaim-and-erasure.md)).
- **Delivery failure is loud.** Since the frame carries the key, `setGroupImageAndBroadcast` throws when the frame is not delivered, and the screen toasts `group_image_failed`. A frame that never arrives leaves the picture unreadable to the others until it is set again.

## Ordering: the rules of a group rename

The logic is `groupImage.ts`, a pure module with its own tests, modelled on `groupName.ts`.

- The row holds `imageMediaId`, `imageRef` (the key material) and `imageAt` (the server time dating the statement). The three move TOGETHER.
- Last writer wins on server time (the queue time, bounded by the signed `sentAt` within the bundle skew), a tie goes to the larger id, a removal is the smallest. A removal is a dated statement, not an absence.
- A frame without `image` but with an id is a public picture set by an older client, still read. A malformed `image` is refused and never read as public.
- The server list sync (`actions.ts`) and `buildConversationRow` never overwrite a row that holds a dated picture: the server list names no sealed id, and used to be the authority.
- A newcomer gets the picture in the inviter's join push (`history_bundle` state, `groupImage: {mediaId, at, image?}`), taken only onto an undated row and bounded by the push server time, as the name is.

## What each place draws

- **Avatars** (`GroupAvatar.svelte`) read a memory registry (`groupImageRefs.svelte.ts`, media id to key material), filled by the frame handler, the sender and the join push, and restated from the stored rows by `ChatBackgroundService`; emptied at sign-out. With a key the avatar opens the picture through the shared attachment cache; without one it requests the public route.
- **Android notification header circle.** The push path has no key, so the page decrypts and hands the bytes to the native icon cache (`cache_group_picture`, same file as a fetched public picture) BEFORE stating the group to media id map. The cache keeps its 24 h clock and the page restates each launch. iOS draws no group image in a notification. The native commands are compiled in CI only: the reading is owed on a phone.

## Old clients

Floor `1.12.4` clients still read the PUBLIC image, so a group whose picture was set by an old client keeps being served publicly (`imageSealed` false); the entry and its removal condition are in [legacy-compatibility](../legacy-compatibility.md). Only a picture set by a new client is sealed, from the first set.
