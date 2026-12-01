# The system actor's picture (owner, 2026-12-01)

**Defect.** The bell row "Canari demande si ce formulaire, toujours ouvert, doit etre ferme" (type
`form_stale_open`) showed the initials "CA". Every system-originated bell row is written by the
server with `actorId: 'system'` and `actorName: 'Canari'` (`SYSTEM_ACTOR_ID` / `SYSTEM_ACTOR_NAME`,
`post-notifications.service.ts`; Lydia notices, admin queues, campus trends, the stale-open question).
`NotificationRow.svelte` draws such a row with the generic `Avatar`, which treated `system` as a user,
found no photo and fell through to `AvatarPlaceholder` with `getInitials('Canari')`. The Android social
push for a notice naming no picture carried no large icon at all (`socialLargeIcon` returned null).

**Convention (charter principle 3, nothing is passed off as a person).** The face of the system actor
is the Canari mark on the brand ink disc, never initials:

- `frontend/src/lib/utils/systemActor.ts` - the ONE derivation: `isSystemActorId`, `SYSTEM_ACTOR_ID`
  (the chat's `SYSTEM_SENDER_ID`), `CANARI_MARK_SRC` (`/favicon.svg`).
- `components/shared/CanariMarkAvatar.svelte` - the drawing; `Avatar.svelte` renders it for a system id
  before any placeholder and never asks the network about the sentinel. So every surface that draws a
  person through `Avatar` (bell rows, post and comment authors, conversation rows, admin queues) is
  covered by that single branch.
- Android push (`socialLargeIcon`, `canariMarkBitmap`): the launcher foreground on the launcher navy,
  used when the push names no picture, or when a named fetch fails for the app's own name.
- Web system notice (`useNotifications.svelte.ts`): `icon: CANARI_MARK_SRC`.
- iOS: a notification without an attachment wears the app icon, which is the mark.

**Guards.** `systemActor.test.ts`, `Avatar.systemActor.svelte.test.ts` (mark, no initials, no request;
a person still gets initials) and `systemActorAvatar.guard.test.ts` (no initials built from a literal
"Canari", `Avatar` branches before the placeholder, the bell row keeps the one `Avatar`, the Android
push keeps the mark).

**Owed**: a reading on the bench phones (bell row + shade push of a stale-open question) -
[backlog entry](../backlog.d/p2-system-actor-picture-owed-its-reading.md).
