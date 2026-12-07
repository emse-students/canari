## P1 - encrypt the names of groups, communities and salons (raised 2026-10-21, tied to principle 1 of the charter on 2026-11-10)

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-01: moved to 1.8.6 - the owner: build it now, ship it in 1.8.6. Slices A and B built the same day, to merge together._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

**2026-11-17 evening: step 1 shipped in `1.7.0` (#3785, on dev from `1.7.0-alpha.10`); steps 2-4 are `1.7.1`, per the [scope cut](../decisions/owner-decisions-of-2026-11-17.md#the-170-scope-cut-afternoon---it-supersedes-the-mornings-line-below).**

Names are in the clear on the server: `dm_groups.name`, `channel_workspaces.name` and `slug`, and
`channels.name` are plaintext columns. Push notifications carry sender and group names to FCM and APNs
([dm-vs-community-encryption](../protocols/dm-vs-community-encryption.md#both)). Principle 1 of
[Nos principes](../../principes.md) makes this a debt against the charter. The owner placed it after
the content-free push and the encrypted photos: step 6 is group names, step 7 is a sealed community
state ([decisions of 2026-11-14](../decisions/owner-decisions-of-2026-11-14.md)). This entry absorbs the P3
"names in the clear" entry of 2026-10-21. Its constraints (invite preview, slug, native push, admin
screens) are answered on the design page.

**Designed and started on 2026-11-17: [sealed-names](../protocols/sealed-names.md).** That page lists
every server-side reader of each column, and says whether each one moves to the device or loses the
name. The design treats a name as group state carried by MLS: each name is dated by the server's
acceptance of its frame, and the inviter's join push hands it to a newcomer.

- **Step 1 - BUILT (2026-11-17):** the device dates a group's name, and the members' frames, not the
  server's list, are the authority. This also fixes an older rename overwriting a newer one. No
  migration. No phone reading is owed, because the unit tests read it deterministically.
- **Step 2 - BUILT (2026-11-20):** every group gets a dated name. A new group dates it at creation
  and an existing one is restated once, both by a silent `groupNamed` frame that draws no notice. A
  rename always outranks such a statement. No migration of the server; the local store gains one
  column. No phone reading is owed.
- **Step 3, part 1 - BUILT (2026-11-21):** a group invite link carries the name in its `#fragment`
  and the cards read it there; the link's Open Graph head names no group. No floor needed: the
  server's API still answers the name for older builds. Readings owed: the web rig and both phones
  ([sealed-names](../protocols/sealed-names.md#step-3-part-1---built-2026-11-21-a-group-invite-link-carries-the-name-in-its-fragment)).
- **Readings of 2026-11-21 on `1.7.3-alpha.3` (web rig, dev):** TAKEN and passing - the sharer's panel
  mints `/g/join/<token>#name=<name>` (path shape asserted, fragment equals the dated name); the
  in-chat card of the pasted link names the group; the join page opened by a signed-in non-member
  names the group; the page source of `/g/join/<token>` fetched as a link unfurler holds neither the
  name nor a group image (title `Rejoindre un groupe - Canari`, site image); a signed-out
  visitor is sent to `/login?returnTo=...` with the fragment inside `returnTo` and no name shown
  before sign-in. NOT TAKEN: the post-sign-in render of a visitor who signed in from that redirect
  (needs a fresh enrolled device), and the iPhone rows (read by another
  sitting). A web tab left on an older bundle minted a link with NO fragment until it was
  reloaded onto the deployed bundle: reload before reading.
  **Mi 9T (alpha.3), same day:** the sharer's panel generates `/g/join/<token>#name=<name>` (read from
  the panel's input over CDP: path shape true, fragment name equals the group's); the in-chat card
  of the pasted link names the group. The link tapped from adb as a VIEW intent opens the phone's
  browser, not the app (dev's app link is not claimed by Canari): the join page was not read on the
  phone.
- **Step 3, part 2 (slice A) - BUILT (2026-12-01):** this build never tells the server a group's
  name - creation sends none (its statement recorded on the row before its first save, so an
  unanswered one is re-sent), a rename is the frame alone (the server copy and its debt are gone),
  a newcomer takes the name from the register answer too, the server's stale list relabels only a
  placeholder, and a group push placeholder is labelled by its id. No server change, no migration
  ([sealed-names](../protocols/sealed-names.md#step-3-part-2---built-2026-12-01-this-build-never-tells-the-server-a-groups-name)).
  **A does not merge without B** (review of #4369): until a device holds the names, a killed app's
  notification for a new named group carries no name on any build.
- **Slice B - BUILT (2026-12-01), merged with A:** the dead-app push names a group from a native
  copy of the names the device shows (`group_names.json`), through one Rust rule the three native
  call sites call for EVERY group push - the fix for the native unnamed-group discriminator (review
  of #4188): once the server knows no name, "`groupName` empty" no longer means "unnamed"
  ([sealed-names](../protocols/sealed-names.md#slice-b---built-2026-12-01-the-dead-app-push-names-a-group-from-the-device)).
  Swift and Objective-C compile only on the release runner. What it accepted for builds below
  `1.8.6` is moot since the floor reads `1.8.6` on both estates (2026-12-06).
- **Readings owed on the first `1.8.6` alpha, on the Mi 9T AND the iPhone:** a killed app's
  notification for a NEW named group shows its name; after a rename made on a `1.8.6` device, a
  killed app's notification shows the NEW name.
- **Slice C - BUILT (2026-12-06), behind the floor `1.8.6` (read on both estates that day):** the
  server knows no group's name - `POST mls/groups` refuses one (400 `GROUP_NAME_REFUSED`, a DM's
  `self::peer` key kept), `PATCH mls/groups/:groupId` is gone, and the list, the group row, the invite
  preview, the message push (`groupName: ''`) and the join-request push answer none. The three native
  composers name the join-request push from the device's copy; the client's legacy readers of the
  server's name go (the invite card's server name, the list's label repair, the Welcome's and
  discovery's server label, the step-2 restatement that needed the list). No migration
  ([sealed-names](../protocols/sealed-names.md#slice-c---built-2026-12-06-the-server-knows-no-groups-name),
  [legacy-compatibility](../legacy-compatibility.md#removed-with-sealed-names-slice-c---the-server-accepting-and-serving-a-groups-name-2026-12-01-removed-2026-12-06)).
- **Slice D - BUILT (2026-12-07), HELD:** migration `063` nulls `dm_groups.name` for groups only, an
  allowlist sparing a DM and any key-shaped name (counted, left alone), before/after counts logged
  ([sealed-names](../protocols/sealed-names.md#slice-d---built-2026-12-07-the-held-migration-that-nulls-the-names-at-rest)).
  **Owed:** its approval line (after the adversarial review), the run on dev read, the counts on production.
  Slice E remains.
- **Readings owed on the first alpha carrying slice C** (dev; the Mi 9T AND the iPhone, the web rig):
  a killed app's join-request notification names the group; `GET /api/mls/users/:id/groups` answers
  `name: ""` for every group; a group created and renamed on a phone keeps its name on the other
  members' devices.
- **Left, in order - the slicing, one draft pull request each, each safe alone** (the detail is on
  [sealed-names](../protocols/sealed-names.md#the-remaining-steps-in-order---the-slicing-2026-12-01)):
  1. **Slice D:** a HELD migration nulls `dm_groups.name` for GROUPS only (`"isGroup" = true`; a DM's
     row holds its `self::peer` key there), with a before and after count - and the count of
     `"isGroup" = true AND name LIKE '%::%'` beside them (legacy 1:1s flagged as groups, whose key the
     UPDATE would destroy; review of slice C). About 1 day plus the
     owner's line.
  2. **Slice E:** the sealed community state (E1 format and sealing beside the plaintext, E2 the
     readers move to the device, E3 the server stops, E4 the held migration and the slug's index).
     2 to 4 weeks.
- **Owner decisions taken (2026-11-17)**, on the page:
  - A shared invite link carries the name in its `#fragment`, never sent to a server. The in-app card
    shows it, and a link unfurler shows a generic "Invitation Canari".
  - The minimum client version for step 2 is the version carrying step 1 and the creation dating.

Push names are closed by [content-free push](push-payloads-carry-nothing-for-google-and-apple.md),
which this work follows.
