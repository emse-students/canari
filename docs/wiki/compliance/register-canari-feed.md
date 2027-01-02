# Register of processing - Canari: feed, notices, birthdays, nicknames (C5, C14, C26, C27)

Part of the [Art. 30 register](register-of-processing.md). Data subjects: members.

## C5 - Feed: posts, comments, reactions, polls, reels, follows

Basis 6.1.b. Sources: [posts](../frontend/modules/posts.md), [reels](../services/reels.md),
[engagement](../engagement.md).

**Purpose.** Publish to a chosen audience; follow a person (on their acceptance, the asker is notified)
or an association. Who reads a post is the rule below, and the privacy policy says the same.

**Who reads what (the audience rules).**

- **An ACCEPTED follower** (a follow made before follow requests existed included) reads the person's
  non-anonymous personal posts and lives whatever their space, campus or formation, those published
  before the acceptance included: in Pour toi and search, never in Campus, plus a live card on every
  tab; they are notified of them. The comments, reactions, poll votes and live-chat lines on such a
  post or live are read by that whole audience, followers included.
- **A NAMED READER** (a nominative read grant, WP7, granted by a platform admin) reads the posts of the
  associations, lists and institutions their grant reaches, reacts and comments like any reader; one
  rule for everyone on posts. The CHAT of an association's live that a grant alone opens stays
  withheld ([decision](../decisions/2026-12-23/posts-open-by-link.md)).
- **A post opens by its link** to any signed-in account its public admits (an "Entre étudiants" post
  stays closed to staff), with every right; feeds, search, notifications and counts reach only the
  audience.
- **An INSTITUTION's post or calendar event** is read by the spaces and public ("Tous" / "Étudiants" /
  "Personnel") it chose. A "Tous" or "Personnel" post is also read and announced by every staff
  account of a ticked space's campus (a campus and a MiConnect post EMSE or ME, with or without a
  cursus), the account's campus deciding it, never wider than the institution's audience and never on
  a personal post.
- **A personal post CARRIED with its author's consent (D38b)**: an association, a list or an
  institution asks, the author accepts or refuses, an accepted one is read by the carrier's audience
  (its members, a staff member of an institution included, and the spaces its rules reach), never
  through a read grant. An institution's request shows the author its potential audience, and an
  acceptance is refused if that audience changed since the author read it. Once accepted, who reads
  follows the carrier's LIVE rules and membership; an ARCHIVED carrier reaches nobody; a reader who
  sees the post only through the carrier may not repost it; the author may withdraw at any time.
- **A MEMBER REPOST** (WP-F6): a member republishes a post they see FIRST-HAND without a read grant
  (never one seen only through another repost: one step of reach), reels included, to THEIR OWN
  accepted followers, who then read it whatever their space (search, Pour toi, never Campus), see
  which followed person reposted it, and are notified only if they could not see it before, once per
  post (`member_repost`, push `social_member_repost`). A personal post only with its author's consent
  (an account setting ON by default, and a per-post override); an entity post without consent when it
  addresses at least one space, never one read by members only; never an anonymous post; never across
  a block between reader and reposter or, for a personal post, between either and the author. A repost
  reaches nobody while its reposter no longer sees the post first-hand (removed, unfollowed, left, or
  muted).
- A mention notifies only a mentioned person who can see the post, and for a scheduled post only once
  published. A bell row about a post is hidden once its reader can no longer see it; a push already
  delivered cannot be recalled. A live cannot be reposted.

**Follow suggestions and friends' activity** (engagement, "Nos principes" 3: each is switched off in
one gesture). Two levels:

