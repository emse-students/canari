# Sealed group pictures (built 2026-12-30, target 1.12.6)

Owner decision of 2026-12-30: a group picture is encrypted like a conversation attachment, so the server stops being able to see it. Principle 1 of [Nos principes](../../principes.md) is why (a group picture is often a real photo of real people); it is the first of the two steps, the second being community photos, which follow the sealed names ([sealed-names](sealed-names.md)) and are NOT built here.

## What it is

- **The picture.** The device encrypts the image with a fresh key through the attachment path (`mediaService.encryptAndUpload`, a client-generated AES-256-GCM key, retention class `archive`). The server stores an opaque object.
- **The key travels in the MLS frame.** The frame is the ONLY carrier of the key. It is the existing `groupImageChanged` visible-notice event with one more field, `image: {key, iv, mimeType, size, width?, height?}` next to `mediaId`. Removal is the same frame with no `mediaId`.
- **Event name reused, deliberately (decision taken, reversible).** The brief named a new `groupImage` frame. A new event name would print "evenement de groupe (groupImage)" in the push text of an older native build (`format_system_event_text`, the `UnknownEvent` arm), whereas `groupImageChanged` already has its text there. A client that reads `image` opens the picture; an older one treats the id as a public id, draws a broken image that falls back to initials, and its list sync nulls it. Renaming the event is cheap if the owner prefers.
- **The server.** `dm_groups."imageSealed"` (migration 249, additive) says the id names a sealed object. A sealed id is NEVER served: not in the group list, not in the members user-groups list, not in the push `membership-active` answer, and the invite card stays generic. The setter (`PATCH` with `sealed: true`) checks ownership (`internal/owned`), keeps the object in retention class `archive` BEFORE writing the row (reserve before write), and takes no public pin. A replaced or removed sealed picture, and a group tombstone, release the object to class `ephemeral` (the reclaim keeps working on ids, see [media-reclaim-and-erasure](../services/media-reclaim-and-erasure.md)).
- **Delivery failure is loud.** Since the frame carries the key, `setGroupImageAndBroadcast` throws when the frame is not delivered, and the screen toasts `group_image_failed`. Nothing is written on the server then, so the members keep the picture they show.
- **Account deletion (owner, 2026-12-30: "elle part avec le compte").** The picture is the uploader's attachment: when that account is erased its object goes, and the group falls back to its initials. Same rule as any attachment, recorded in the register row C3.

## The row follows the frame (review of 2026-12-30)

The first design wrote the server row BEFORE the frame and released the replaced picture at once. Devices order frames by queue time, the server saw PATCHes in arrival order, so two setters could leave the row naming one picture and the members showing another (and the picture still shown released to the idle sweep), and a failed frame left the row naming an id no member could open. The fix is architectural, not a heal:

- The client sends the frame FIRST. Only once it is delivered does it `PATCH` the row, NAMING the frame (`frame`: the `messageId` it was sent under). **The date is the server's, never the caller's** (delta review of 2026-12-30): the server reads its own receipt of that frame (`dm_sent_frame_receipt`, written in the send's transaction: group, author, `messageId`, `receivedAt`) and refuses, 403, a sealed set or a removal naming no frame the caller sent into this group. A made-up `at` used to let a member pin the row at a near-future time, make every honest statement stale and have the honest picture released. The receipt proves a frame was sent, not that it carries a picture (the server cannot read it); that is enough, because the date it yields is a real frame time, which an honest statement later in time outranks.
- The server takes the statement only when it is NEWER than the one the row holds (column `imageAt`), read and written under the row lock, by THE SAME RULE the devices apply (later time wins, a tie goes to the larger id, a removal is the smallest; a row with no date, a picture an older client set, loses to any dated statement). The row and the members' picture follow one order, so they name the same object in every interleaving.
- A statement older than the row's is answered `stale`: no device keeps that picture, so the server releases THIS call's own object. The replaced picture is released only by the statement that won.
- The old public path (a client that sends no `frame`) stamps its own writes with the server's clock (`imageAt = now`, a removal too), so every statement of the row is dated and the list can serve the date (`imageAt`, and for the member-only list `imageStatementId`, the id the dated statement names, sealed included).
- A release checks that no OTHER group row names the object (a member may state one upload in two groups); a failed lookup releases nothing and logs at error.
- A frame that fails writes no row. A row write that fails after the frame (two attempts) is logged at error and never thrown: the members already show the picture, and what is left is an archived object the row does not name (the safe direction: kept, never lost). A release that fails is logged at error with its id; no job re-lists it yet (backlog: a durable release-owed table).
- A `PATCH` that names the id the row already holds keeps the row's `imageSealed`: it never turns an encrypted picture into a public one the serving paths would hand out.

## A device that missed the latest frame

The server names no encrypted picture, so a device offline past the queue's retention learns it only from the members. The inviter's join push AND the register answer carry `groupImage` (id, date, key material), bounded by the push's server time. Over an UNDATED row a restatement is taken by the ordinary order. Over a DATED row it is taken only when it IS the statement the server holds (same date AND same id, read from the member-only list's `imageAt` and `imageStatementId`, `withRestatedGroupImage`) and is newer than the row's: any member can answer a register with their own upload dated just under the push time, which the plain order would have taken over a dated row with no frame and no notice. A list that cannot be read leaves the row alone and the register owed. A re-admitted device still converges, since the server's row is written only next to a frame its author really sent.

