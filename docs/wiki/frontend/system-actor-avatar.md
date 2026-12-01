# The system actor's picture (owner, 2026-12-01)

**Defect.** The bell row "Canari demande si ce formulaire, toujours ouvert, doit etre ferme" (type
`form_stale_open`) showed the initials "CA". Every system-originated bell row is written by the
server with `actorId: 'system'` and `actorName: 'Canari'` (Lydia notices, admin queues, campus
trends, the stale-open question, form reminders). `NotificationRow.svelte` draws such a row with the
generic `Avatar`, which treated `system` as a user, found no photo and fell through to
`AvatarPlaceholder` with `getInitials('Canari')`. Two more gaps: the two profile-correction answers
were written with an EMPTY `actorId` beside the name "Canari" (same "CA"), and the Android social push
of a system notice carried no large icon.

**Convention (charter principle 3: nothing is passed off as a person, and nothing is passed off as
Canari).** The face of the SYSTEM actor, and only it, is the Canari mark on the ink disc:

- Client: `frontend/src/lib/utils/systemActor.ts` (`isSystemActorId`, `CANARI_MARK_SRC`),
  `components/shared/CanariMarkAvatar.svelte`; `Avatar.svelte` renders it for a system id before any
  placeholder and never asks the network about the sentinel. Bell rows, post and comment authors,
  conversation rows and admin queues all go through `Avatar`, so one branch covers them.
- Server, ONE module: `apps/social-service/src/posts/system-actor.ts` exports `SYSTEM_ACTOR_ID` and
  `SYSTEM_ACTOR_NAME`; every writer names BOTH (migration 189 repairs the stored profile-correction
  rows that had an empty id). `system-actor.spec.ts` fails on a re-declaration, a literal `'system'`,
  or a writer of the name "Canari" whose id is empty.
- Push, carried by the server because "no picture" is ambiguous on the wire: `PushIcon` has a
  `system` kind (`pushIconOf`: the system actor, unless an association owns the notice), sent as the
  FCM data key `iconSystem: "1"`. An association with no logo and an anonymous actor still send NO
  picture, and stay pictureless: they must not look written by Canari.
  - Android draws the mark ONLY for `iconSystem` (`push/SocialPushIcon.kt`, pure; JVM test
    `SocialPushIconTest`; the disc is `cn-ink` #151b2c, the app's ink, as the in-app avatar).
  - iOS attaches nothing for it: a notification without attachment shows the app icon, which is the
    mark.
- The web school-mail banner (`sendMailNotification`) is not a system notice; it carries the app's
  favicon (`/favicon.png`) as its icon.

**Guards.** `systemActor.test.ts`, `Avatar.systemActor.svelte.test.ts` (mark, no initials, no
request; a person still gets initials), `systemActorAvatar.guard.test.ts` (no literal "Canari"
initials, `Avatar` branches before the placeholder, the bell row keeps the one `Avatar`, the Android
push reads the explicit decision), server `system-actor.spec.ts` (`pushIconOf`, `pushContentData`,
the writers).

**Owed**: a reading on the bench phones and the web, listed in the
[backlog entry](../backlog.d/p2-system-actor-picture-owed-its-reading.md).
