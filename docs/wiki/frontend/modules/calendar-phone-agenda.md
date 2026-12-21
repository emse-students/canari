# The phone agenda and the two calendar names

Split from [calendar](calendar.md) (page budget). Decision: [agenda-phone-list-first](../../decisions/2026-12-21/agenda-phone-list-first.md).

## THE PHONE AGENDA IS A LIST FIRST (2026-12-21)

Owner's remark on the mini month: mute colour bars that fill the screen, the day list below the fold, "peu pratique par
rapport au planning d'avant". Decision: [agenda-phone-list-first](../../decisions/2026-12-21/agenda-phone-list-first.md)
(it amends point 7 of the 2026-12-18 redesign). `AgendaPhone.svelte` is the whole phone shape; the page only feeds it.

- **The strip** (`AgendaWeekStrip`): seven days from a Monday, a number and up to three colour dots (`dayMarks`, the grid's
  own rule). The arrows beside the month title change WEEK, not day or month, and move the list with them. The strip
  has no past (the window has none) and stops at the 12-month horizon (`canShowPreviousWeek`, `canShowNextWeek`).
- **The list** is the `CalendarScheduleList` window: `groupEventsByDayInRange` over `rolling.from..rolling.to`, days
  without events not drawn, EXCEPT the first day, which is always there (`withEmptyFirstDay`) so the list visibly opens
  on today. Each day is a `section[data-day]`; a row is a colour dot (a dashed ring while pending), the title, the time
  and the organisers. Breaks are not rows.
- **What the server returns per request**: ONE answer for the whole requested range, every event overlapping it, with no
  page size and no cursor. The phone asks for three months at a time (`ROLLING_CHUNK_MONTHS`), starting TODAY (not the
  1st), up to twelve months, and merges chunks by event id. `observeRollingSentinel` asks for the next chunk 400px before
  the foot, re-armed after every step.
- **A tap scrolls, after planning** (`planScrollToDay`): the first row at or after the day; a day past what is loaded
  asks the window for more FIRST and plans again when the rows arrive; past the horizon it settles on the foot. A day
  before today is today. The sticky header's height is measured so a row lands below it, not under it.
- **The month sheet**: the month title opens the old mini month in the shared `Modal`, with its own month arrows,
  bounded by the window (`canShowPreviousMonth`, `canShowNextMonth`) and asking the window for the months it draws.
  A tapped day closes the sheet and scrolls the list there. The fold handle of 2026-12-18 is gone.
- **Moderation** is `moderateButton`, a shield with the pending count beside "...", on the phone AND the desktop
  toolbar (the banner is gone); it links to `/admin/agenda` and only a moderator sees it.
- **A reload restarts the window, and a late answer is dropped.** `reload()` bumps a generation; a `loadMore` or a slower
  `reload` that finds it moved drops its answer (merging it would mark months loaded that were fetched for another
  filter). The strip keys its position on that generation, and starts from `rolling.today`, the real date: the window's
  `from` follows the 05:00 day rule (yesterday before 05:00) and only decides what is fetched.
- **The association filter lists what the window has loaded.** On the phone "the period" of `associationsWithEvents` is
  the rolling window (three months at first), so an association whose events all lie in later months appears in the menu
  only once the reader has scrolled there. Accepted: the alternative is a server call for who has events.
- `focusDate` follows the strip's month (`setVisibleMonth`), so the PDF export and the month downloads in the "..." menu
  keep naming the month on screen.

## TWO NAMES, TWO ICONS (2026-12-21)

The associations' agenda is **Événements** / **Events** (`PartyPopper`); the personal timetable is **Emploi du temps** /
**Timetable** (`CalendarRange`), formerly "Calendrier". The person who opens the app cannot tell "the associations'
calendar" from "my calendar" when both are called calendar and both draw a calendar glyph. Routes (`/calendar`,
`/timetable`) and the `calendar_*` and `timetable_*` message keys are internal and unchanged; what moved is every
user-visible label (navigation, Menu grid, admin shortcut, association tab, search group, welcome tour, settings, SEO
descriptions, notices).

