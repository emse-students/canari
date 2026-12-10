## A house sound for every notification kind, not the platform default

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

**Owner's wish (2026-12-09): every Canari notification has a house sound.** Which sound the kinds below get is PENDING the owner's choice among NEW sounds (a listening page is being prepared); until then these paths use the platform default or stay silent, and nothing here changes. Resolve all of them in one pass once he picks, through the by-name rule of [sounds](../frontend/sounds.md#a-channel-sound-is-stored-by-name-never-by-numeric-id-2026-12-09).

Every default-sound or silent path found:

- **iOS, APNs `sound`** (the silent kinds now omit it, [owner decision of 2026-12-09](../decisions/2026-12-09/on-the-iphone-the-social-kinds-are-silent-as-on-android.md)): `internalApnsSound` in `apps/chat-delivery-service/src/services/push-payload.ts` (~837) answers `default` for posts, comments, forms and agenda pushes (chat kinds already name the palette file).
- **iOS, the notification extension**: the new-device notice in `gen/apple/canari_NSE/NotificationService.swift` (~1947) keeps the default sound.
- **iOS, local notifications**: `gen/apple/Sources/canari/canari_push.mm` (~3421, ~3431, ~5568) post with a nil `soundFile`, so the system default plays.
- **Android, silent channels**: `canari_social` (reactions and comments on posts) and `canari_forms` (form reminders) are created with `setSound(null, null)`; a sound on them needs a NEW channel id (a sound is immutable once created) and the carry rule of `ChannelSound.carry`.

Done when each kind plays a named bundled sound on both platforms, each Android change is on a new channel id, and `notificationChannels.test.ts` / the delivery service spec pin it.