- "Suggestions dans l'app" is ON by default; off (`notification_preference."disabledCategories"`
  lists `suggestions`) it ends the trend bell row, the follow suggestions (carousel, "Suivez
  aussi...") and the suggested posts of Pour toi: none of the processing below runs for that reader.
- The PUSH of suggestions (campus trends) is OFF by default and off for every pre-existing account;
  sent only to a reader who turned it on (`"enabledCategories"`, chat-delivery migration 047);
  switching the in-app suggestions off switches it off too.
- When on: people and associations are suggested from data the service already holds (who the people
  one follows follow, co-memberships, campus, formation, promotion), with up to three faces of
  followed people in common, never across a block or the review cohort; a dismissed suggestion never
  returns. Popular posts of PEOPLE of the reader's own space already visible by the space rule (never
  through a grant or follow) show in Pour toi marked "Suggestion", ordered by freshness and by how
  many distinct accounts reacted or commented; no other data on the reader.
- A campus trend: a post of a reader's space that at least 10 distinct accounts reacted to or commented
  on within 24 h is told once to everyone who sees it by the space rule (never through a follow or
  grant), at most one a day and two a week per reader, minus its author and a block with an author the
  post names (`campus_trend`, push `social_campus_trend`, `posts."trendAnnouncedAt"`, migration 160).
  The suggestion NAMES, to each reader, one person they follow (accepted) who LIKED the post and how
  many others liked it (never the author, never across a block or the review cohort, never a person
  who has not turned "Partager mon activité" ON; it is OFF by default and only an explicit choice in
  `user_activity_settings` names them).
- The follower's bell row keeps the named person's ACCOUNT ID and the count
  (`post_notifications.meta.likedBy`), never the name: the name is shown at each read only while that
  person still exists, still likes the post, still shares their activity, is still followed, no block
  stands either way, and both stand on the same side of the review cohort. An erasure removes the id
  from every such row; a push already delivered keeps the name it was sent with.
- Friends' activity (`friend_reaction` / `friend_comment`) no longer notifies. The non-essential
  pushes (suggestions, reactions and comments on their posts, followed posts, member reposts,
  booking and event openings) are capped at three a day, the rest staying in the bell.
- A removal or unfollow ends a follow at once; a block either way ends it at once and deletes the
  follow, which an unblock does not restore (the unblock severs the pair again before lifting the
  block, and is refused while it cannot).

**Data.**

- `posts` (author, markdown, mentions, media refs, polls; comments and reactions as JSON in the row).
  **A comment written anonymously or as an association keeps the writer's REAL account id in the
  row**, withheld from every reader but the writer, a content moderator and a platform admin, so
  mute, report and erasure still reach it. `post_republications`; a request to the author of a
  personal post (D38b, `proposals` with `toUserId`: asking association, the member who asked, the
  post, the answer).
- Follows: `user_follows` (follower, followed, `pending`/`accepted`, dates), `association_follows`,
  `user_follow_notices` (that a pair's request or acceptance was already notified, and when: pushes a
  person once per pair and counts the cap of 50 new people asked a day).
- Reposts (migrations 121, 123): `member_reposts` (post, reposter, date), `user_repost_settings`
  (account-wide consent, only once changed), `posts."allowReposts"`, `member_repost_notices` (a reader
  already notified through a repost), `post_told` (migration 196: a reader told about an association
  post, by announcement or repost; kept until the post is deleted or the reader erased).
- **The nominative read grant** (migration 078): `read_grants` (the named reader; the campus and
  formation cell, formation empty for a whole campus; the granting platform admin; the date; no end
  date). The reader also sees the association directory, shop, partnerships and booking spaces of the
  granted cell and may claim a partnership card or book, recorded as any claimant. `read_grant_journal`
  (append-only: reader, cell, `grant`/`revoke`, acting admin, date). Both readable by platform admins
  only, never by the reader. The per-reader comment switch (table `read_grant_readers`, migration 132) was
  retired on 2026-12-23 and its table dropped by migration social-service 253; its past changes remain as
  `cmt_show`/`cmt_hide` journal lines.
