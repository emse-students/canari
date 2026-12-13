# House sounds for the kinds that were silent or on the platform default (owner, 2026-12-13)

**Decision (owner, from the listening page, 2026-12-13): posts = B, social = A, agenda = silence,
device = A, sync = B, reply = A.**

| Kind | Candidate | Name in `soundPalette.ts` | Heard on |
| --- | --- | --- | --- |
| New post or repost | B "Gazouillis rond (un long chant)" | `post` | Android `canari_posts`, iOS APNs `sound` and the local twin |
| Reaction to a post, follow request, accepted follow, campus trend | A "Deux petits pips aigus" | `social` | Android `canari_engagement`, iOS the same |
| A new device on the account | A "Deux appels graves" | `device` | Android `canari_device`, iOS notification extension |
| The pending-send nudge | B "Deux tics" | `sync` | Android `canari_sync`, iOS local notice |
| A quick reply that was not sent | A "Trois descentes" | `reply` | iOS local notice (see the non-goal below) |
| The agenda, a live, a birthday, a booking, a repost proposal | silence | - | unchanged: `canari_social`, no APNs `sound` |

**It supersedes item 6 of [the decisions of 2026-12-09](../owner-decisions-of-2026-12-09.md) for new
posts and for the social kinds (likes, reactions to a post, followers, trends).** The owner was told
that item 6 kept them silent and chose sounds anyway. Charter principle 3 (your attention is not for
sale) is honoured by the scope: the agenda stays silent, and the new sounds are short and quiet.

## How they were built

The parameters of each chosen voice were ported from the candidate synthesiser into
`GAZOUILLIS` (`frontend/src/lib/utils/soundPalette.ts`) and rendered by
`tools/notification-sounds/render.mjs` like every other one; the candidate WAVs are not copied. Adding
five sounds did not change the renderer's common gain (x6.46, loudest peak -3 dBFS), so the twelve
existing files did not move (`notificationSoundsDrift.test.ts`).

**The rendered files are a little softer and have a longer tail than what the owner heard.** The
candidate page normalised each candidate to the message peak with a comb-filter room; the repo
renderer applies one common gain and a convolution room, so levels follow the voices' own peaks:

| Sound | Candidate peak, file | Repo peak, file |
| --- | --- | --- |
| post | -3.2 dBFS, 0.90 s | -4.7 dBFS, 0.81 s |
| social | -3.2 dBFS, 0.50 s | -7.5 dBFS, 0.67 s |
| device | -3.2 dBFS, 1.20 s | -4.7 dBFS, 0.93 s |
| sync | -3.2 dBFS, 0.80 s | -6.1 dBFS, 0.73 s |
| reply | -3.2 dBFS, 1.00 s | -5.3 dBFS, 1.05 s |

Raising a voice's `peak` is one number in `GAZOUILLIS` if the phone reading finds one too quiet (it
raises the common gain only if it becomes the loudest). The social pips are the quietest by design.

## Wiring, and the invariant that holds it together

- **One list of kinds, three spellings, one test.** The post kinds (`social_association_post`,
  `social_followed_post`, `social_association_repost`, `social_member_repost`) and the pips kinds
  (`social_reaction`, `social_friend_reaction`, `social_follow_request`, `social_follow_accepted`,
  `social_campus_trend`, `..._photo`, `..._video`) are in `SocialSoundKinds.kt` (Android),
  `POST_SOUND_CONTENT_KEYS` / `SOCIAL_SOUND_CONTENT_KEYS` in `push-payload.ts` (the APNs `sound`) and
  `CanariPostSoundContentKeys` / `CanariSocialSoundContentKeys` in `canari_push.mm`; a comment
  (`commentId`) and a form notice still win. `iosNotificationSounds.test.ts` compares the three lists.
- **Android: four NEW channels** (a channel's sound is immutable): `canari_posts`,
  `canari_engagement`, `canari_device`, `canari_sync`. The silent `canari_social` stays for the rest;
  its importance is carried to the new channels, its null sound is NOT the user's "None"
  (`oldSocial?.takeIf { it.sound != null }`). The device and pending-send notices left the messages
  channel, so muting a message no longer mutes them and the reverse.
- **iOS:** the five files are in the `NotificationSounds` group and both Resources phases; the new-device
  notice of the extension names `canari_gazouillis_device.wav`, the two device-local notices name sync and reply.
- **Non-goal: Android "reply not sent".** `repostReplyPending` re-posts the conversation banner with
  a line, on the messages channel, replacing the same notification; a separate sound would need its own
  channel and a second notification for one event. The reply sound is therefore iOS-only for now (the
  iOS notice is a separate local notification). The file is rendered and bundled on Android too.

## Importance of the four new Android channels

Posts and engagement inherit the importance of the old `canari_social`; device and sync rode
`canari_messages_v3`, so they inherit THAT one (default HIGH). Muting social therefore never hides
the new-device security notice or the pending-send nudge. The rule is the pure
`SocialSoundKinds.importanceFor`, pinned by `SocialSoundKindsTest`.