**The list never overrides a frame's picture** (delta review): between a frame and its `PATCH` the list still serves the older public picture, and a null once the row is sealed. A row a frame dated (or sealed) yields only to a public picture the list DATES later than its own statement (an older client's set the device missed); a null never wipes it. Undated rows follow the list, as they always did.

## Ordering: the rules of a group rename

The logic is `groupImage.ts`, a pure module with its own tests, modelled on `groupName.ts`.

- The row holds `imageMediaId`, `imageRef` (the key material) and `imageAt` (the server time dating the statement). The three move TOGETHER.
- Last writer wins on server time (the queue time, bounded by the signed `sentAt` within the bundle skew), a tie goes to the larger id, a removal is the smallest. A removal is a dated statement, not an absence.
- A frame without `image` but with an id is a public picture set by an older client, still read. A malformed `image` is refused and never read as public.
- The server list sync (`actions.ts`) and `buildConversationRow` overwrite a row that holds a dated picture only with a public picture the list dates later: the server list names no sealed id, and used to be the authority.
- A newcomer gets the picture in the inviter's join push (`history_bundle` state, `groupImage: {mediaId, at, image?}`), bounded by the push server time, taken as described above.

## What each place draws

- **Avatars** (`GroupAvatar.svelte`) read a memory registry (`groupImageRefs.svelte.ts`, media id to key material), filled by the frame handler, the sender and the join push, and restated from the stored rows by `ChatBackgroundService`; emptied at sign-out. With a key the avatar opens the picture through the shared attachment cache; without one it requests the public route.
- **Android notification header circle.** The push path has no key, so the page decrypts and hands the bytes to the native icon cache (`cache_group_picture`) BEFORE stating the group to media id map. The bytes live in `Context.filesDir` (`<data dir>/files`, NOT Tauri's `app_data_dir()`, which is `Context.dataDir`) as `sealedgroup_<id>.jpg`, a prefix of their own: unlike the public icon caches (`avatar_`, `assologo_`, kept at sign-out) it is `AtSignOut::Removed` in `backup_exclusion.rs`, `GroupPictures.clear` deletes it, and Rust's sign-out strips the `files` directory too (`remove_declared_removed_names_in_files_dir`, Android only). A picture that leaves the stated set (replaced, removed, a group left) has its file deleted by `GroupPictures.replace`. A decrypted copy has no 24 h clock (the page is its only source, a sign-out its end). iOS draws no group image in a notification. The native commands are compiled in CI only: the reading is owed on a phone.
- **The key registry is keyed by group AND media id**, so a frame in one group naming another group's media id overwrites nothing of it; an avatar requests a public picture only once the rows were read into the registry, never an encrypted id on the public route.

## Left for a follow-up

`conversations.image_ref` is stored in the clear in the local row (as the name and watermarks are), while attachment keys sit inside the encrypted message payload. Encrypting it needs the device key at every conversation save and read (it is not on that storage API): its own change, backlog `sealed-group-picture-key-at-rest`.

## Old clients

Floor `1.12.4` clients still read the PUBLIC image, so a group whose picture was set by an old client keeps being served publicly (`imageSealed` false); the entry and its removal condition are in [legacy-compatibility](../legacy-compatibility.md). Only a picture set by a new client is sealed, from the first set.