- Suggestions (migrations 155, 159): `follow_suggestion_dismissals` (reader, kind person or
  association, target, when), `user_activity_settings` (the "share my activity" choice, only once
  changed), `post_engagement_notices` (a reader already told of a post by an engagement path, the
  reason and when: tells them once).
- `deleted_post_ids` (migration 135): the id of a deleted post and its date, no author, content or
  account, written by a trigger on every delete, so a post the app's publish queue sends again after
  its deletion is refused. `comment_client_ids`, `queued_edit_ids` (migration 199): the id a queued
  comment or edit carried, the post it names, the writer's account id and, once gone, the date; no
  text; an id stays unique across posts and a resend after deletion, moderation or withdrawal is
  refused. A trigger deletes the rows naming a post when it is deleted by any path.
- `event_client_ids` (migration 267): the id an association event created offline carried, the owner
  association, the writer's account id (emptied by the account's erasure), a creation date and, once
  the event is deleted, the date; no text; a resend after the deletion is refused. A trigger stamps the
  date when the event row goes by any path, and another deletes the rows when the association is deleted (a claim inserted by a transaction still uncommitted when the association's delete runs can survive it, unreferenced and harmless: no text, one id).

**Retention.**

- **"Seen up to" (owner, 2026-11-10, decision B; migration 259, `user_seen_up_to`).** ONE date per
  account: the publication instant of the newest post the reader's feed showed them. It draws the
  "Nouveau" badge on every device of the account and places Pour toi's first band (a followed post
  placed after it). Never a per-post history, never sent to anyone, written monotone (a device cannot
  move it back) and clamped to the server clock. Kept until the account is erased (the erasure deletes
  the row); the device keeps an offline copy until sign-out. Same basis (6.1.b), no new recipient.

- Until deleted. Reels: the admin setting `retention_reel_days` at publication (365 days by default;
  a lowered value applies to new reels only; [retention-settings](../retention-settings.md);
  `ReelRetentionScheduler`).
- A request to the author goes with its post and at the author's erasure; a moderation hide deletes
  only PENDING requests; an accepted or refused one stays until the post is deleted (the asker's
  erasure voids their pending requests and anonymises `proposedBy` on the rest).
- **A comment written AS an association survives its writer's erasure**, detached from the account.
- A follow REQUEST ends with an answer (a refusal deletes it and tells nobody), a withdrawal, a block,
  or either account's erasure; a FOLLOW ends when either side removes it, with a block, or at either
  erasure. **A `user_follow_notices` row outlives a withdrawal, refusal and block on purpose**: it
  keeps a re-ask from pushing again; it goes at either account's erasure.
- A member repost until its reposter takes it back, the author withdraws consent (the rows no longer
  covered are deleted in the same transaction), the post is hidden or deleted, a block between
  reposter and author, or either erasure; the consent setting until erasure; a `member_repost_notices`
  row until the post is deleted or the reader erased, outliving a take-back on purpose.
- A suggestion dismissal until the reader's or target's erasure; the "share my activity" choice until
  erasure; a `post_engagement_notices` row until the post is deleted or the reader erased.
- A read grant until a platform admin revokes it (row deleted, `revoke` line written) or the reader is
  erased (rows deleted, reader and granting admin anonymised in `read_grant_journal`). **The journal's
  lines (cell, action, date) are kept WITHOUT LIMIT as the record of who was given access to what; no
  purge exists in code, the policy says so, and a bounded duration is the owner's to set.**
- A retired post id, and a retired comment id, without limit: once its post is gone it names nobody
  and links to no account (an erasure leaves it by design), and a resend may come from a device
  offline for months.

## Smaller rows

