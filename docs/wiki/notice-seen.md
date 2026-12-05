# When a notice is seen, and its banner goes (2026-11-30)

Owner report, 2026-11-30: *"Certaines notifications, comme les reservations de salle ou les demandes d'abonnement, ne se mettent pas 'vu' et ne disparaissent pas de la barre de notification. C'est une friction a supprimer."* Charter principle 3 ([principes](../principes.md), your attention is not for sale): a notice the reader has dealt with must stop asking for attention.

## What was measured (the two readings)

**A - the bell's read state.** The notifications page marked every row read when it OPENED (`markAllRead`, one `UPDATE` for the account, any kind). Nothing else did: a reader who went straight to Reservations or to the follow-request inbox from a banner, a link or the sidebar kept an unread row, and the badge (`postNotifStore.unread`, the `9+`), until they also opened the list. Only a POST had its own trigger (`routes/posts/[postId]/+page.svelte` -> `markPostRead`). A follow request ACCEPTED keeps its `follow_request` row by design ([social-service](services/social-service.md)), so that row had no other way out.

**B - the system banner.** Nothing ever took a social or form banner down, on either platform. The Android builder (`showSimpleNotification`) posted it under a fresh counter id (or the post's collapse id), recorded nowhere; the read-elsewhere machinery (`ReadElsewhereMarks`, `cancelConversationNotification`) is keyed by CONVERSATION and never sees a `social` push. iOS leaves the remote push to the system, whose request identifier the notification plugin cannot name. So messages left the shade when read (their own mechanism), and every kind that arrives as `type: social` or `form_reminder` stayed there until swiped. Not a booking-and-follow gap: every kind in `NOTIFICATION_TYPE_MIN_CLIENT` shared it.

## The rule

A notice is **seen when its target is seen**: the page its tap opens, or - for a kind with no page of its own - the notifications list. At that moment its bell row is read AND its banner is taken down, through ONE mechanism for every kind:

- `postNotifStore.seeRoute(path)`, called by the root layout on every navigation once signed in (an effect on the path and the session, so a cold start into a deep link counts): the unread rows whose `notificationHref` is that path are read (`POST /api/posts/notifications/read`, `{ ids }`, the reader's own rows only, under the reader's lock like every read) and the banners whose deep link resolves to that path are taken down.
- `postNotifStore.markAllRead()`, the list opening: every row read (as before) and the banner of each notice the list SHOWS taken down (an allowlist from the rows: their page, their post, their proposal queue, or the list itself). A push with no bell row - a live's start, a join request (`chat/<groupId>`) - stays.

A banner is identified by **where it leads**. Every social push carries the `deepLink` the server writes once in `PushService.notifyContent` (`socialDeepLink`). The shade says what it holds, the page resolves each link with the real router (`appRouteForDeepLink`, `proposalQueueAssociationId`) and compares it with the route just seen - nothing is re-derived per kind. [`noticeShade.ts`](../../frontend/src/lib/notifications/noticeShade.ts) is the one client file; [`noticeSeen.ts`](../../frontend/src/lib/notifications/noticeSeen.ts) holds the row key and the live exclusion.

- **Android**: the banner is posted under the tag `notice:<deepLink>` (`NoticeBannerTag`, JVM-tested); the page asks the same two commands as iOS, by link, and `CanariFirebaseMessagingService.noticeBannerLinksFromWebView` / `removeNoticeBannersFromWebView` list and cancel by that TAG alone, on a blocking thread, the removal done before the command returns. **Not the notification plugin's `active()`** (the listing until 2026-12-05): it copies every extra of every notification with `Bundle.getString`, and Android 16's Boolean `android.reduced.images` made each call log a ClassCastException stack per notification ([reading](backlog.d/reading-owed-the-notice-shade-listing-logs-no-class-cast-stack-on-android-16.md)). An empty removal is refused at every layer; the plugin's `removeActive` read an empty list as "cancel everything", and the mail notices still go through it.
- **iOS**: `CanariNoticeBanners` (`canari_push.mm`) lists and removes the DELIVERED notifications whose `userInfo` has `type` social or form_reminder (not a reaction to a message) and that `deepLink`; reached from the page by `list_delivered_notices` / `remove_delivered_notices` (`commands/notifications.rs`). The listing is an async command resumed by the center's completion handler (no thread held, no clock).
- **Web, desktop**: no native shade, nothing listed.

## Every kind, and how it is seen

Pinned by `noticeSeen.test.ts`, a table over `KNOWN_NOTIFICATION_TYPES`: **a new kind fails it until it declares its way** (`SEEN_ON_PAGE` or `SEEN_ON_THE_LIST`).

- **On its page** (47 kinds): the post kinds (`comment`, `reply`, `reaction`, `mention`, `association_post`, `followed_post`, `association_repost`, `member_repost`, `friend_*`, `campus_trend`, `repost_personal_accepted/refused`) on `/posts/<id>`; the bookings' kinds (`booking_*`) on `/bookings`; `follow_request` on `/notifications/follow-requests`; `follow_accepted`/`birthday` on the person's profile; `repost_personal_requested` on the republication inbox; the forms' kinds on `/forms/<id>` or the responses; the agenda's (`event_*`) on `/calendar` or `/admin/agenda`; `profile_correction_*` on `/profile`; `lydia_refund_issued`, `lydia_cashier_added`, `lydia_responsable_handed_over`; the three `admin_*` queues.
- **On the list** (11 kinds, no sync route): `repost_proposed`, `coorganise_proposed`, `lydia_payments_active/paused`, `delegation_*` (a page reached by an association's slug) and the live moderation notices (`live_cut`, `live_suspended`, `live_withdrawn`, `live_reinstated`: no page, the row says it).
- **Banner and row lead to different pages** (the banner goes with the LIST, not the page): `follow_accepted` and `birthday` push `notifications` while their row opens the profile. Pinned in the same test; a server `socialDeepLink` change that unites them needs the client floor of a new host.

## What is still open (named, not hidden)

- A banner whose notice is resolved ELSEWHERE (the asker withdrew the request, accepted from another device, a booking removed) stays on this phone: nothing tells the device to take it down. Needs a content-free dismissal push, [backlog](backlog.d/reading-owed-every-notice-kind-clears.md).
- iOS code is verified by compiling only; both platforms are owed a reading on a phone ([backlog](backlog.d/reading-owed-every-notice-kind-clears.md)).
- The 7 slug kinds and the live moderation notices are seen on the list, not on their page.
