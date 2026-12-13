## P2 - Reading owed - A manager who opted in is told of a new booking

target: 1.10.2
reading-bucket: D
reading-when: next-alpha
reading-fixtures: the Mi 9T signed in on dev with a test account that manages a bookable space, a second test account able to book it
reading-procedure: Mi 9T: with the managing account, turn on Settings > Notifications > "Nouvelles reservations sur mes espaces"; book a slot of the space with the second account; PASS = a push and a bell row "<booker> a fait une reservation" with the place and the slot arrive within seconds, and tapping it opens Reservations; with the switch off again, a new booking sends nothing.

Built (2026-12-13): the `booking_managers` opt-in category and the `booking_new` notice, see [the decision](../decisions/2026-12-13/a-new-booking-can-notify-its-managers.md). Delete this entry once the reading passes.
