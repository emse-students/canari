# Content-free push - the December 2026 decisions and what they built

Split out of [content-free-push](content-free-push.md) (the whole design) on 2026-12-25 to keep that page under its word ceiling: the reaction-push fix, the G6 reading and the two sections that made wake the normal push (12: every push in wake mode, 13: the switch is gone). The numbering is kept.

## A reaction push from a native app used to go to the app itself (fixed 2026-12-11)

`notifyReaction` called `apiFetch('/api/mls/notify-reaction')` with a relative url. On the web that is same-origin and worked; on Android (`http://tauri.localhost`) and iOS (`tauri://localhost`) it resolved against the local asset server, which answers 200 (SPA fallback) in a few ms, so the client logged a success while no request reached nginx or the controller. Every reaction push in production therefore came from a web reactor. The call now uses `deliveryUrl()`, and `apiFetch` throws `RelativeApiUrlError` (and logs an error naming the url) for any url without a scheme, so the class cannot recur silently. Test: `apiFetch.test.ts` and `chat/reactionNotify.test.ts`.

## G6 passed: production stays on `push_mode = wake` for good (read 2026-12-24)

The 7-day production measure of the wake (G6), counted as `woken - served - foreground` (the app in front receives the frame over its socket and fetches nothing, so it is delivered), read by the lead, read-only, on `push_delivery_daily` (`message/visible`, kinds `wake` and `wake_device`), 2026-12-17 to 12-23, the 7 clean days after the device reports existed:

- **android:** woken 1054, served 1029, foreground 25; per day `woken - served - foreground` = 3, -1, 0, 0, -1, -1, 0. The total is 0; summing only the positive days gives 3 of 1054 (0.28 %), under the 1 % rule on every one of the 7 days.
- **ios, read apart (12-21 to 12-23):** woken 510, served 499, gone 7, so 4 unfetched (0.8 %).

Decision (lead, charter principle 1 first): G6 PASSES and production stays on `wake`. The two early gaps (2026-12-15 and 12-16, 2.9 % naive) were the day `1.11.1` deployed, before the device reports existed ([as measured](content-free-push-wp-w4.md)). The corrected measure stays the one to read after any change of the wake path.

## 12. Every push in wake mode (owner, 2026-12-24)

**Decision:** all pushes go to wake mode, salons and social (posts, comments, mentions) included, on Android and iOS, so Google and Apple see no content and the preview stays identical for the user ([decisions](../decisions/2026-12-24/hardening-decisions-of-2026-12-24.md), item f). **What the code already did, read 2026-12-24:** both locks of section 8 cover every `sendPushToUser` push (`envelopesForWake`), both clients declare version 2 (`PUSH_WAKE_DECLARED`), and the preview comes from the envelope fetch, so nothing was left to build for a current client.

**What this change built:**

- **A new estate is born in `wake`**: migration 054 sets the column default to `wake`, core's `DEFAULT_ROW` and the entity agree, and chat-delivery reads an absent row as `wake` (the value the row is created with, still accused once at ERROR). The existing rows are untouched: production and dev keep what the admin picker holds, and `/admin/platform` still reverts to `full` at once.
- **The retirement readings are one file**: `tools/read-only-sql/push-wake-floor.sql` holds the section 8.1 token count, the day-by-day share of sends that still left in full (read from `push_delivery_daily`, `accepted - woken`, so it survives a deploy where the log grep did not) and the G6 query with the `foreground` term.

**What stays, and why (the full path is NOT removed).** A device below version 2 is sent the full push, and that population is not few: on 2026-12-22 the production rows were android 86 at version 1 (below the `1.12.0` floor, still registering because the floor is enforced in the client only) against 77 at version 2, and ios 165 at version 0 against 65 at version 2. Removing the builders now would silence those devices, so WP-W7 waits for the two readings of section 8.1 on seven consecutive days, run with the file above. The rings stay ids-only (N2).

## 13. The switch is gone (2026-12-25)

**Decision (owner, 2026-12-24, recorded in [decisions](../decisions/2026-12-24/hardening-decisions-of-2026-12-24.md), item f):** every notification, salons and social posts, comments and mentions included, uses the wake mode on Android AND iOS. The preview looks the same to the member; Google and Apple see no community, no salon, no person and no text. Wake becomes the app's normal behaviour, not a setting.

**What this change built:**

