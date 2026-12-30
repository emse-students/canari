# Sealed group pictures (built 2026-12-30, target 1.12.6)

Owner decision of 2026-12-30: a group picture is encrypted like a conversation attachment, so the server stops being able to see it. Principle 1 of [Nos principes](../../principes.md) is why (a group picture is often a real photo of real people); it is the first of the two steps, the second being community photos, which follow the sealed names ([sealed-names](sealed-names.md)) and are NOT built here.

## What it is

- **The picture.** The device encrypts the image with a fresh key through the attachment path (`mediaService.encryptAndUpload`, a client-generated AES-256-GCM key, retention class `archive`). The server stores an opaque object.
- **The key travels in the MLS frame.** The frame is the ONLY carrier of the key. It is the existing `groupImageChanged` visible-notice event with one more field, `image: {key, iv, mimeType, size, width?, height?}` next to `mediaId`. Removal is the same frame with no `mediaId`.
- **Event name reused, deliberately (decision taken, reversible).** The brief named a new `groupImage` frame. A new event name would print "evenement de groupe (groupImage)" in the push text of an older native build (`format_system_event_text`, the `UnknownEvent` arm), whereas `groupImageChanged` already has its text there. A client that reads `image` opens the picture; an older one treats the id as a public id, draws a broken image that falls back to initials, and its list sync nulls it. Renaming the event is cheap if the owner prefers.
- **The server.** `dm_groups."imageSealed"` (migration 248, additive) says the id names a sealed object. A sealed id is NEVER served: not in the group list, not in the members user-groups list, not in the push `membership-active` answer, and the invite card stays generic. The setter (`PATCH` with `sealed: true`) checks ownership (`internal/owned`), keeps the object in retention class `archive` BEFORE writing the row (reserve before write), and takes no public pin. A replaced or removed sealed picture, and a group tombstone, release the object to class `ephemeral` (the reclaim keeps working on ids, see [media-reclaim-and-erasure](../services/media-reclaim-and-erasure.md)).
- **Delivery failure is loud.** Since the frame carries the key, `setGroupImageAndBroadcast` throws when the frame is not delivered, and the screen toasts `group_image_failed`. Nothing is written on the server then, so the members keep the picture they show.
- **Account deletion (owner, 2026-12-30: "elle part avec le compte").** The picture is the uploader's attachment: when that account is erased its object goes, and the group falls back to its initials. Same rule as any attachment, recorded in the register row C3.

## The row follows the frame (review of 2026-12-30)

The first design wrote the server row BEFORE the frame and released the replaced picture at once. Devices order frames by queue time, the server saw PATCHes in arrival order, so two setters could leave the row naming one picture and the members showing another (and the picture still shown released to the idle sweep), and a failed frame left the row naming an id no member could open. The fix is architectural, not a heal:

- The client sends the frame FIRST. Only once it is delivered does it `PATCH` the row, stating `at`, the server time its send was answered with (the same date every device takes).
- The server takes the statement only when it is NEWER than the one the row holds (column `imageAt`), read and written under the row lock, by THE SAME RULE the devices apply (later time wins, a tie goes to the larger id, a removal is the smallest; a row with no date, a picture an older client set, loses to any dated statement). The row and the members' picture follow one order, so they name the same object in every interleaving.
- A statement older than the row's is answered `stale`: no device keeps that picture, so the server releases THIS call's own object. The replaced picture is released only by the statement that won.
- A frame that fails writes no row. A row write that fails after the frame (two attempts) is logged at error and never thrown: the members already show the picture, and what is left is an archived object the row does not name (the safe direction: kept, never lost). A release that fails is logged at error with its id; no job re-lists it yet (backlog: a durable release-owed table).
- A `PATCH` that names the id the row already holds keeps the row's `imageSealed`: it never turns an encrypted picture into a public one the serving paths would hand out.

## A device that missed the latest frame

The server names no encrypted picture, so a device offline past the queue's retention learns it only from the members. The inviter's join push AND the register answer carry `groupImage` (id, date, key material), bounded by the push's server time, and a restatement takes the row by the SAME order as a frame: a NEWER date wins over an older dated row (a re-admitted device converges), an older or equal one never beats a frame the device read. The server list still corrects the row, dated or not, but only with a NAMED id (a public picture the server row holds now); its null never wipes an encrypted one.

## Ordering: the rules of a group rename

The logic is `groupImage.ts`, a pure module with its own tests, modelled on `groupName.ts`.

- The row holds `imageMediaId`, `imageRef` (the key material) and `imageAt` (the server time dating the statement). The three move TOGETHER.
- Last writer wins on server time (the queue time, bounded by the signed `sentAt` within the bundle skew), a tie goes to the larger id, a removal is the smallest. A removal is a dated statement, not an absence.
- A frame without `image` but with an id is a public picture set by an older client, still read. A malformed `image` is refused and never read as public.
- The server list sync (`actions.ts`) and `buildConversationRow` never overwrite a row that holds a dated picture: the server list names no sealed id, and used to be the authority.
- A newcomer gets the picture in the inviter's join push (`history_bundle` state, `groupImage: {mediaId, at, image?}`), taken only onto an undated row and bounded by the push server time, as the name is.

## What each place draws

- **Avatars** (`GroupAvatar.svelte`) read a memory registry (`groupImageRefs.svelte.ts`, media id to key material), filled by the frame handler, the sender and the join push, and restated from the stored rows by `ChatBackgroundService`; emptied at sign-out. With a key the avatar opens the picture through the shared attachment cache; without one it requests the public route.
- **Android notification header circle.** The push path has no key, so the page decrypts and hands the bytes to the native icon cache (`cache_group_picture`) BEFORE stating the group to media id map. The bytes live in `files/sealedgroup_<id>.jpg`, a prefix of their own: unlike the public icon caches (`avatar_`, `assologo_`, kept at sign-out) it is `AtSignOut::Removed` in `backup_exclusion.rs`, and `GroupPictures.clear` deletes it too. A picture that leaves the stated set (replaced, removed, a group left) has its file deleted by `GroupPictures.replace`. A decrypted copy has no 24 h clock (the page is its only source, a sign-out its end). iOS draws no group image in a notification. The native commands are compiled in CI only: the reading is owed on a phone.
- **The key registry is keyed by group AND media id**, so a frame in one group naming another group's media id overwrites nothing of it; an avatar requests a public picture only once the rows were read into the registry, never an encrypted id on the public route.

## Left for a follow-up

`conversations.image_ref` is stored in the clear in the local row (as the name and watermarks are), while attachment keys sit inside the encrypted message payload. Encrypting it needs the device key at every conversation save and read (it is not on that storage API): its own change, backlog `sealed-group-picture-key-at-rest`.

## Old clients

Floor `1.12.4` clients still read the PUBLIC image, so a group whose picture was set by an old client keeps being served publicly (`imageSealed` false); the entry and its removal condition are in [legacy-compatibility](../legacy-compatibility.md). Only a picture set by a new client is sealed, from the first set.
