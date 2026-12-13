# A new booking can notify the people who manage the space (owner, 2026-12-13)

The owner asked whether a manager of a booking space can be told when someone books it. Answer: yes, as a SETTING, OFF BY DEFAULT for everyone, existing managers included. Charter: principle 3, your attention is not for sale ([principes](../../../principes.md)): nothing is pushed to a manager who did not ask for it, and the switch is one gesture; no principle is broken.

## The design, and why it is the simplest

- A new opt-in notification category, `booking_managers`, stored where the suggestions opt-in already lives (`notification_preference.enabledCategories`). **No migration, no new table, no new endpoint**: the settings screen, the PUT that older clients cannot wipe (it keeps the stored switches of a category the caller cannot name) and the server mirrors already carry an opt-in category.
- ONE switch, the push's: "Nouvelles reservations sur mes espaces" in Settings, Notifications. On means the category is listed in `enabledCategories` and absent from `disabledCategories`. The bell row follows the same choice (there is no second in-app switch to forget).
- ACCOUNT-WIDE ("all the spaces I manage"), drawn for everyone: a user who manages nothing is never sent anything, and the screen has no way to know who manages a space without another read. Per-space granularity is deferred.
- Recipients (`BookingNotificationsService.requested`): the holders of `MANAGE_BOOKINGS` in the owning association (member tier only, never a global admin or a BDE super-admin, as everywhere in bookings), or the owner of a personal space; minus the booker, the holder and the participants (they have their own `booking_added` notice); filtered to those who opted in. Nobody opted in means nothing written.
- A new bell type `booking_new` and push key `social_booking_new`, floored at `1.10.2`: an older client never receives a row it cannot draw. Text: the booker's name, the place, the slot start (the reminder's line). Tap opens Reservations.
- Cancellation is NOT notified: see the open follow-up below.

## Push budget

`booking_new` is FREE in the push budget (`engagement-push-cap.ts`): it counts against no daily cap and has no throttle, so an opted-in manager gets one push per booking made on their spaces. That is acceptable because the volume is bounded by real bookings (each one a person acting on a slot, capped by the space's own availability), every recipient asked for it, and one gesture switches it off (principle 3); like every other booking notice it is a consequence of an act, not an engagement nudge.

## Where the opt-in is enforced

Only at the writer, `BookingNotificationsService.requested` (through `recipientsOptedIn`): the bell gate re-reads only that the reader still manages the space. Any second writer of `booking_new` must go through `recipientsOptedIn`.

## Sound and channel (a correction of the brief)

The brief assumed booking pushes use the `canari_forms_v2` channel and its "confirm" sound. In the code every social booking push uses the silent social channel, and only `form_reminder` uses the forms channel and the iOS sound ([sounds](../../frontend/sounds.md)). `social_booking_new` stays silent like every other booking notice: no new channel, no routing change, consistent with principle 3. A sound for it is a separate, reversible decision.

## GDPR

Managers already read the booker's name on the booking itself ([register](../../compliance/register-of-processing.md), row C17). The notice carries nothing they could not read, but it is a new notification, so C17 and the privacy policy's Reservations paragraph say it, in this pull request.

## Open follow-up

A cancellation of a booking is not told to the managers who opted in. Whether it should be, under the same switch, is open: the answer needs the owner, and the code path (`cancelled`) already knows the managers.