- **The server reads no switch.** chat-delivery's `readPushMode` / `readEnvelopeWakeMode` and the `unreadable` state are deleted: an MLS frame goes as a wake to a token at `wakeVersion >= 1`, a `sendPushToUser` push and the welcome request to a token at `>= 2`, with no estate lock. One lock is left, the token's own declaration. A failure to store the envelope still sends that device NOTHING (never the full push).
- **The picker and its route are gone.** `PATCH /api/users/admin/platform` IGNORES a `pushMode` body (the DTO field is deleted and production's pipe, `{ whitelist: true, transform: true }`, strips it silently, so an old admin page is not broken), the `/admin/platform` picker is removed, and the settings journal keeps the field as a retired setting so its past rows read in plain words. `GET /api/version` publishes `push.mode` as the constant `wake` for the builds that render the privacy policy from it ([legacy-compatibility](../legacy-compatibility.md#2026-12-24---the-full-push-path-for-a-device-below-wakeversion-2-wp-w7)). The column stays, inert, until a held migration drops it with the rest of WP-W7.
- **The two `channel_read` pushes carry a neutral title.** They sent the salon's name as the push title; chat-delivery refuses an empty title, so they now send `Canari` (`CHANNEL_READ_PUSH_TITLE`). A read draws nothing, and a device below the floor, still sent it as a full push, no longer hands Google and Apple a salon name.
- **A payload-shape guard** (`messaging.push-envelope.spec.ts`, "payload-shape guard"): eight kinds of push, each stuffed with sentinel names and text in its title, body, data and inline group, sent to a wake-capable Android and iPhone; what reaches FCM is checked by allowlist (Android `type`, `envelopeId`, `silent`, `notifLevel`; APNs the same plus `aps` whose alert is `Canari` and the generic body) and by a scan for every sentinel. Proved by mutation: declaring no device capable fails 29 tests. The MLS frame has the same guard in `messaging.push-wake.spec.ts`. **Every other producer is listed** in `push-producers.guard.spec.ts`: each call of the FCM client in source (sendFcmForQueued and the full pushes of legacy devices, the welcome request, the call ring and ring end, the iPhone mail check) is counted per file and tied to the spec that pins its payload, so a new producer fails until it is classified. **The one full push a wake-capable device still gets** is the untraced VSS activity (an envelope row would date it): its words are pinned verbatim as the neutral `quietActivityContent` in social-service `push-content.spec.ts`. A withheld wake (envelope not stored) is now counted in `push_delivery_daily` as `failed` / `envelope-not-stored`.

**Old clients:** a device that never declared version 2 (a build under the `1.12.0` floor, registered before the floor, which is enforced client-side only) still gets the full push, because its binary would drop a wake and show a blank or no notification. That path, the `legacyTitle` shim and the registration of those devices are what WP-W7 deletes once the two readings of section 8.1 hold. Untraced pushes (VSS) still never take an envelope: their full push carries only neutral words.

## 14. The privacy page and the entity let go of the switch (2026-12-26)

Two readers of the retired `push_mode` are gone (WP-W7, first half):

- **The privacy page** (`/legal/privacy`) no longer reads `push.mode`: `serverPushMode()`, its live-answer reset and the parsing of `push` in `appVersion.ts` are deleted. The recipients paragraph is two Paraglide sentences (`legal_privacy_push_wake_google`, `legal_privacy_push_wake_apple`): a wake-up signal for an app up to date, and the content push named only for an app older than `1.12.0`. The page date moved to 26/12/2026. The text of the live-stream push below it is unchanged (a stream push still names the streamer, a separate decision).
- **core-service** no longer maps `platform_config.push_mode` (entity, default row, `PushMode`/`PUSH_MODES`). The column and its CHECK stay in the database. **Why the DROP is not in this change:** `1.12.3`, the oldest release a rollback can reach, still maps the column, so a drop shipped with the release that stops mapping it breaks a rollback (the rule of `push_token."wakeCapable"`, [legacy-compatibility](../legacy-compatibility.md)). The drop is ONE held migration in the release after the one carrying this change, through the held lane, with the lead's approval line.
- **`push.mode` stays published as the constant `wake`**: a build before this change still reads it. It goes when `minClientVersion` is at or above `1.12.4`.

**What still gates the full path** (the builders cannot simply be deleted: `buildPushDataFields` and the APNs builder are also what a wake FETCH answers with): the two section 8.1 readings on production, run with `tools/read-only-sql/push-wake-floor.sql` and written dated in the legacy row. The earliest complete week ends 2026-12-28. Until then a token below its wake version still gets the full push.

**Envelope reading, 2026-12-27** (lead, read-only, `push_delivery_daily` code `envelope`, 12-23 to 12-26): android woken 258, fetched 254 (1.6 %, an upper bound); ios woken 176, fetched 164, the 12 unfetched mostly iPhones with notifications off (8 of 182 internal wakes), about 4 unexplained (about 2 %). The path holds.
