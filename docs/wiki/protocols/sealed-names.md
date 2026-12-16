# Sealed names: taking group, community and salon names off the server

**Why.** Principle 1 of [Nos principes](../../principes.md) ("Vos messages sont à vous"): conversations,
groups and communities are encrypted so that even Canari cannot read them. A group's or a community's
NAME is still a plaintext column today, so the server knows what every group is called and pushes it
to Google and Apple ([dm-vs-community-encryption](dm-vs-community-encryption.md#both)). The owner
ordered the work on 2026-11-14 ([decisions](../decisions/owner-decisions-of-2026-11-14.md)): group
names (step 6 of his privacy order), then a sealed community state - name, photo, salons, role labels,
community nicknames (step 7). The parent backlog entry is closed (2026-12-13): slices A to C are built and shipped, slice D is DONE (2026-12-14, below) and slice E has one entry per step.

## Every server-side reader, enumerated (origin/main, 2026-11-17)

Each reader either moves to the device or loses the name. Nothing outside the two services below
reads these columns (core-service, media-service, chat-gateway and call-service were searched: the
gateway relays socket payloads opaquely).

### `dm_groups.name` (chat-delivery-service)

| Reader | What it does | Who receives the name | Where it goes |
| --- | --- | --- | --- |
| `GroupsController` create (`POST mls/groups`) and rename (`PATCH`) | writes it | - | the client stops sending it (step 3 part 2, built 2026-12-01); the server refuses it (slice C) |
| `MembersController` `GET mls/users/:userId/groups` | serves it to the members' list; `repairGroupLabel` on the device used to treat it as the authority | members | answers `''` for a group (slice C, built); the device's dated name (step 1) |
| `GroupsController` `GET mls/groups/:groupId` | the group row; read by the Welcome to label a new row | members | answers `''` for a group (slice C, built); the Welcome labels a group by its id |
| `MessagingService` push composition (`groupName` in `PushMessageInput`) | the push title when the device cannot decrypt | Google and Apple, in clear | always `''` (slice C, built); the device names the group from its own copy (slice B) |
| `utils/join-ask-announce.ts` | "X veut rejoindre <groupName>" as push text and `contentArg` | Google and Apple, in clear | no name, no `contentArg` (slice C, built); the device names the conversation from its own copy |
| `utils/group-invite.ts` `resolveGroupInvitePreview` | the `/g/join/<token>` card and its Open Graph head (`frontend/src/lib/seo/serverSeo.ts`) | ANY holder of the link, unfurlers included - a non-member | no `groupName` (slice C, built); the name is in the link's `#fragment` (step 3 part 1) |

### `channel_workspaces.name`, `channel_workspaces.slug`, `channels.name` (social-service, `channel.service.ts`)

| Reader | Who receives it | Where it goes |
| --- | --- | --- |
| invite preview `GET invites/:token` and `GET internal/channel-invites/:token` (SSR head of `/c/join/<token>`) | any signed-in holder of a token, and unfurlers through the SSR head | the name moves to the link's `#fragment` (decided, below) |
| `listWorkspacesForUser`, `getWorkspaceBySlug`, the channel list (a MANAGE_WORKSPACE holder reads private salon names) | members | the sealed community state (step 5) |
| `channel.salon.joined`, `channel.updated`, `channel.member.removed` socket events (`workspaceName`, `workspaceSlug`, `channelName`) | members or a private salon's allow-list | carry ids only; the device names them from the sealed state |
| `buildChannelPushTitle` (`"<community> - #<salon>"`), push `data` `workspaceName`/`channelName`, the silent `channel_read` push's title | Google and Apple, in clear, and the `push_envelopes` row | content-free push; the device composes the title |
| `deleteWorkspace` compares the typed confirmation with the name | the admin, as a 400 | the device compares it before the call |
| slug: `@Column({ unique: true })`, `ensureUniqueWorkspaceSlug`, `validateCommunitySlug`, `GET workspaces/by-slug/:slug` (a non-member gets 403 against 404: an existence oracle), logged at `[WORKSPACE] delete` | members, logs | dropped: there is no `[slug]` route in the app and no directory (owner, 2026-11-14), so the community is addressed by its id |

No admin, moderation, report or data-subject export path reads any of the three columns, and there is
no search by name.

## The design

**A name is group STATE carried by MLS, never by the server.** The shape is the one the nickname
register already proved ([chat](../frontend/modules/chat.md#per-conversation-nicknames-modifier-les-pseudos-2026-11-08)):
the members state it in a frame of the group's own log, a newcomer is handed it by the inviter's join
push, and each device keeps it beside the row it names.

- **Who can read it.** A frame is readable only at its epoch, so a member removed before a rename never
  reads the new name, and a member admitted later is handed the current one by the join push, which
  follows every delivered Welcome.
- **The order.** Each statement is dated by the server's acceptance of the frame that carried it.
  Every member's copy of that frame carries that time, live (`queuedCreatedAt`) and in the archive
  (the row's timestamp). The later date wins, and a tie goes to the larger name, so two devices
  holding the same pair agree whatever order they read it in. The server can see when a frame
  arrived, but it cannot read or forge the name, because the frame is MLS-authenticated.
- **What a hostile server keeps: the order, within a bound.** The time that orders names is the
  server's stamp, so a server that wanted to could choose which of two renames wins. A stamp far in the
  future would lock a name in for good, because nothing could be later. So a frame's server time is
  believed only within `BUNDLE_SERVER_TIME_SKEW_MS` (24 h) of the `sentAt` its author signed inside
  the frame. Past that bound the rename is refused at ERROR. What remains is the power to order two
  renames whose signed `sentAt` lie within **48 h** of each other: each stamp may move up to 24 h
  either way from its own `sentAt`, so a server can put a rename sent up to 48 h earlier after a later
  one. It can also withhold a rename. Both are visible to the members as notices, and neither reveals
  or invents a name. **The native copy adds one more:** a push's `createdAt` is the server's word and
  may differ from the queue's `createdAt` for the same frame, so the copy can order a rename by a date
  the app (which reads the queue's) would not. The 24 h bound above applies to both, and the app's
  restatement of its own standing corrects the copy at its next open.
- **The sender runs the same check on its own frame.** A device whose clock is off by more than 24 h
  sends a frame that every receiver refuses. Its own row and the server's copy used to take the name
  anyway, which split the group silently. Now `renameGroupAndBroadcast` bounds its own frame's server
  time by the `sentAt` it signed. When the check fails, the device writes no name, writes no server
  copy, and throws a `GroupRenameRefusedError`. The person is told to check the date and time
  (`group_rename_failed_clock`). The notice the frame drew stays in every member's history, and no
  device takes the name.
- **Pre-#752 rename frames carry no signed `sentAt`.** They are refused all the
  same, because nothing bounds their server time, live or replayed. This is an expected legacy state,
  so it is said once per conversation at INFO (`reportRenameRefusal`, shared by both paths), never at
  ERROR on every frame.
- **Communities** have no MLS frame per salon: their state is sealed under a key handed out through the
  community's key group (Graine), the channel the seeds already travel on. A member who joins reads the
  current state, and one who left cannot open a state sealed after the rotation that removed them.

## Step 1 - built (2026-11-17): the device dates a group's name, and the frames are the authority

- `Conversation.nameAt` / `ConversationMeta.nameAt` holds the server time of the MLS statement that set
  `name`, on the row itself, so one save writes both. SQLite gains `name_at` (local schema v21,
  `conversationNameAtStatement`); IndexedDB stores the field as it comes.
- `groupName.ts` holds the rule, and every refusal or skip is a typed cause that its log line names:
  - `readDatedGroupName` reads a dated name;
  - `readRenameFrame` adds the bound on the signed `sentAt`;
  - `applyRenameFrame` is the one rule shared by the live path and the replay;
  - `withDatedGroupName` applies to group rows only;
  - `withRestatedGroupName` (join push), `ownRenameOutcome`, `pendingRenameOutcome`,
    `restatedGroupName` and `boundedRestatedGroupName` cover the other paths;
  - `reportRenameRefusal` is the one refusal line of the live path and the replay.
- A received `groupRenamed` frame, live (`systemMessageHandler`) and replayed (`historySystemEvents`),
  is applied only when it is newer than the held name. **This fixes a defect**: an older rename read
  after a newer one (a queue drain behind a live frame, or a replay page) used to put the old name
  back until the next server sweep. A frame with no server time, no signed `sentAt`, an out-of-bound
  server time or an empty name names nothing and is logged at ERROR with that cause. A rename frame
  inside a DM or a channel is logged at WARN as not a group's to name.
- The inviter's join push restates `groupName: { name, at }`. The newcomer takes it only from a join
  push, never from a broadcast, only when its date is not later than the push's own server time, and
  **only onto a row no frame has dated yet**. The inviter relays a date and does not prove it, so a
  relay never beats a frame this device read itself. Otherwise any inviter could rename the group for
  the newcomer with a date just under the push's own.
- `repairGroupLabel` corrects only an undated name. Once a frame has dated the name, the server's
  undated list no longer overrides it. A disagreement is logged once per name, with its length and
  never its text. `buildConversationRow` keeps a dated name over a site's undated one.
- **A rename is a frame, the frame goes first, and a lost answer is not a failure.**
  `renameGroupAndBroadcast` used to write the server's copy first, then swallow a failed frame.
  Undated devices and older builds then took the new name from the list while dated devices kept the
  old one, for good. Now the frame is sent first, and its outcome is classified by TYPE at the throw
  (`isFrameFateUnknown`, `frameFromAnyTab.ts`):
  - **a proof that nothing was posted** (a status answer, or a tab handover refused before it ran:
    `leader-unavailable`, `not-delegable`, `device-key-changed`, `reload-owed`, `lead-lost`): nothing
    was renamed anywhere. The error is thrown, and the person is told (`group_rename_failed`, a
    toast, because the panel has already closed);
  - **an unknown fate**: the server did not answer (`isTransportFailure`, for example
    `DeliveryUnreachableError`), or a follower tab handed the frame to a leader that died holding it
    (`leader-gone`) or failed without saying whether it posted (`failed`, which is how a leader's own
    transport failure comes back) - `FrameNotHandedError.fateUnknown`. The frame may be on the
    server and with every member, so this is never "not renamed". The rename returns `unanswered`
    with the id and `sentAt` the frame was minted with. The row keeps the name it shows and records
    `nameSync.pending` (`PendingRename`), and the person is told the name is on its way
    (`group_rename_pending`). A second unanswered rename replaces the first as the frame to re-send,
    and the first moves to `unconfirmed`: its copy may have landed, and its id is the only thing a
    member's relayed copy can settle it by (`pendingRenameOutcome`, #3785 round 6). Reading it as a failure split the group: the members took the name and
    the sender's user was told it failed (#3785 re-reviews, P2-b and P2-1).
- **What a rename still owes, or still does not know, lives on the row as `nameSync`** (local SQLite
  v21 column `name_sync`, JSON; IndexedDB stores the object; `parseNameSync` reads both and reports an
  unreadable value). The sweep every connection makes settles it (`settleNameSync`, injected into
  `ensureConversationForServerGroup` by `discoverMissingGroups` as a `NameSyncSettler`), never a clock.
  - **Only once this link has drained the group** (`isGroupDrained`: a pull listed the whole mailbox
    since the socket opened, and the group's frames are processed). Both halves compare the row with
    what the members said since the rename. A row read before the device has read what arrived while
    it was out answers "nothing happened since". A connection whose pull failed still runs the sweep
    (`initializeConnection` logs the failure and goes on), and a re-send then put the older rename
    over a member's newer one for everyone, and an owed copy went over a name that had come back
    (A, then back to O). Not drained, the settlement waits for the next sweep and says so in a line
    (#3785 re-review 2, P2-2).
  - **`pending`, the frame.** Read off the row first (`pendingRenameVerdict`), comparing the
    statement the rename was made over (`over`), NAME AND DATE. A row that shows another name keeps
    the frame `unconfirmed`, because re-sending would put it over that name. So does the SAME name
    under another date: the members renaming Old -> B -> Old leave the row showing "Old" again, dated
    after this device's rename, and a name-only compare re-sent the older rename over their later
    statement for everyone (#3785 round 6, P2). A statement from BEFORE the rename that dates an
    undated base is no later statement: the row showed the name undated when this device renamed
    (the server's list, or an own rename answered with no server time), and a replayed or live frame
    that set it, or a join push restating it, dates it afterwards. Every one of those paths writes
    through ONE rule (`withDatedGroupName`), which dates the pending frame's `over` in the same write
    when the statement names that base at a time PROVABLY before the rename; the frame is still
    recognised and re-sent. Doing it in the join push only left the replay dating the row alone, and
    a rename the person was told is on its way was never sent (#3785 round 7, F1). "Provably before"
    is server time against server time, never against this device's `sentAt` (its own clock: running
    behind, the rename was never sent; ahead, A -> B -> A reopened). The frame carries the newest
    instant the server had stated to this account when it was minted (`PendingRename.serverSeenAt`,
    `serverTimeSeen` in serverClock.ts), which is no later than the frame's own acceptance, and only
    a statement stamped at or before it dates the base (#3785 round 8). **The residual:** a statement
    of the same name stamped between that instant and the rename's acceptance cannot be told from a
    later one, and is read as later - the frame is kept `unconfirmed`, never re-sent, and settles only
    if its first copy landed and a member relays it. The window is the time since the server last
    said anything to this account; a device that renames with a live link has heard from it within
    seconds. The likeliest undated base - a name the group list returned at boot, its frame not yet
    drained - is covered: the list answer's `Date` is noted as a server time (`getUserGroups`, the
    API's own answer only), and every name it returns was stamped before it; so is the sweep's read
    of the group row (#3785 round 9). What is left there is sub-second: `Date` is floored to the
    second, so a statement stamped in the same second as the answer, after its floor, reads as
    later. With no server time ever seen, nothing dates the base. A join push dates the base with
    the inviter's relayed `at` (`withRestatedGroupName`), so an inviter may pick any value up to
    `serverSeenAt` to date it - a tighter bound than before, not a new power. A row
    that holds the pending name, dated, saw it land, so only the server's copy is owed. Otherwise the
    SAME frame is re-sent (`resendPendingRename`: the same id and the same signed `sentAt`), so a
    member that already took it draws no second notice. Its outcome is a type
    (`RenameResendOutcome`): no answer again, or a send that was not made, keeps it pending - a
    failed re-send proves something about the re-send only, never about the first copy. Only a typed
    refusal that ends it (`evicted`, `group-deleted`, or the receivers' bound, `clock`) stops the
    re-sending, and even then the frame is kept `unconfirmed`.
  - **A re-send goes out only within a bound the server's clock proves.** A frame past the receivers'
    24 h bound is refused by every member, and each still draws its "renamed the group" notice for
    a name nobody took - noise for the whole group. So the sweep reads the server's clock in that
    very pass: the `Date` of the delivery service's answer to the group row read
    (`GroupMeta.serverNow`, `serverDateOf`; chat-delivery exposes the header to the phone apps). It
    is never this device's clock, which may run ahead or behind, nor an older server time this
    device holds, which says nothing of how long it was offline. The frame is stamped AFTER that read,
    by the send's latency (seconds, minutes on a slow link), and the `Date` is floored to the second,
    so the late side keeps a margin: re-sent only while the server's clock is more than
    `RENAME_RESEND_MARGIN_MS` (10 min) inside the bound. The margin is not a proof - a send slower
    than that still crosses, and its answer comes back typed `clock`, which ends the re-sending. The
    early side keeps the plain bound, since a later stamp only moves the frame inside it (#3785
    round 8). The read is classified by TYPE (`getGroupServerStatus`), never by a `null` that lumps
    a gone group with a lost answer: no answer keeps the frame pending; no live group (`absent`, or a
    `deletedAt` tombstone) keeps it `unconfirmed`, said in a line; past the bound keeps it
    `unconfirmed`, unsent, at ERROR. An answer with NO readable clock is an unknown, not a refusal:
    the frame stays pending, said once per frame, and is re-sent once a clock is readable - a phone
    build reaches the stores before production serves the exposed header, and shelving every rename
    swept in that window lost them for good. The read is `cache: 'no-store'`, so its `Date` is the
    server's clock now and not a stored answer's.
  - **`unconfirmed`, and the heal every stopped frame relies on.** A frame this device stopped
    re-sending may still have reached every member: its first copy's answer was lost, not the copy.
    The members then hold its notice under the id this device minted, and this device holds no row
    under that id. **The history reconciliation's digest diff relays that row** (it is a missing id
    like any other), and a relayed row under the id of one of this device's own `pending` or
    `unconfirmed` frames is the proof it landed (`ownRenameFromRelay`, run by
    `ownRenameSettledByRelay` on the rows a bundle adds, live in `systemMessageHandler` and replayed
    in `historySystemEvents`). The name is applied at the relayed server time by the ordinary rule
    (`withDatedGroupName`): a later name this device holds still wins and an earlier one loses,
    exactly as every member computed, and the server's copy becomes owed. The relayed time is bounded
    by the `sentAt` this device minted, the same bound every receiver put on the server's stamp. That
    bound is not the server's own time, though: a relayer may pick ANY time within 24 h of `sentAt`,
    and against a peer rename stamped inside that window this decides which of the two wins - on THIS
    device only. Every other member dated the frame by the server's stamp. The worst a relayer can do
    is a single-device divergence of the name, inside the window, until the next rename; it cannot
    move the name anyone else holds. A row under that id
    naming another name is refused at ERROR. A frame whose first copy never landed has no notice
    anywhere, so nothing is relayed and the record stays inert until the next own rename replaces it.
    Tested end to end: `systemMessageHandler.nickname.test.ts` ("a relayed copy of this device's own
    rename notice applies (A, t1)").
  - **`serverCopy`, the server's copy** of a name the members hold (`OwedServerCopy { name, from }`),
    owed when the PATCH after a delivered frame fails. It is written **compare-and-set** on the
    server's name READ AGAIN for this group just before the write (`getGroupMeta`), never on the list
    the sweep read at its start, which every group before this one in the sweep has aged. The copy is
    written only while the row still holds `name` AND the server still holds `from`, the name the row
    held before the rename. A server that names anything else was written by a later rename, so the
    copy is dropped at WARN and never written over it (#3785 re-review, P2-a). The residual race is
    one round trip wide: a member's write landing between that read and this write. `from` is this
    device's belief about the server's copy; when the server was already behind, the copy is dropped
    rather than written, which is the conservative side.
  - The copy is keyed by the NAME, not the date, so a rename whose answer carried no server time (an
    undated row) owes it too. `repairGroupLabel` never relabels a row whose name's copy is owed: the
    list is behind by exactly that write. Without this, the sweep put the old name back on the device
    that had renamed.
  - **The recovery path does not settle** (`recovery.ts` passes no settler). A re-join runs before the
    device has drained what arrived while it was out, so a row that owes a frame or a copy is neither
    settled nor relabelled there, and the next connection sweep does both, in order.
- **On a clock refusal the notice has already gone out.** The sender can only check its frame once the
  server has dated it, so the frame, and the notice "X renamed the group to Y", reach every member,
  this device included. No device takes the name. Every device therefore shows the same thing: the
  notice in the history, the old name in the header.
- **A device that rejoins holding an older DATED name recovers the newer one only by replaying the
  rename frame** from the archive, or through a later rename. The server's list no longer corrects a
  dated name, and the join push's restatement is taken only onto an undated row. A rejoin replays the
  history window, which includes the rename frame while it is inside that window. A rename older than
  the window stays unread until the next rename (step 2's restatement does not cover it either). The
  disagreement is logged once per name (`[DISCOVERY] ... names it differently`), so its rate is
  measured before anything else is built for it.
- **The acting device writes its own rename over the row as it is AFTER the send**
  (`ownRenameOutcome`). The row is dated by the server time the send was answered with, and written
  only when newer, so a peer's later rename applied while the send was in flight stays. If the answer
  named no server time, the row is written undated, honestly. It never keeps an older `nameAt` beside
  the new name.
- **The cost of step 1, accepted:** an OLDER build's rename whose best-effort frame failed reaches the
  server's list only. Devices of this build that hold a dated name ignore the list, so they keep the
  previous name until the next rename. Undated devices still follow the list. The disagreement is
  logged once per name (`[DISCOVERY] ... names it differently`), so its rate can be measured.
- The server still stores and serves the name, for builds older than this one.

Readings owed: none on a phone. The change is to the order in which frames apply, and the unit tests
read it deterministically. Step 3 is the first one a person can see.

## Step 2 - built (2026-11-20): every group gets a dated name

Step 3 takes the server's copy away, and a group whose name no frame ever dated would then have no
name the members agree on. So every group gets one, by a **silent `groupNamed` statement**: `{ name }`
in a system frame carrying a `messageId` and a signed `sentAt`, sent `DELIVERY.mutation` (no push,
kept in the group's log for the replay). An older build acknowledges the unknown event and ignores
it.

- **Silent while it only dates; a notice as soon as it CHANGES the name shown** (#3888 re-review,
  decision taken). Any member can send a statement or an answer - an answer with a `renameAt` just
  under its own server time - and every statement-dated device takes it. Silent, that was a forged
  rename nobody could see, and the answer's rank (A3) made it stick. So a statement or an answer that
  CHANGES THE NAME SHOWN draws the rename notice, naming the frame's MLS sender, live and replayed
  alike (`nameChangeNoticeDue`, `visibleNoticeContent('groupRenamed')`, under the frame's id). Honest
  changes are rare - a crossing, a heal - so the notice costs little. **The one exception is a newly
  invited member's PLACEHOLDER** (owner, 2026-11-20; narrowed by the lead under that intent after
  the round-4 review): an UNDATED, NON-EMPTY name that is a raw id (`isRawId`) or the group's own id,
  which the Welcome and the push write. No member chose it; that device is learning the name. An
  undated LIST name and an EMPTY one are not exempt: a dated-only rule let a member state a new name
  over every still-undated row during the rollout, and name an unnamed group - which stays undated
  for ever - at any time, both silently. The honest rollout draws nothing anyway: a restatement does
  not change the name shown.

- **A statement ranks below every rename** (`groupNameSupersedes`). Ordered by date alone, a member
  restating the name it holds put the old name back over a rename accepted a second before its own
  frame - for every member, with no notice to say so, and with no heal. A statement dates a name and
  never renames, so any `groupRenamed` frame beats it whatever the dates; between two statements the
  later server time wins and a tie goes to the larger name. The rank keeps the order total, so the
  outcome does not depend on reading order. An ANSWER (below) ranks between the two: it beats every
  plain statement whatever the dates, and answers are ordered by the date of the rename each restates
  (`renameAt`), then by name (#3888 re-review, A3) - ordered by sending time, an answer reflecting an
  older rename sent late put a stale name back on every member a statement dated. It carries no more
  trust than a rename: `renameAt` is refused unless it lies at or before the answer's own server time
  (`unbounded-rename-time`), and any member may send a rename outright. The rank is stored beside the
  date (`NameRank`, read by one rule, `nameRankFields`: `nameFromStatement`, `nameRenameAt` for an
  answer, `nameRenamedBy` - the rename's MLS-authenticated sender - for a rename; local SQLite v22
  columns `name_from_statement`, `name_rename_at`, `name_renamed_by`; IndexedDB keeps the fields) and
  travels in the join push (`groupName.statement`, `.renameAt`, `.by`). An absent rank is a rename's:
  a step-1 inviter dated names from renames only.
- **A pending rename is never superseded by a statement** (`pendingRenameVerdict`). A row a
  statement dated answers `resend`: the re-sent rename outranks the statement on every device. Read
  as "a later name", a member's restatement of the base - the rollout itself - cancelled this
  device's unanswered rename without a word (#3888 review, B1).
- **Read, live and replayed, by one rule** (`applyNameStatement`): the rename frame's bound on the
  signed `sentAt`, then written only when it supersedes. A statement that loses to a rename-dated name
  of ANOTHER text is a SPLIT: the stating device never read that rename (a stale list, a missed
  frame, a crossing). It is counted once per conversation and name at INFO on both paths
  (`reportOutrankedStatement`, its length and never its text).
- **The answer heals the split** (`statementAnswerDue`, `answerOutrankedStatement`,
  `settleOwedAnswer`). A device whose row holds a name dated by a rename made BY ITS OWN USER answers
  a plain statement of another name with ONE silent statement of its name, marked
  `answers: <statement id>` and carrying `renameAt`, the rename's date. It outranks every plain
  statement, so every device holding a statement-dated name converges on it; a device holding a
  rename-dated name keeps its own.
  - **Only the rename's author answers** (#3888 re-review, A2). Every rename-dated device answering
    cost one frame per member device for one straggler - about 300 in a 150-member group - each taking
    a slot in the group's capped log and evicting real messages. The author is the rename frame's
    sender, stored beside the name (`nameRenamedBy`), so the answers are bounded by ONE user's
    devices. A device that reads an answer saying exactly what it owes (same name, same `renameAt`)
    settles its own unsent (`answerReadSettlesOwn`, live and replayed). An author no longer in the
    group answers nothing: that residual is counted at INFO (`reportOutrankedStatement`) and accepted.
  - **A rename dated before the author was stored learns it from its notice** (#3888 re-review,
    decision taken; `backfillRenameAuthor`). Every group step 1 dated is such a row - the very case
    the answer exists for. Before an outranked statement is weighed, a rename-dated row with no
    `nameRenamedBy` reads this device's own stored notice of that rename: a `groupRenamed` notice
    naming the row's name, dated by the server at exactly `nameAt`, whose `actor` is the author
    (`renameAuthorFromNotices`). It decrypts ONLY the window that can hold it,
    `[nameAt - 24 h, nameAt + 24 h]` (the notice row is dated by its frame's `sentAt`, bounded by the
    server time either way; `getMessagesSince` with its `until`), so a conversation of any size costs
    the same two days; a search that finds nothing is noted in memory per (conversation, `nameAt`)
    and not repeated by a later statement - so a notice that arrives LATER (a history bundle filling
    the window) is read only after a restart clears the memo, at the next outranked statement. It
    runs there, not in the store migration, because notice rows are sealed under the device key the
    migration does not hold; once found it is stored. **What
    stays uncovered**, logged at INFO and left empty: a rename whose notice this device never wrote
    (it joined after the rename and was handed the name by a step-1 push), whose notice was collected
    by the retention window, or whose notice predates the notice's `actor`. Those rows answer nothing
    until the next rename.
  - **A notice relayed by a peer in a history bundle carries a CLAIMED actor**, and the backfill
    trusts it as it trusts a notice this device drew. The worst case is the same as below: a wrong
    author answers when it should not (a redundant answer of the name it holds) or a right one
    stays silent (a missing answer - the residual counted above). It never changes a name.
  - **The `by` a join push relays is the inviter's word, unverified.** A newcomer stores it as its
    row's author. The worst case is bounded: a newcomer told that ITS user made the rename answers
    when it should not - a redundant answer, of the name it holds, which the read-side dedupe and the
    answer's own rank make harmless; one told another user's id answers nothing it would have.
  - **Owed, never scheduled** (#3888 re-review, A1). The debt is written on the row
    (`nameSync.answer = {to}`) and saved before anything is sent; the frame minted for it is written
    too, before its send. Only a send settles it (`ownAnswerOutcome`): no answer or a send not made
    keeps the frame, re-sent as the SAME frame; a clock refusal drops the frame and keeps the debt; an
    eviction or a deleted group settles it. It is sent by the drain that follows the statement and, if
    a restart, a sign-out or a lost tab comes first, by the next connection's sweep - one function,
    under the statement's rules (drained group, receivers' bound by the sweep's server clock). A later
    rename by anyone else makes it void: that rename reached the members it was for. A duplicate
    answer is harmless; a lost one left a two-member group split for good.
  - **It terminates by construction:** an answer is never answered, a statement-dated device never
    answers, and a device owes at most ONE answer at a time (one heals every plain statement, past and
    future, since it outranks them all); a settled one keeps the id it answered, so a re-delivery adds
    nothing. Plain statements are finite (a creation, one restatement), so the answers are too.
  - Two renames' authors that disagree both answer; the statement holders take the answer of the
    NEWER rename whatever order they read them in. The rename holders' own split is a rename-level
    one, older than this step, closed only by a later rename. The archive replay counts and dedupes
    but never answers: an answer is owed where the statement was read live.
- **At creation** (`createNewGroup`, `stateCreatedGroupName`): a named group sends its statement right
  after its row is written, in the first epoch. The creation does NOT wait for it (#3888 review, S2):
  the outcome is written on the row when it comes. An invitee admitted after it lands is handed the
  name dated by the join push; one whose Add crossed it reads it live, or restates the very same name
  at its own first sweep. A statement that fails never fails the creation.
- **Once for each existing group** (`stateGroupNameOnce`, in the connection sweep after the label
  repair, `NameSyncSettler.state`). Any member device of this build may be the one: the first to sweep
  the group after the update. Concurrent ones settle by the tie rule. `nameStatementDue` decides from
  the row alone:
  - only a group row that is `active` and undated;
  - only a name the row and the server's list AGREE on. A raw id, an empty name or a placeholder never
    becomes the members' word;
  - not while a rename of this device's own is `pending` or owes its server copy. Their settlement
    compares the row's date with the base, so a statement would stop the re-send. An `unconfirmed`
    frame does not block: if it landed, its relayed copy is a rename and outranks the statement;
  - only once the link has drained the group (`isGroupDrained`), so a rename among what arrived
    dates the row first. An undrained group is CHAINED on its first drain (`whenGroupDrained`, one
    chain per group), never skipped to the next sweep;
  - only within the receivers' bound, as the server's clock read ONCE for the whole sweep proves it
    (`SweepClock`, `sweepServerNow`, from the group row read's `Date`, with the rename re-send's
    `RENAME_RESEND_MARGIN_MS`); a chained statement reads its own. A device whose clock is outside the
    bound states nothing, and says so once per sweep.
- **"Once" is stored state, never a clock.** A row a frame dated is never stated again: the date and
  its rank are persisted with the name, and a restart reads them back. The send's outcome is a type
  (`NameStatementOutcome`, from `sendNameStatement`, classified at the throw) and is written to the row
  by `ownNameStatementOutcome`:
  - **no answer**: recorded as `nameSync.statement` and re-sent as the SAME frame (its id and signed
    `sentAt`) by the next sweep. That is one statement, however many copies. If the record's `sentAt`
    has left the bound, a fresh statement replaces it;
  - **answered with no server time**: recorded `answered`. The members dated it and this device cannot,
    so it never states it again;
  - **refused**: the record is dropped. Either nothing was posted or no member takes it, and a later
    sweep may state the name afresh.
- **The accepted cost, unchanged from step 1:** an older build's rename made through the server's list
  alone does not move a dated name. Once every group is dated, that covers every group. The minimum
  version for step 3 is this build (owner, 2026-11-17).
- **A step-1 newcomer mis-ranks a statement.** An inviter of this build relays a statement-dated name
  with `statement: true`; a step-1 (1.7.1) device ignores the field and stores the date with no rank,
  as it stores every date. While it runs 1.7.1 nothing differs: 1.7.1 orders by date alone and
  ignores `groupNamed`. Once it updates, that row reads as RENAME-dated with no author: a later
  statement no longer moves it, and it never answers, so its split stays until the next rename. That
  is the measured residual (`reportOutrankedStatement`).
- **A downgrade to 1.7.1** keeps the store (SQLite at v22: 1.7.1 runs no branch above 21) and
  writes rows without the three rank columns (its `INSERT OR REPLACE` names none of them, so they go
  NULL on every save). On the next update:
  - every statement- or answer-dated name it saved comes back RENAME-ranked with NO AUTHOR, with the
    effect above; a rename's author is lost the same way. Such a row tries the notice backfill again
    the next time a statement is outranked, so an author whose notice is still stored comes back;
  - the `nameSync.statement` and `nameSync.answer` records are dropped by 1.7.1's parser on its next
    write: an unanswered statement is minted afresh, and an OWED ANSWER IS LOST - the one residual of
    A1, and only across a downgrade.
- **The rank columns are added on every open, not only under v22** (`conversationNameRankStatements`,
  guarded by column name). An earlier head of #3888 stamped a store 22 with only `name_from_statement`;
  that store skipped the v22 branch and every `saveConversation`, which names all three, failed.
  Guarded by `sqliteConversationColumns.test.ts`.

Readings owed: none on a phone. A statement that only dates is silent, and its order is read deterministically by the
unit tests (`groupName.test.ts`, `systemMessageHandler.groupName.test.ts`,
`serverGroupConversation.nameSync.test.ts`, where the restart goes through the real SQLite store,
`historySystemEvents.bundleAuthorship.test.ts`, `groupCreation.unnamed.test.ts`).

## Step 3, part 1 - built (2026-11-21): a group invite link carries the name in its `#fragment`

The smallest part of step 3 that ships alone: no client is refused, no column changes, and the
server's API still answers the name for the builds that need it. Principle 1 of
[Nos principes](../../principes.md): a link unfurler (the servers of whatever app the link is pasted
into) no longer learns what a group is called.

- **The sharer's device writes the name into the link** (`ChatGroupPanel.generateShareLink`,
  `withInviteNameFragment` in `frontend/src/lib/mls/groupInviteName.ts`):
  `https://canari.emse.fr/g/join/<token>#name=<form-encoded name>`. No browser, WebView or unfurler
  sends a fragment in a request, and the `Referer` of the join page is `strict-origin`.
- **Only a name the members dated is handed out** (`inviteLinkName`): the row's name when `nameAt`
  is set (steps 1 and 2 date every named group). An undated row may hold a placeholder, so its link
  carries no name, and its card reads the server's (legacy, below) or says "a group".
- **The cards read the fragment** (`readInviteNameFragment`, `inviteCardName`): the join page
  `/g/join/<token>` and the in-chat card of a pasted link (`canariLinkPreview.ts`). A link with no
  fragment reads the server's `groupName` - the legacy branch, logged at `[LEGACY]` with its shape
  (`no-fragment` or `empty`, and whether the server named it), never the name.
- **The name survives a sign-in.** A signed-out reader is sent to `/login?returnTo=<path + fragment>`
  by a client-side navigation, and the sign-in keeps `returnTo` on the device (`setOidcEntry`). The
  fragment then sits, percent-encoded, in the QUERY of `/login`: a reload of that page sends it to
  nginx, whose access log redacts the query - so a server can receive it there, and never stores it.
  Two lines that printed `returnTo` print `+fragment` instead (`pathWithoutFragment`,
  `logSanitize.ts`), and so does the in-chat card's failure line; the exported in-app log redacts a
  path's fragment for every other line (`FRAGMENT_RE`, `appLogRedact.ts`).
- **The Open Graph head of `/g/join/<token>` names no group** (`serverSeo.ts`): no enrichment, so the
  generic "Rejoindre un groupe" title of `resolveSeoForPath`, the site image, and no request to
  chat-delivery. The group's avatar is not shown either: a generic invitation shows nothing of the
  group (reversible; the decision said generic). The session-free
  `GET internal/group-invites/:token` it called is deleted, with the SSR's `DELIVERY_SERVICE_URL`.
- **The fragment is untrusted input.** Any holder of a token - not only a member - can forge the
  name a link carries. The card strips the controls, bidi overrides and zero-width characters a name
  must not hold (`stripInvisible`, the rule nicknames use) and shows at most 100 code points
  (`INVITE_NAME_MAX_CODE_POINTS`, a cut is logged without the name). The card shows what the link
  says; the conversation, once joined, shows the members' dated name.
- **What stays for the next part:** `GET mls/group-invites/:token` still answers `groupName`, for
  builds older than this one (their card reads it) and for links they minted (no fragment). It stops
  naming the group with the rest of step 3, behind the floor; a link minted before this build then
  shows "a group" until it is re-shared. Community invites (`/c/join`) follow with step 5.

Readings owed: the web rig (share a named group's link, open it signed out in another context: the
card names the group after the sign-in; paste it in a chat: the card names it; the page source of
`/g/join/<token>` names nothing), and both phones (the link copied on the phone, opened on the other
phone through the app link: the card names the group).

## Step 3, part 2 - built (2026-12-01): this build never tells the server a group's name

The owner's order of 2026-12-01: build now, ship in `1.8.6`. The floor is already `1.8.3` on both
estates ([legacy-compatibility](../legacy-compatibility.md)), past the `1.7.2` the owner set for step 3,
so every build still served dates its names by the members' frames (steps 1 and 2). This part changes
the CLIENT only; the server keeps accepting and serving a name an older build sends, until slice C.

- **Creation sends no name** (`createGroup`, `groupCreation.ts`: `createRemoteGroup(null, true)`). The
  members learn it from the silent statement sent right after the row is written
  (`stateCreatedGroupName`, step 2), a newcomer from the join push or the register answer. A DM still
  sends its canonical `self::peer` key: that is an id pair, not a name anyone chose.
- **The creation's statement is recorded BEFORE the row's first save** (review of #4369): the
  statement is minted first and the row is written already holding it as `nameSync.statement`, so a
  creation whose statement was never answered (the app killed, the socket down) is re-sent by the
  next connection's sweep. `nameStatementDue` reads that record before the server's list: a recorded
  own statement whose name is the row's name is re-sent (or done, once answered) whatever the list
  says - the list names nothing for a group this build created, and read first it made the sweep
  call the group unnamed and drop the statement for good. A clock refusal keeps the record, so the
  sweep mints again with a sound clock; an eviction or a deleted group drops it.
- **A newcomer takes the dated name from the register answer too** (`systemMessageHandler.ts`), with
  the join push's bound and rule (`boundedRestatedGroupName`, taken only onto an undated row): a
  device admitted through the register's sealed history bundle saw no join push, and with no name on
  the server it had no other way to learn it before the next rename.
- **A rename is the frame alone** (`renameGroupAndBroadcast`, `groupActions.ts`). The server's copy is
  no longer written, so the whole `serverCopy` debt is gone: `OwedServerCopy`, its compare-and-set
  settlement in `settleNameSync`, the `serverCopyOwed` result, and the client's
  `renameGroup` (`PATCH mls/groups/:groupId`) with it. A pending frame that came back, or a re-send
  that was delivered, owes nothing more. A row an older build saved with `nameSync.serverCopy` drops
  that half on read (`parseNameSync`, `[LEGACY]` once per process at INFO), and its next save removes it.
- **The server's list relabels only a PLACEHOLDER** (`repairGroupLabel`, `serverGroupConversation.ts`).
  No build above the floor writes the list any more, so it is the name an older build last wrote, and
  goes stale at the first rename made since. A dated name was already the members' word; now an
  UNDATED name a member chose (this device's own rename answered with no server time, a statement the
  server took without one) is kept too, and the disagreement is said once per name, by length. Only
  an empty row name or a raw id is replaced. Decision taken here (reversible): the stale list wrongly
  overriding a real name is now the likelier error than a real name the list could have corrected.
  **The residual, accepted:** a row an older build labelled by a push's SENDER (below) and never
  swept since is no longer repaired; every connection's sweep has repaired such rows for months, so
  only one created between an older build's last sweep and its update to this one can remain.
- **A group push placeholder is labelled by its id, never the sender's name**
  (`placeholderIdentityForPushEntry`, `fcmCache.ts`). An unnamed group's push already carried no
  name, and from slice C no group push does: a row labelled by the sender sat in the list as that
  person's DM (the 2026-09-08 defect), and it is no placeholder the label repair can recognise. The
  id is (`isRawId`), so the list draws the group by its members' first names until the join push or a
  frame names it.
- **Accepted meanwhile**, and recorded with its removal condition in
  [legacy-compatibility](../legacy-compatibility.md#removed-with-sealed-names-slice-c---the-server-accepting-and-serving-a-groups-name-2026-12-01-removed-2026-12-06),
  each until the device updates (a `1.8.6` device is covered by slice B, below):
  - a NEW named group has no name on the server, so a killed app's notification on a build below
    `1.8.6` titles it by the members' first names, never its name;
  - a group renamed by a `1.8.6` device keeps its OLD name in the server's list and push, so a build
    below `1.8.6` titles its notification, and an older build's list, by that old name;
  - the join-request push composes its text from the server's name, so for a group this build
    created it ends in "la conversation" on every build, until slice C composes it on the device;
  - a `1.8.3`-`1.8.5` newcomer admitted through the register answer learns no name from it (only
    `1.8.6` reads the name there) and shows the group by its members until the next rename.

Tests: `groupName.test.ts` (the legacy half dropped, said once), `serverGroupConversation.nameSync.test.ts`
(nothing owed to the server; the stale list relabels no chosen name, a placeholder still),
`actions.discovery.test.ts` (an undated chosen name kept and said once; a placeholder relabelled),
`visibleNotices.test.ts` (a delivered rename is the frame alone), `useConversations.ownNotice.svelte.test.ts`,
`fcmCache.test.ts` (the placeholder by id), `groupCreation.unnamed.test.ts` (a named group sends no name;
the statement is on the row at its first save), `systemMessageHandler.nickname.test.ts` (the register
answer names the group, never over a dated name).

## Slice B - built (2026-12-01): the dead-app push names a group from the DEVICE

A and B merge together (review of #4369): without B, a killed app's notification for a group this
build created would carry no name on any build.

- **The WebView mirrors the name each group row shows** (`groupNameMirror.ts`, an `$effect` in
  `ChatBackgroundService.svelte`): `heldGroupNames` keeps every group row (a row with no
  `conversationType` is one, as every other reader takes it) with a name of its own (an empty name
  and a raw-id placeholder are left out), and `mirrorGroupNames` restates the WHOLE set to
  `store_group_names` whenever it changes - one write in flight, a failed one kept owed, hiding the
  app flushes. The effect reads a TEXT key (the account and its names), so a message that changes no
  name never re-runs it. **Each write is tagged with the account the rows belong to**, read with them
  in the same derivation, never the account signed in when the write runs: a set read during an
  account switch is never written under the next account, and that account's sign-out removes it
  (review of #4369). **The sign-out retires the account first** (`forgetGroupNameMirror`, synchronously,
  before its removal): it runs while the session still reads as signed in, and a row change in that
  window writes nothing for that account until a new session of it opens the mirror again
  (`openGroupNameMirror`, once per signed-in session). A missing cache key is a typed answer
  (`GroupNamesStored`, `noKey`), never read out of an error's text: the set stays owed and the line is
  said on the transition only, as Rust's `KeyPresence`. The sign-out removes it
  (`forget_group_names`, from `stores/user.ts` and `sessionAuth.ts`), as does an account deletion
  (`remove_account_push_and_name_files`) and the iOS wipe (`wipe_group_names`).
- **The copy** (`commands/group_names.rs`) is **SEALED AT REST, exactly as the push cache**
  (`native_cache`, its own purpose `GroupNames`, under the install's native cache key): principle 1,
  and the file sits beside the push cache in a directory a background process reads. The file is
  `{"userId", "groups": <base64 of the sealed {"userId", "groups": {id: name}}>}`: the owner in the
  clear lets the sign-out and the account deletion prove whose copy it is with no key, and the owner
  inside the seal is the one a reader compares, so a sealed set moved under another owner opens to
  nothing. The app writes it with `app_cache_key`, in an ASYNC command whose key read and writes run
  in `spawn_blocking` (as `with_app_mirror`): iOS runs a sync command inline on the main thread, and
  the key read goes through the keystore plugin. The three native readers hand the key they already
  read for the push cache (`NativeCacheKey.retrieve`, `retrieveNativeCacheKey`,
  `CanariRetrieveNativeCacheKey`), read ONCE per push for the cache row and the title alike, to the
  rule, a new last argument of `nativeUnnamedGroupTitle` and
  `canari_native_unnamed_group_title`. With no key (the iOS Keychain before the first unlock, where
  the push cache is unreadable too) nothing is written and nothing sealed is read
  (`group-names-no-key`), never anything in the clear. Written through a temporary file renamed over
  the old one, in the data directory and on iOS in the
  App Group (`mirror_dirs`); capped at 5000 groups and 200 characters a name; a mirror stem of the
  backup exclusion (`backup_exclusion.rs`, `ShareCapture.swift`). A copy naming another account is
  never read (`group-names-other-account`).
- **ONE Rust rule titles every group push** (`unnamed_group_title_from_json`,
  `mobile/unnamed_group_label.rs`, behind `nativeUnnamedGroupTitle` and
  `canari_native_unnamed_group_title`, names kept, the cache key added): the device's copy
  (`"source": "sealed"`, read even when the message could not be opened), else the members' first
  names (`"source": "members"`; an empty members array means no tree, `no-tree`, an ordinary state),
  with `nameReason` on every answer with no label.
- **The three native call sites ask it for EVERY group push** (`isGroup`), no longer only when the
  push's `groupName` is empty - the discriminator the #4188 review named: once the server knows no
  name, "empty" no longer means "unnamed". Each (`groupTitle` in `CanariFirebaseMessagingService.kt`
  and `canari_NSE/NotificationService.swift`, `CanariGroupTitle` in `canari_push.mm`) takes the
  device's name first, then a name the push still carries (logged `[LEGACY]` ONCE per process per
  group, until slice C - a line per push is one its reader learns to skip), then the members' label,
  then the generic word.
- **The creation's statement has ONE send** (`claimNameStatementSend`, `groupName.ts`): claimed
  before the row holding the record is written, released once its outcome is on the row (one `try`
  from the claim to the hand-off, so any throw releases it); a connection sweep reading the record in
  that gap leaves it, rather than sending the same `messageId` again. The sweep claims AFTER its
  clock read and drain, then reads the row again and acts only on a verdict of the same kind and the
  same frame: a creation answered and released during that await is not sent twice.
- **A legacy `serverCopy` is dropped from EVERY row that held it** (`takeLegacyServerCopyRows`,
  saved once at the end of the discovery sweep in `actions.ts`), a group this account left included,
  which the per-group pass never visits: the `[LEGACY]` line goes quiet after one start.

Tests: `group_names.rs` and `unnamed_group_label.rs` (`the_device_copy_of_the_name_comes_first`),
`groupNameMirror.test.ts`, `messageNotificationShape.test.ts` (every group push asks; the order of the
three sources in all three natives, the cache key handed by all three, the `[LEGACY]` line once per
group), `nativeCacheSeal.test.ts` (the stem), `group_names.rs`
(`the_names_are_sealed_and_bound_to_their_owner`, no key and another key read nothing),
`serverGroupConversation.nameSync.test.ts` (a sweep in the gap leaves the creation's send).
**Unverified:** Swift and Objective-C compile only on the release runner (the edits mirror the
existing calls and the existing `retrieveNativeCacheKey` / `CanariRetrieveNativeCacheKey` pattern;
the FFI gains one argument, changed in both headers); Kotlin and the Android JNI compile in CI only
(no NDK on the workstation). **Readings owed on the Mi 9T AND the iPhone** (the first alpha carrying A and
B): a killed app's notification for a NEW named group shows its name; after a rename made on a
`1.8.6` device, a killed app's notification shows the NEW name.

## Slice C - built (2026-12-06): the server knows no group's name

Gated on the floor `1.8.6` on both estates (read 2026-12-06,
[legacy-compatibility](../legacy-compatibility.md#the-floor-rule-raised-when-both-stores-serve-the-latest-update-owner-2026-10-24))
and the device-held name copy (slice B, shipped in `1.8.6`): every build the floor admits already
sends no name, no rename, and titles a group push from its own copy. Principle 1 of
[Nos principes](../../principes.md): from this slice no group name reaches the server from a client
or leaves it toward a client, Google or Apple.

- **Creation refuses a name** (`POST mls/groups`, `creationStatesAGroupName` in
  `apps/chat-delivery-service/src/utils/sealed-group-name.ts`): any `name` on a group (`isGroup`
  absent or true) or a self conversation is refused 400 `GROUP_NAME_REFUSED` before anything is
  written, and its text is never read or printed. A DM keeps its canonical `self::peer` key, an id
  pair the 1:1 lookup reads. The client declares the code typed elsewhere (`refusalCodes.ts`): this
  build never sends one, so a refusal is a bug of ours, logged and never worded.
- **The rename route is gone** (`PATCH mls/groups/:groupId`); a call now meets Nest's 404.
- **ONE rule serves the column** (`servedConversationName`): the EMPTY STRING for every group, a
  DM's key otherwise - used by the list (`getUserGroups`) and the group row (`getGroup`). Empty,
  never `null` (review of slice C): the builds the floor still admits (`1.8.6` to `1.9.0-alpha.6`)
  label a joined group `str(name) ?? senderNorm`, so a `null` named it after its SENDER (the
  2026-09-08 defect) and a re-Welcome wrote that id over a dated name; `''` survives the `??`, and
  such a build draws the group by its members. The invite preview
  has no `groupName` field; the message push no longer selects the column and sends `groupName: ''`
  (the key stays: the native readers of every build since `1.8.6` read it as their last resort); the
  join-request push carries no `contentArg` and its fallback text says "la conversation".
- **The device names the join-request push** (`chat_join_ask`): the three native composers
  (`heldGroupName` in `CanariFirebaseMessagingService.kt` and `canari_NSE/NotificationService.swift`,
  `CanariHeldGroupName` in `canari_push.mm`) ask the one Rust rule (`unnamed_group_title_from_json`)
  with no members, and take only its `"source": "sealed"` answer - the name `group_names.json` holds
  for the push's `groupId`; then a `contentArg` a server before slice C still carries; then the fixed
  phrase. Each reason there is none is said, under `[JOIN_ASK]`.
- **A push that declares no kind is a group when the device holds its name** (2026-12-08, backlog
  p2 "a renamed group's push is titled with the sender's name"): the server sends `groupName: ''`
  and, when it could not read the group row, no `isGroup`; the name rule (`declared ?: name nonempty
  && name != sender`) then read the group as a direct message and the banner took the SENDER's name.
  The three composers now ask the device first when `isGroup` is absent (`heldGroupName` with the
  `[GROUP_KIND]` tag), and a held sealed name makes the kind a group (`ConversationShape.resolveDeclared`,
  twins `kindIsGroup` in the extension and `canari_push.mm`); the held name is also the title. Neither
  declared nor held is said at warn on every platform under `[GROUP_KIND]`, and the banner then
  keeps the DM title: nothing says it is a group. The server cannot classify it itself: a uuid names
  every MLS conversation, DM or group (`isGroupUuid`), so a missing or unreadable row leaves the kind
  unknowable there, and the server already warns. **The case with `isGroup` present** (the server always sends it when the row is read): with no held
  name the title is the members' label, and for a group whose only other member is the sender that
  label IS the sender's name. It is kept on purpose: it is the very label the app list draws for an
  unnamed group, and the banner and the list draw a conversation the same way. THE cause candidate
  for the 2026-12-03 reading is therefore upstream: the native copy (`group_names.json`) is written
  only by the WebView (`store_group_names`), so a group named or renamed while the app is closed has
  no copy or a stale one. Closing it needs the native push decrypt (Rust, in the MLS decrypt path,
  under the engine lock) to read a name-statement frame and write the sealed copy: plaintext it
  already holds and no key handling, but it is MLS-engine code, so it is its own reviewed entry and
  is NOT built here. Not reproduced.
  Tests: `ConversationShapeTest` (JVM, mutation proven),
  `messageNotificationShape.test.ts` (the three sources). **Not covered:** a rename made while the app
  was closed leaves the mirror stale until the app opens (the native path applies no rename frame).
- **The client's legacy readers of the server's name go:**
  - the invite card reads the fragment alone (`inviteCardName`), so a link with none names no group;
  - `repairGroupLabel` and its once-per-name disagreement line are deleted: the list relabels no
    row, a placeholder included - drawn by its members until a frame, the join push or the register
    answer names it;
  - a group row discovery creates is labelled by its id, never the list's name;
  - the Welcome (`upsertConversation`, `setupMessageHandler.ts`) reads the server's `name` only as a
    DM's key: a group row it already has keeps its name (a re-Welcome no longer overwrote a dated
    name with the server's - or, with no server name, the SENDER's id), and a new one is labelled by
    its id;
  - `nameStatementDue` reads the row alone: only this device's own recorded statement is sent. The
    step-2 RESTATEMENT of an undated group, which needed the list to tell a chosen name from a
    placeholder, is over (decision taken here, reversible). One member device per group sufficed,
    and any device on `1.7.2` or later ran it at its first sweep; a device dormant on an older build
    updates straight to this one and restates nothing - never measured (frames are opaque to the
    server). An undated name this device never stated is `no-statement`.
- **Accepted**, recorded with removal conditions in
  [legacy-compatibility](../legacy-compatibility.md#removed-with-sealed-names-slice-c---the-server-accepting-and-serving-a-groups-name-2026-12-01-removed-2026-12-06):
  a link minted before `1.7.3` shows "a group" until re-shared; a group no device restated keeps an
  undated name on each device and hands none to a newcomer until its next rename; a row a build up
  to `1.8.5` labelled by a push's SENDER (no placeholder, never relabelled since step 3) keeps that
  label on a device updating straight from such a build, until the group's next rename; on a build
  the floor still admits (`1.8.6` to `1.9.0-alpha.6`), a re-Welcome into a group whose row holds a
  dated name blanks it (`''`, drawn by the members) until its next rename - the floor at this
  build ends it; the native title
  branches that read a push's `groupName` serve only an estate without slice C, and go once both
  estates serve it ([the dated entry](../legacy-compatibility.md#removal-once-minclientversion-passes-the-stable-carrying-sealed-names-slice-c---a-group-push-title-from-a-groupname-the-push-carries-2026-12-06-dated-2027-01-15)).
- **What remains at rest:** `dm_groups.name` still holds what builds up to `1.8.5` wrote, served to
  nobody. Slice D nulls it ([below](#slice-d---built-2026-12-07-the-held-migration-that-nulls-the-names-at-rest)).

Tests: `sealed-group-name.spec.ts` (the refusal, the DM key, no rename route, the preview, the push),
`groups.controller.get-group.spec.ts` and `members.controller.user-groups.spec.ts` (no group name,
a DM's key), `join-ask-announce.push.spec.ts` (no name, no `contentArg`), `canariLinkPreview.groupInvite.test.ts`
(the card ignores a server name), `groupInviteName.test.ts`, `groupName.test.ts` and
`serverGroupConversation.nameSync.test.ts` (only an own statement is sent; the list relabels nothing),
`actions.discovery.test.ts` (no label from the list, a new row by its id), `setupMessageHandler.test.ts`
(a re-Welcome keeps the row's name, a new group row by its id), `messageNotificationShape.test.ts`
(the three join-request composers ask the device first). Each was proven by a mutation that restored
the old read. **Unverified:** Swift and Objective-C compile only on the release runner, Kotlin in CI.
**Readings owed** (the first alpha carrying slice C, on dev, the Mi 9T AND the iPhone): a killed app's
join-request notification names the group; `GET /api/mls/users/:id/groups` answers `name: ""` for
every group (web rig); a group created and renamed on a phone keeps its name on the other members'
devices.


## Slice D - built (2026-12-07): the HELD migration that nulls the names at rest

Migration `apps/chat-delivery-service/src/migrations/064_null_the_group_names_at_rest.sql`, carrying
`-- canari:hold-for-owner`: it overwrites data it cannot give back, so it waits for its approval line
in `infrastructure/migration-approvals.txt` (merged separately, by the owner or by the lead under the
2026-11-03 delegation, after an adversarial review and a pass on dev).

**TIMING (met).** It had to ship ONE STABLE AFTER slice C: a release before slice C (`1.8.7`) serves
the stored name as is and its clients label a Welcome `name ?? senderId`, so a NULL served by that
code - in the deploy window, or after a rollback - would make a device overwrite a dated name with a
sender id. Production has run `1.10.0` since 2026-12-10 and `v1.9.2` onwards already serve `''` for
every group through `servedConversationName`, so the window is closed and the rollback target is safe.
**DONE (2026-12-14): the read-only production measure found `would_null=0` - 85 group names already nulled on production, 293 on dev - so nothing is left to null and the entry is closed.** **Numbering:** built as 063, renumbered 064 when main took
`063_device_group_membership_skipped_reason.sql`; the baseline
(`apps/chat-delivery-service/src/baseline/baseline.sql`) replaces 001-063, so 064 is an ordinary
migration run after it.

**What it deliberately costs (principle 1 over principle 2, by design).** The server cannot prove that
a given group has a sealed name: the sealed copy lives in MLS frames and in each device's
`group_names.json`, neither of which the server can read. So a group that was named only before
`1.8.6` (before names were sealed) and whose devices ALL lost `group_names.json` loses its last
copy of the name when this runs. It is recoverable only from the pre-migration dump the deploy takes
right before a held file. The charter orders principle 1 (your messages are yours: no plaintext
names at rest) before principle 2 (the essential is never lost), so the migration runs anyway.

**Harness note.** The cross-client harness lookups by group name (`tools/cross-client-harness`:
`campaign-fixtures.mjs`, `mlsrow.mjs`) read the server's name column and return null for every old
group once this ships; a row that must find a group by name needs a group created after slice C
(whose name the harness sets itself) or an id.

- **An allowlist of the rows it may touch**: `"isGroup" = true AND name IS NOT NULL AND name !~
  '^[^:]+::[^:]+$'`. A DM's row holds its `self::peer` key in this column (the 1:1 lookup reads it), and a
  legacy 1:1 flagged as a group may carry the same key: a name of exactly that shape is COUNTED and
  left alone, never nulled. A chosen name that merely contains `::` is not that shape and is nulled;
  a chosen name that is exactly `x::y` is spared, the safe side - purely conservative, since from slice C an `isGroup = true` row is served `''`
  whatever it holds and no reader depends on a group row keeping its key. A self conversation is `isGroup = false` and never matched.
- **NULL, not the empty string**: the column is nullable and slice C already writes a new group with
  none (`name: undefined`), so NULL is what a fresh group holds. No reader sees the difference: every
  server reader goes through `servedConversationName`, which answers `''` for a group whatever the
  column holds (the builds the floor admits need that `''`, above), and no other service reads the
  column.
- **Counts, as NOTICE lines in the deploy log** (`[064]`): the group rows holding a name before, of
  which how many look like a key (left alone) and how many are named like `A & B` (a legacy label of
  two people, to inspect); the rows nulled; the group rows still holding a name
  after. Those last must equal the left-alone count, or the migration raises and rolls back (a
  re-run is safe). That guard catches only a name written between the UPDATE and the final count;
  a name written earlier is nulled by the UPDATE, and the timing above is what keeps old code from
  being served the NULL.
- **`down` is nothing**: the column stays; the names return only from the dump the deploy takes right
  before a held file. Idempotent: a second run nulls zero rows.
- **Owed**: nothing. The counts were read on 2026-12-14 (read-only): `would_null=0` on production (85
  already nulled) and on dev (293 already nulled).

Tests: `064_null_the_group_names_at_rest.integration.spec.ts` (against PostgreSQL, run by the
`test-chat-delivery-integration` job, its `dm_groups` built from the service baseline so a column drift fails it: a group, an empty name, a NULL, a key-shaped group, a DM, a
named DM and a self row; the notices; idempotence; no table) and
`064_null_the_group_names_at_rest.spec.ts` (the held marker and the allowlist shape; proven by a
mutation that dropped the `!~` guard).

## The native copy learns a name while the app is closed (2026-12-09)

Owner, 2026-12-09 ([decisions](../decisions/owner-decisions-of-2026-12-09.md)). Charter principles 1 and 2.
**The gap:** `group_names.json` was written only by the WebView, so a group named or renamed while the app
was dead left a missing or stale copy, and its banner fell back to the members' first names.

- **What learns.** The native push decrypt already opens the frame to title the banner and is
  READ-ONLY on MLS state. When that plaintext is a name statement (`groupRenamed {newName}`; the
  silent `groupNamed {name, answers?, renameAt?}` is exposed the same way but no native reads it, see
  Scope), `mobile/proto_fields.rs` exposes it as
  `nameStatement {event, data, sentAt}` in the decrypt answer, and the per-push title call
  (`unnamed_group_title_from_json`, one extra string and the push's server time) learns it FIRST, then
  titles from the copy it just wrote. The answer carries a `nameLesson` token (`learned`,
  `not-newer`, `refused-*`, `skipped-*`, `write-failed`) which the three natives log as
  `[GROUP_NAME_LEARN]`. No key handling, no MLS state change, no new key material: the copy is sealed
  under the cache key the call already receives.
- **One rule, written once.** `commands/group_names.rs` ports `groupName.ts` (`groupNameSupersedes`):
  rank rename 2 over answer 1 (dated by its `renameAt`) over statement 0, the later date wins, a tie
  goes to the larger name by UTF-16 code units; the server date must lie within 24 h of the signed
  `sentAt`, and an answer needs a positive `renameAt` no later than its server time. Both sides assert
  `libs/contracts/group-name-order.cases.json` (`groupNameOrder.contract.test.ts`, the Rust test
  `the_order_matches_the_shared_contract_cases`), so the two cannot drift.
- **Dates live in the copy.** The sealed inner gains `standing: {id: {at, statement, renameAt}}`. The
  WebView now restates each name WITH its standing (`heldGroupStandings`, `store_group_names`'s
  `standings`), and a restatement whose standing does not supersede the one held (a name learned
  natively while the WebView was away) is kept out: a stale restatement cannot undo a learned rename.
- **No torn file.** Every read-merge-write of the copy (`replace_group_names`, `learn_group_name`,
  `remove_group_names_of`) holds `group_names.lock` (`commands::push::lock_exclusive`) and writes by tmp
  file and rename, so the WebView and a native push never interleave.
- **Scope (2026-12-12).** A VISIBLE `groupRenamed` is learned on all three natives. The silent
  `groupNamed` answers `ok: false` / `plaintext-not-renderable` with the statement attached
  (`classify_plaintext`); **Android now reads it** (`PushDecrypt.NothingToRender.nameStatementJson`,
  taught through the same title call with no members by `learnSilentGroupName`, live and in the held-frame
  replay; the one decision "a statement, never for a declared DM" is `push/NameLesson.kt`, shared with the
  visible path and unit-tested). **iOS does not, by construction:** a silent peer frame is decrypted by neither
  the extension (alert pushes only) nor `CanariHandleBackgroundFrame` (which only dismisses the shade), so a
  group created while the iPhone's app is closed is named at the next visible rename or app open. Giving that
  handler an MLS decrypt is a design of its own, not done. The reading is the entry
  [a renamed group's push](../device-verification.md#the-mi-9t-readings-of-2026-12-13-1102-alpha2-a-new-groups-name-reaches-a-closed-phone-the-custom-tab-provider) (PASSED 2026-12-13, entry deleted).
- **Only a group learns (2026-12-09 review).** A DM peer holds the same MLS keys and can send a rename
  frame, which would retitle the banner. The server declares the kind (`isGroup`) and the three natives
  take the learning title call only when it is not `false`; the kind also rides the FFI (1 group, 0 DM,
  -1 undeclared, `declared_kind`) so `learn_group_name` refuses a declared DM itself
  (`not-a-group`). An undeclared kind still learns: undeclared is a server fault (the row could not be read), rare, and healed at the next WebView restatement, which drops any id it no longer lists.
- **One integer rule for dates.** A date (a standing's `at`/`renameAt`, a frame's `sentAt`/`renameAt`)
  is a positive safe integer on both sides (`positiveNumber`, the Rust `fract() == 0.0`), asserted by
  the `readings` of `group-name-order.cases.json`. A standing that does not read is dropped alone and
  logged: one crafted value never freezes the whole copy. The learned name keeps the same filters as
  `heldGroupNames` (no raw id, nothing equal to the group id) and the same cap (`over-cap` when the
  newcomer is the entry dropped).
- **Two iOS copies.** The app's data directory (written by the WebView and the app process) and the App
  Group container (read by the extension, also written by a learning push); `mirror_dirs` restates
  both, and each push learns in the directory its process owns. `group_names.json.tmp` is removed with
  the copy at sign-out and wipe.
- **The held-name kind probe yields to a statement** (#4642: a push declaring no kind is a group when the device
  holds its name, and is then titled by that name directly). Since the server declares no kind, that is
  every group push, and the shortcut would skip the title call that learns. So whenever a name statement
  rides the decrypted push, the three natives (`learnsName`) take the title call instead, which learns
  first and then titles from the copy it just wrote; a statement also proves the group, whatever the
  push declared.

Tests: `group_names.rs` (the order, the contract cases, a stale restatement, a learned rename, a silent
statement never over a rename), `proto_fields.rs` (a rename carries its statement),
`background.rs` (it rides the classified answer), `unnamed_group_label.rs`, `groupNameMirror.test.ts`
(the standings), `messageNotificationShape.test.ts` (the three natives hand the statement and the server
time and log the lesson). **Mutation:** making `name_supersedes` always true fails five Rust tests.
**Unverified:** Swift, Objective-C, Kotlin and the JNI shim are not compiled locally (the Android
target does not build on the authoring machine); the phone reading is owed.

## The remaining steps, in order - the slicing (2026-12-01)

Each slice is its own draft pull request, safe alone. A, B and C close step 3; D is step 4; E is
step 5.

1. **Slice A - built: the client never tells the server a group's name** (step 3 part 2, above;
   ships in `1.8.6`).
2. **Slice B - built: the dead-app push names a group from the DEVICE** (`1.8.6`, native included,
   merged with A; above). The plan as written:
   WebView mirrors every group row's dated name into a native copy (`group_names.json`, one file per
   install naming its owner, the shape of `conversation_nicknames.json`; written through a temporary
   file renamed over the old one; the App Group container on iOS). One Rust rule
   (`src-tauri/src/mobile/unnamed_group_label.rs`, renamed to the group title) answers, for a push
   that declares a group: the sealed name the copy holds, else the members' first names, else the
   generic word - and the three native call sites (`presentFrame` in
   `CanariFirebaseMessagingService.kt`, `handleMlsMessage` in `canari_NSE/NotificationService.swift`,
   `CanariHandleMlsMessage` in `canari_push.mm`) call it for EVERY group push (`isGroup`), no longer
   only when `groupName` is empty. That is the fix for the discriminator the #4188 review named: once
   the server knows no name, "`groupName` empty" no longer means "unnamed". The push's `groupName`
   stays the last resort while a server still sends it. Swift and Objective-C compile only on the
   release runner; the reading is the one already owed for unnamed groups, extended to a named one.
3. **Slice C - built (2026-12-06): the server stops knowing group names** (above; behind the floor
   `1.8.6`, the build carrying A and B). The plan as written: `POST mls/groups` refuses a `name` on a group (400, typed), keeps
   it on a DM (the `self::peer` key); `PATCH mls/groups/:groupId` goes; the group list, the group row
   and `GET mls/group-invites/:token` answer no name for a group; `MessagingService` sends
   `groupName: ''` and the join-ask push composes its text from `contentKey` alone (the device names
   the group). The client's legacy branches go with it: the invite card's server `groupName`, and the
   placeholder relabel from the list (the list names nothing any more).
4. **Slice D - built (2026-12-07): the HELD migration** ([below](#slice-d---built-2026-12-07-the-held-migration-that-nulls-the-names-at-rest)).
   Migration `063` in chat-delivery nulls `dm_groups.name` for groups, with the counts logged. Held
   because the names come back only from the pre-migration dump
   ([cicd](../cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01)). Reverting the code
   needs no schema change, but a rollback to a build before slice C would be served NULL: so it
   ships one stable after C (`1.9.1`).
5. **Slice E - step 5, the sealed community state (2 to 4 weeks)**, itself in four pull requests:
   E1 the state's format and its sealing under a key the community's key group (Graine) distributes,
   versioned by a monotone counter, written BESIDE the plaintext columns; E2 every reader of the
   social-service table above moves to the device (lists, socket events carry ids only, push titles
   composed on the device, the delete confirmation compared on the device, `by-slug` becomes by-id);
   E3 the server stops accepting the plaintext, behind the floor carrying E2; E4 the held migration
   nulling `channel_workspaces.name`, `channel_workspaces.slug` and `channels.name`, and dropping the
   slug's unique index, with a before and after count.

## Slice E1 - the design (2026-12-16, FOR REVIEW: no code is written before it is read)

E1 is additive: the plaintext columns stay and every reader keeps reading them; E2 moves the readers.
This section is the format and the sealing only. Everything below was read from the code on
2026-12-16; the file and function names are the evidence.

### 1. Reuse first: a state record IS a Graine v2 message of a one-message session

The question was whether a record can ride the machinery as it is (`canari-graine-v1` derivation,
v2 header and signature, seed distribution on the key group, repair by session id) with no new key
kind, no new rotation rule and no new proto frame. **It fits, with exactly three small exceptions,
and no proto change.**

What a record is: a Graine v2 session minted for ONE record write. A FRESH random 32-byte seed and a
fresh session id per write (`newGraineSeed`, `newGraineSessionId`), one message at `index = counter`,
sealed by `sealWithGraineV2`. Writes are rare, so a fresh seed per write needs no rotation trigger and
no "who mints version N" race: the session id namespace is the writer's own, as for every session
([channel-encryption](channel-encryption.md) 4.1). Nothing is derived from an earlier key.

What the code already gives, for free:

- **Distribution and scope.** The seed goes out as the ordinary `GraineMsg` on the key group. A
  private salon has its OWN key group whose roster is `allowedUsers` (channel-encryption 13), so a
  salon's name record, sealed under a seed distributed there, is unreadable to a community member
  outside the salon BY CRYPTOGRAPHY, not by the server's access rule. A public salon's and the
  community's record ride the community's group. Placement is `seedOutsideScope`
  (`utils/graine/frameHandler.ts`), which resolves a seed's `channelId` through the salon listing.
- **Authorship.** v2 binds the header `lp(label) || lp(channelId) || lp(sessionId) ||
  lp(minterUserId) || be32(index)` as AES-GCM additional data, signs ciphertext and header with the
  session's Ed25519 key, and the session is endorsed by the minting device's MLS credential key
  (`graineV2.ts`, channel-encryption 21). So a record names the user who wrote it and a plain member
  cannot make it appear as someone else's. See point 5.
- **Missing seed.** A device that holds the record but not the seed asks for it by session id
  (`GRAINE_REQUEST_KIND_SESSIONS`, `GraineBundleMsg.missing_session_ids`), and the existing wait on
  the key group's drain (`salonReadGate.ts`) already hides a row whose seed has not landed.
- **Purge.** `StoredGraineSession.workspaceId` is stored, so `forgetCommunityGraine` removes a
  record's seed with the community.

What does NOT fit, and the change each one costs (all on the client, none on the wire):

1. **`history_visibility = joined` would hide the current state from a newcomer.** The floor is
   computed by the SERVER from `channel_messages` dates against the member's arrival
   (`utils/graine/historyBoundary.ts`, "a session can span an arrival"), and a newcomer is never
   handed a seed minted before it arrived under `joined`. A record has no `channel_messages` row and
   is not history: it is the CURRENT state, which every member must read. So the answerer hands a
   state session at `firstIndex` 0 to any member entitled to its scope, whatever the setting, and the
   server's floor query is not asked for it. What this lets a newcomer derive: the older indexes of
   a session, which are older states of a session this design never reuses (one message per
   session), and the server serves one row per record, never the old ones.
2. **The history bundle and its 8 000-seed cap.** A state session must not enter a HISTORY bundle:
   every write would add a seed (about 330 bytes on the wire) to a bundle whose cap is 8 000 and that
   a `joined` community withholds. State sessions are excluded from `gatherCommunityHistory` and are
   obtained only by name, through the repair ask, from the session id the server's record names. The
   device keeps ONLY the record's current session: when a record's counter advances, the previous
   state seed is deleted (a deterministic local rule, no clock).
3. **The scope of a state `channelId`.** `seedOutsideScope` and the v2 header carry a `channelId`.
   A state record uses a reserved text there, `state1:community:<workspaceId>` or
   `state1:salon:<channelId>`, which the placement function parses back to the salon (to place it in
   the salon's group) or to the community. The header is unchanged, so every v2 vector and the native
   `mobile/graine.rs` stay valid. A native push never opens a record (content-free push, E2), so no
   Swift, Kotlin or JNI change; the native mirror must ignore the `state1:` prefix rather than try to
   resolve a salon for it, which is a test, not new code.

Rotation, join and departure need NO new rule: a leaver never receives a seed minted after its Remove
(it is not in the group's epoch), and a leaver already knew the old name. A new write is a fresh seed
to the current roster only. Nothing needs an admin online when somebody leaves: the next write, by
whoever is entitled, is the rotation, exactly as a seed's is lazy
([channel-encryption](channel-encryption.md) 4.1).

**Verdict: no new key kind, no wrapped key, no new frame.** A versioned key with rotation would have
been the alternative; it was rejected (table, end of section).

### 2. The records: several, each served under the rule of the plaintext it mirrors

NOT one blob: it would show a member the names of the private salons it cannot see today.

| Record | Holds | Sealed on | Served by the server to | Written by |
| --- | --- | --- | --- | --- |
| community, one per community | name, slug, photo reference | the community key group | members, as `listWorkspacesForUser` and `getWorkspaceBySlug` are | a holder of `MANAGE_WORKSPACE` |
| salon, one per salon | name | the salon's scope (a public salon: the community group; a private one: its own group) | whoever `channelIsReadableBy` allows, and for a public salon every member | a holder of `MANAGE_WORKSPACE` or `MANAGE_CHANNELS` as the plaintext rename is |
| role labels | the role names of `channel_roles` | the community key group | members | `MANAGE_WORKSPACE` |

A private salon's key group is its own since 2026-08-20, so **the server's access rule is NOT what
hides a private salon's name from other members once the record exists: the roster of the group is.**
The community key group, by contrast, is community-wide: a PUBLIC salon's name is hidden from nobody
in the community, which is what the plaintext says today.

**Community nicknames are NOT in E1, and that is a finding, not a deferral.** A nickname is edited by
the member it names and ALSO by a moderator, is dated by the server's clock for ordering, and a
member's report makes a moderator read its text on the SERVER
(`community-nicknames.service.ts`, `ReportedNickname`, `nicknameReportIsCurrentSql`). Sealing it
moves moderation, which is a product decision (principle 1 against the moderators' reach) and its own
slice. If the owner wants it in this slice, the shape would be one record per (community, user),
written by that user or by a moderator, with the author check of point 5 allowing exactly those two.

### 3. The wire and the storage (additive)

One table, `sealed_state_records`: `id` uuid, `kind` (`community`, `salon`, `roles`), `workspace_id`,
`channel_id` (null unless `salon`), `counter` integer, `session_id`, `minter_user_id`, the v2 sealed
parts (`nonce`, `ciphertext`, `signature`) and the minter's `endorsement` as bytea, `updated_at`; a
unique index on (`kind`, `workspace_id`, `channel_id`). Plaintext columns untouched. One new column on
`channel_workspaces` and `channels`: `plain_rev` integer, bumped by every plaintext write (point 6). A
purely additive migration, classified with `migration-class.mjs --write`.

- `GET` a community's records answers every record the caller may read in one call (rows served under
  each kind's rule in the table above, the same `channelIsReadableBy` function), each with its counter.
- `PUT` a record is a compare-and-set: it succeeds only when `counter = current + 1` (a first record is
  `1`), answers 409 with the current counter otherwise, refuses a caller who lacks the plaintext's
  permission, and refuses a body whose header `minterUserId` is not the caller. The server cannot
  check the signature or the seal, which it never could for a message either.
- **AAD, completely.** The header binds the label, the record's `channelId` text (so KIND, community
  and salon: `state1:salon:<id>`), the session id (the key's identity), the minter, and the index,
  which IS the counter. So a blob cannot be moved to another record, kind, community, or counter.
- **The counter** is per record, `uint32`. A device never goes backwards: it keeps the highest
  counter it has opened per record and refuses a lower one, logging at ERROR with the record id and
  both counters (never the content).
- **What a hostile server can still do.** Withhold a write, and serve an OLD but genuine record to a
  NEW device that has no memory of the counter (an older name the community really had, never an
  invented one: the AAD and the signature make a forgery impossible). It is the same class as the
  48-hour rename ordering power already accepted above. A new device is told the counter by the only
  witness that exists without a new frame: the record itself. The residual is therefore stated, not
  hidden; a seed-distribution frame carrying the counter would close it and is E2's decision if the
  owner wants it.

### 4. Who may write, and the readers' check (authorship, not deferred)

The existing frame DOES authenticate its author: the endorsement binds the session key to the minting
device's MLS credential key and the header names `minterUserId`, which a receiver already checks
against the endorsement (`graineAdmission.ts`). So a plain member cannot forge an admin's rename to
the other members: its record would carry ITS user id. What E1 adds is the permission check, and it
costs one rule: a reader accepts a record only when the minter held the permission the plaintext
write requires (`MANAGE_WORKSPACE`, or the salon permission), read from the server's role data. That
is the server's word, but the same word decides every permission in the product, so it adds no new
trust. In E1 nothing reads the records, so the check is written and tested now (a pure function) and
wired by E2. The server's own `PUT` check is the second wall.

### 5. Dual write: old clients, divergence, first records

A build before E1 writes the plaintext only, and cannot seal. The server therefore bumps `plain_rev`
on every plaintext write, and a record's sealed content names `basedOnPlainRev`, the revision it
mirrors. **Divergence = a record absent, or `basedOnPlainRev` lower than the list's `plain_rev`.** A
device holding the write permission that opens the community detects it from the list it already
fetches and HEALS: seal the plaintext as served, `PUT` at `counter + 1`. This is idempotent from
durable state (the two revisions), has no timer and no election: two admins healing at once race on
the compare-and-set, the loser gets 409, re-reads, finds the record current, and writes nothing.
Order inside one heal: PUT first, distribute the seed only if the PUT won, so a loser sends no seed
to the key group; the window where a record exists before its seed is the case the existing seed
wait and repair already handle.

Existing communities get their first record by the same rule (no record = diverged). Only holders of
the permission write, which is a handful of people, never every member's device at once; the first
admin to open the community after the deploy writes it, the rest 409 and read.

A new client that renames writes the plaintext (bumping `plain_rev`) and then runs the same heal,
so there is ONE mechanism, whoever the writer is.

### 6. Size and traffic (against the measured 199-seat key group)

- **A write:** one record is under 2 KB of plaintext for the community, about 300 bytes for a salon.
  The seed distribution is one v2 `GraineMsg` (about 330 bytes) in one MLS frame (about 170 bytes of
  framing), which the SERVER queues once per recipient device seat: at 199 seats about 100 KB of
  `queued_message` rows per write (the measured cost of any seed, channel-encryption 4.3). Writes
  are renames and photo changes, a few per community per year; a first-record heal is one write per
  record, once. A community of 30 salons heals 31 records: about 3 MB of rows once, on a 199-seat
  group, which is the single measured heavy case and is bounded by doing it per record only when
  that record diverges.
- **A join:** the newcomer reads the records (about 31 KB at 30 salons) and asks for the 31 current
  state sessions by name in one `SESSIONS` request (about 10 KB back), under one bundle page.
- **A boot:** nothing beyond the list the device already fetches; records are opened once and kept
  in the device's store, and the server may answer `If-None-Match` on the counters.

### 7. What the owner decides (a visible behaviour)

1. **An admin who has not joined a private salon sees its name today** (`viewerHasAccess: false`,
   channel-encryption 13). Once the salon's name is sealed under the salon's own group, an unjoined
   admin cannot read it. Options: show "a private salon" (recommended: consistent with principle 1,
   and the admin can still join in one click and then reads it), or keep a second, community-readable
   copy of private salon names, which defeats the purpose. Not visible in E1 (nothing reads the
   records); needed by E2.
2. **Community nicknames** are out of E1 (moderation reads their text on the server). In or later.
3. Whether a seed-distribution frame should carry the counter, to close the stale-record residual.

### 8. The choices, and the alternatives rejected

| Choice | Alternative rejected | Why |
| --- | --- | --- |
| A record is a Graine v2 one-message session | A new community "state key", minted by an admin, versioned, distributed in a new frame | no new key kind, no rotation trigger, no two-admins-mint-version-N race, no proto change; every property already tested |
| A FRESH seed per write | The writer's ordinary outbound session on a reserved scope | a reused session is rotated by 100 messages, 7 days, a join and a departure; none of that is wanted for a record, and a newcomer could not read a seed minted before it joined |
| State sessions handed at `firstIndex` 0 to entitled members, outside the history bundle | Treat a record as a channel message under the history floor | the floor is computed from `channel_messages`, and `joined` would hide the current name from every newcomer |
| One record per community, one per salon, one for role labels | One blob | a blob shows private salon names to members who cannot see them |
| A private salon's record sealed in the salon's group | Everything in the community group | the roster of that group IS the access rule; the community group is community-wide |
| The index IS the counter | A counter inside the plaintext | bound in the AAD and the signature without touching the v2 header or the native vectors |
| Compare-and-set on the server, `counter = current + 1` | Last write wins; a device clock | no clock decides; a lost race re-reads and retries from durable state |
| Heal by `plain_rev` against `basedOnPlainRev` | Every member's device seals on open; a timer | only holders of the permission write; a CAS lets one win; nothing runs on a schedule |
| PUT before the seed distribution | Distribute then PUT | a lost CAS must not cost the key group a seed |
| Reader checks the minter's permission; the frame's endorsement gives the author | A new admin signature scheme | the author is already proven; only the permission is new |
| Nicknames out of E1 | Seal them with the rest | moderators read a reported nickname on the server; a product decision |
| Lazy rotation at the next write | An admin who rotates when someone leaves | nothing may depend on an admin being online |

### 9. Tests and mutation proofs owed

- Pure format: seal and open of a record round-trip; the header is pinned by a vector (kind, id,
  counter). **Mutations:** opening under a different `channelId` (another kind or community), another
  counter or another session id fails; a record opened with the minter changed fails.
- Counter: the server's `PUT` refuses `counter` other than `current + 1` (409 with the current
  value). **Mutation:** accepting any counter fails the test. A device refuses a lower counter and
  logs it.
- Access: each kind is served under the same function as the plaintext; a non-member and, for a
  private salon, a member outside `allowedUsers`, get nothing. **Mutation:** serving every salon
  record to every member fails.
- Authorship: a record whose minter lacks the permission is refused by the reader function and by the
  `PUT`. **Mutation:** dropping the permission check fails.
- Placement: a `state1:salon:<id>` seed is placed in that salon's group and out of the others; a
  state session is excluded from the history bundle and handed at `firstIndex` 0 under `joined`.
  **Mutation:** letting the floor apply fails the `joined` newcomer test.
- Dual write: an old client's plaintext write bumps `plain_rev`; the heal writes once, two healers
  race and one gets 409 and writes nothing; no timer is involved.
- Migration: additive, classified; an integration test for the unique key.

## Decisions taken by the owner (2026-11-17)

- **What a shared invite link shows before joining** (`/g/join/<token>`, `/c/join/<token>`, and their
  Open Graph heads): **the name travels in the link's `#fragment`**, which no request ever sends to a
  server. The in-app card reads it from there, and a link unfurler, which sees only what the server
  renders, shows a generic "Invitation Canari". The server's preview stops naming the group or the
  community.
- **The minimum client version for step 3** (the server stops knowing group names): **the version
  carrying step 1 and the creation dating (step 2).** An older build reads only the server's list, and
  would show unnamed groups.

**Reading, iPhone 12, `1.7.3-alpha.3`, dev ([S20](../device-verification.md#the-iphone-readings-of-2026-11-21-173-alpha3-the-invite-link-fragment-and-a-banner-reply)):**
on the phone, `Generate link` in a group's settings produced `https://dev.canari-emse.fr/g/join/<token>#name=<name>`. Pasted into the
group, the in-chat card named the group; a link with a FORGED fragment (`#name=Forged+Fragment+Name`) made both the card and the
join page (`/g/join/<token>`, opened by tapping the card in the app) read the forged name, which proves the fragment, not the server,
is the source; the same token with no fragment still named the real group (the legacy branch, the server still answers). **Not read:**
the link opened on a SECOND phone through the app link (one bench phone; the app's entitlements claim only production hosts), the
sign-in survival of the fragment from a signed-out reader (web rig), the `[LEGACY]` log line (ring not flushed), and the old-link "a group"
rendering (it waits for the part that stops the server naming groups).

## A group joined by Welcome learns its name from the `memberAdded` frame (2026-12-13)

The creation statement (a silent `groupNamed`) is sent in the first epoch, before the other members are invited, so a member added afterwards cannot decrypt it. The inviter's join push restating the name is addressed and reaches only an online device, and a closed Android app drops every silent push undecrypted (a server cannot tell a statement from a receipt). The one frame a dead newcomer decrypts in its own epoch is the visible `memberAdded` system frame, so it carries `groupName`, the group's name as a plain string (`memberAddedNameField`, taken from the row as it is after the add), and the native `name_statement_of` hands it over as a RELAY (`groupNameRelayed`, `{ name, newUsers }`), never as a statement. Every member's phone reads this visible frame and any member can send one, so a relayed name is PROVISIONAL and never enters the order (`name_supersedes` is unchanged and only ever sees real statements). The rule of `learn_group_name`: a relay is taken ONLY when the frame's `newUsers` names THIS device's user (`not-newcomer` otherwise: an existing member never takes it) and ONLY when the group is one the WebView has never seen and the copy holds no entry for it or a provisional one (`already-held` otherwise, so a name the WebView wrote, even undated, is never replaced; a second relay replaces a provisional one). The WebView sends the ids of ALL its groups with each restatement (`unnamedGroupIds`, the `unnamed` argument of `store_group_names`), and the copy keeps each unnamed one as a KNOWN-UNNAMED marker (`unnamed` in `group_names.json`): without it a forger listing every member of an unnamed group in `newUsers` could plant a name on each. A copy with no format marker (written before this change) answers a relay with `copy-predates-markers` until the first restatement writes it. A newcomer's new group changes the written signature (which includes those ids), so the next open writes the copy, and a restatement drops any relayed entry the WebView does not confirm (a group it does not contain, or one it holds unnamed). It is stored with NO date and NO rank, marked `relayed` in `group_names.json`, and ANY other word overrides it whatever its date: a real `groupNamed`/`groupRenamed`, the WebView's `replace_group_names` (undated included), or a later relay. A provisional entry never blocks anything. The name rides inside the MLS frame; the server learns nothing.