| # | Processing | Purpose | Data | Basis | Retention | Source |
| --- | --- | --- | --- | --- | --- | --- |
| C14 | In-app notifications | activity list; **and the notice of a moderation act** (owner, decision 14; charter 1, 3, 6): a `moderation_notice` row for the person whose post, comment or replay was hidden or deleted, or who was muted - the PLACE that acted (platform, a BDE or institution by name), the reason code and note when given, never the actor (`actorId` and `actorName` are `''`) - written from the C37 journal row in the act's transaction, in-app only (never pushed), only while the person's `moderation` category is on, outliving a purged reel | `post_notifications` | 6.1.b | 90 days | `forms-reminder.scheduler.ts` |
| C26 | Birthdays on profiles (owner; [birthdays](../birthdays.md)) | let a member show the day of their birthday, ring their avatar that day, and tell their followers that morning | `profile_birthdays` (social-service migration 148): account id, MONTH and DAY (never the year, no age computed anywhere), who sees the date (`school`, `followers` - the default -, `nobody`), when it was last set (`dateSetAt`: a date counts from the next Paris day), the Paris date followers were last told (`lastAnnouncedOn`: announces a member at most once per 300 days), last change. `birthday_changes`: account id, WHEN a date was last set, never which (a new date is accepted at most once per 30 days; removal then a new date counts as a change) and, after a removal that followed an announcement, a "no announcement before" date (`noticeOpensOn` = last announcement + 300 days). **Who reads what**: the date goes to its owner and to another member only under the chosen visibility (`school`: any member; `followers`: an ACCEPTED follower), never across a block or the review-cohort boundary. The fact that it is their birthday today (the ring, the profile line) goes, with no date, to every member not blocked either way and on the same side of the cohort boundary, whatever the visibility, and only on a day whose notice was sent or still may be. Feb 29 is celebrated on Feb 28 in a non-leap year. From 08:00 Europe/Paris an accepted follower who may see the date gets one bell row and one push through C7 (`social_birthday`: display name and avatar id; category `birthdays`, switchable; a bell at `lives` or `none` withholds the push); the bell row is hidden once its reader may no longer see the date. The client keeps today's list in memory only; the date is not in the cached core profile | 6.1.b (optional; Profile > Anniversaire) | `profile_birthdays` until the member removes it ("Retirer" deletes at once) or is erased; `birthday_changes`: the set time 30 days, the "no announcement before" date until it passes (at most 300 days), each emptied by the hourly notifier then the row deleted, and both at erasure (`account-erasure.ts`); bell rows as C5/C7 | `apps/social-service/src/birthdays/` |
| C27 | Per-conversation nicknames ("Modifier les pseudos") | let members name each other inside one conversation | DM and group: an MLS frame (target, nickname, setter, time) the server never reads, kept per device and account in `localStorage` (`canari_nicknames:v1:<account>:<group>`); community: `channel_members.nickname`, `nicknameSetBy`, `nicknameSetAt` (migration 149), read by the community's members; sealed copy (migration 266, written only while its switch is on): `sealed_nickname_records`, one record per member, its setter `minterUserId` served to the community's members like `nicknameSetBy` and anonymised the same way on erasure; a reported one is a C12 `content_reports` row (`contentType = 'nickname'`, setter set by the SERVER, and the text the reporter's device showed in `carriedText`, migration 259, NOT verified by the server and disclosed in the privacy policy (Signalements, and its retention table): held only while the report is pending and its version is the one shown, cleared by every closing and by the next write of that nickname). Never on the profile. Shown in that conversation's NOTIFICATIONS, composed by the DEVICE only: a per-account copy (`conversation_nicknames.json`, data directory and iOS App Group) feeds the native notification code; no push carries a nickname to Google or Apple | 6.1.b | device copy of a conversation's nicknames: until sign-out, device reset or the account's deletion; a community nickname still owed its sealed record (`wantedNicknames.ts`, `localStorage`, only until a record carries it): the text sealed under the device key, the community id, member row id and revision in clear, SURVIVES SIGN-OUT, until the account's deletion or a device reset; community: with the membership; **account erasure anonymises the SETTER** (`nicknameSetBy`), the nickname stays its target's | [chat](../frontend/modules/chat-new-conversations.md) |
