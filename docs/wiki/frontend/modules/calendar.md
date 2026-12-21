# Calendar module

**Routes**: `src/routes/calendar/`, `src/routes/events/`  
**Components**: `src/lib/components/calendar/`, `src/lib/components/associations/AssociationCalendarSection.svelte`

## Responsibilities

- Display the Événements page (`/calendar`, formerly "Agenda": all associations' public events) - NOT the personal timetable (`/timetable`, "Emploi du temps").
- Show individual association calendars.
- Allow association admins to create/edit events.
- ICS export for subscribing in external calendar apps.

## Calendar views

| View | Description |
|---|---|
| Global calendar (`/calendar`) | All upcoming events across associations |
| Association calendar | Events for a single association (inside detail page) |
| Event detail (`/events/:id`) | Full event info, location, registration |

## AssociationCalendarSection

Used inside the association detail view (`/associations/:id`). It:
- Fetches events for the association from `GET /api/associations/:id/events`.
- Shows events in a timeline or month view.
- For admins: inline form to create new events (`POST /api/associations/:id/events`).

### ONE AGENDA, TWO SHAPES, AND THE SAME PREDICATE PICKS THEM

Both agenda surfaces answer `isScheduleAgendaViewport()` (`viewport.ts`, Tailwind `md`, WIDTH alone -
seven columns is a question about room, so a touch laptop keeps the grid):

| | below `md` | at or above `md` |
| --- | --- | --- |
| `/calendar` | since 2026-12-18 three shapes, see the next section (the 360px rail is gone) | |
| `AssociationCalendarSection` | `CalendarScheduleList`, no grid, no month nav | 360px rail (nav, day panel) + `MonthCalendarGridRich` |

The association's section drew the grid at EVERY width until 2026-09-14 - 48px a day on a 390px
phone - because the 2026-09-09 phone rule and the 2026-09-10 rail were written for `/calendar` and
nothing carried them across. **Both halves are shared now**, and the rail needed a width before it
needed markup: the association page was `tool` (1024px), where a 360px rail leaves the month 91px a
day. `AssociationDetailView` therefore picks its `PageContainer` width from the ACTIVE TAB - `grid`
for `calendar`, `shop` and `partnerships`, `tool` for `about` and `members` - so the calendar tab
has the same 1600px `/calendar` has, and the rail costs the month nothing (user, 2026-09-14: *"les
pages doivent utiliser l'espace disponible. Donc si on a besoin de la largeur, on prend la
largeur"*).

The rail's two differences from `/calendar`'s are absences, not variants: no association filter (the
page IS the filter) and no export block (the section's own header carries subscribe/export). The
track is `lg:grid-cols-[360px_minmax(0,1fr)]` in both, `minmax(0,1fr)` rather than `1fr` for the
reason written at `/calendar`'s copy - `1fr` is `minmax(auto,1fr)`, and `auto` will not shrink below
the seven-column grid's min-content width.

### THE AGENDA PAGE IS A POSTER, ONE COLUMN, A DRAWER AND A MINI MONTH (2026-12-18)

`/calendar` has three SHAPES, decided by `agendaShape()` (`calendar/agendaShape.ts`) from the viewport alone, with
the breakpoints stated once in `utils/viewport.ts` (`AGENDA_COLUMN_MIN_WIDTH` = 1240, `AGENDA_CELL_MIN_WIDTH` = 124):

| Shape | Width | What is drawn |
| --- | --- | --- |
| `phone` | below 768 | list first since 2026-12-21, see the next section: `AgendaPhone` (week strip, the days to come from today), the month poster as a sheet, the event in `CalendarEventDetailModal` (a bottom sheet there), a round "+" for creators |
| `drawer` | 768 to 1239 | `MonthCalendarGridRich` (scrolls sideways under 7 x 124px), the list and the detail in `AgendaDrawer` |
| `column` | 1240 and up | the grid and ONE column: `AgendaUpcoming`, replaced by `AgendaDetailPane` ("<- A venir") when an event is open |

- **One detail body.** `CalendarEventDetailBody` is the modal's content, shared by the modal (an association's tab,
  the search, the admin agenda), the column and the drawer. A deep link (`?event=`, `?fromPost=`) lands on
  `agenda.detailEvent`; all three read it.
- **Phones read the rolling window, desktops a month.** `createAgendaMonth` picks by width: below `md` the window from today
  (the association's tab and `/calendar` alike, since 2026-12-21), a month above it.
- **The grid** takes `onEventClick` (blocks become buttons; the day is a button UNDER them, so a click on a block never
  selects the day) and `onAddDay` ("+ ajouter", passed only when `canCreateEvent`). Without them it behaves as before.
  Layout logic is still ONE (`daySlotLayout`, `fitEventText`, `dayOccupancy`) with two markups; the PDF sheet is pinned
  byte for byte by `calendarExport.sheetGolden.test.ts`.
- **The association filter** (`calendar/agendaAssociationFilter.ts`) stores the HIDDEN ids per reader
  (`ACCOUNT_KEY.agendaAssociationFilter`, swept on account deletion). Decisions:
  [agenda-redesign](../../decisions/2026-12-18/agenda-redesign.md).

### THE PHONE AGENDA IS A LIST FIRST (2026-12-21)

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

### TWO NAMES, TWO ICONS (2026-12-21)

The associations' agenda is **Événements** / **Events** (`PartyPopper`); the personal timetable is **Emploi du temps** /
**Timetable** (`CalendarRange`), formerly "Calendrier". The person who opens the app cannot tell "the associations'
calendar" from "my calendar" when both are called calendar and both draw a calendar glyph. Routes (`/calendar`,
`/timetable`) and the `calendar_*` and `timetable_*` message keys are internal and unchanged; what moved is every
user-visible label (navigation, Menu grid, admin shortcut, association tab, search group, welcome tour, settings, SEO
descriptions, notices).

### BELOW `md` THE UNIT IS A WINDOW, NOT A MONTH - AND THE ARROWS WENT WITH IT

The schedule list drew ONE CALENDAR MONTH until 2026-09-20, which is the grid's unit wearing a
list's clothes. A grid has to be a month: it draws squares, so it needs a first and a last one. A
list has neither, and inheriting the constraint cost the reader the two things the view exists for -
opening the agenda on the 28th meant scrolling past 27 days that had already happened, and reaching
next week meant finding a month arrow (user: *"plutot que d'afficher le mois courant [...] on
affiche le mois glissant"*).

So below `md` the agenda starts at TODAY and grows forward on scroll. Four facts decide the shape,
and all four are in `agendaMonth.svelte.ts`:

| | value | why that one |
| --- | --- | --- |
| first day | `calendarDayOf(new Date())` | the day the READER is in, which at 01:00 is still yesterday's evening - a party running 23:00-02:00 is still on, and plain midnight would drop its row out from under someone who is at it |
| step | 3 months, one request | the endpoints take a RANGE; a month was never the fetch unit. At one month per scroll tick, July and August cost a round trip each to say nothing |
| horizon | `ROLLING_HORIZON_MONTHS = 12` | the range the `.ics` subscription already publishes and the backend already defaults to - the horizon the app had, now visible to the reader too |
| backwards | nothing | the past is a desktop question (user, 2026-09-20). No bidirectional scroll, so no upward scroll anchoring, so no list that moves under the thumb |

**THE MONTH NAME SURVIVES AS A SEPARATOR, NOT AS A CONTROL.** The day gutter says `12 / mar.`; in a
flow that crosses months, nothing else distinguishes 3 December from 3 January. It is a `sticky`
heading per month section, which is why each month is its own block and the card is drawn UNDER the
heading rather than around it: an ancestor with a clipped overflow becomes the scrollport a sticky
child sticks inside, and one that cannot scroll simply carries the heading off the top. `top-0` is
the top of `.page-scroll-wrap`, which begins below the mobile header.

**`focusDate` DOES NOT STOP MEANING ANYTHING, IT STOPS BEING CHOSEN BY ARROWS.** It still decides
which month `/calendar/export` exports and which month a phone turned sideways gets, so the list
reports the month crossing the top band of the viewport back through `rolling.setVisibleMonth`.
Without that the PDF button would silently export whatever month the window opened in.

**THREE THINGS THIS SHAPE OWES, EACH WRITTEN AFTER ASKING WHAT ITS ABSENCE WOULD LOOK LIKE:**

- **The chunks are merged BY EVENT ID.** The server's range predicate is an overlap, so a WEI
  running 31 October to 2 November comes back in the chunk that ends in October *and* the one that
  starts in November. Concatenating puts one id in the list twice, and a keyed `{#each}` over that
  does not paint a row twice - it throws `each_key_duplicate` and takes the page down, which this
  module has already shipped once (prod, 2026-09-14, above).
- **The observer is RE-ARMED after every step.** An `IntersectionObserver` reports transitions, and
  appending a chunk below a sentinel that never left the screen is not one - so a quiet stretch
  ends the scroll for good, on a build that works wherever the data is dense.
  `CalendarScheduleList.rolling.svelte.test.ts` pins it, because nothing else can.
- **A failed APPEND keeps the rows already drawn** and offers a retry, where a failed FIRST window
  still clears everything. The two are different: rows already on screen are still exactly what
  they claim to be, while a stale month under an error banner is a month the header is lying about.
  A stall also stops the automatic retries - an observer that re-fires on every scroll turns one
  failing request into a stream of them.

A ROTATION REFETCHES. The two shapes hold different ranges and neither answers the other's question:
turning a phone sideways mid-scroll would hand the grid a September built out of a year of events,
and turning it back would hand the list one month under a heading that promises twelve.

### WHAT THE FIRST RENDER OF THAT LIST FOUND (2026-09-22)

The rolling window shipped on 2026-09-20 with a mounting test per behaviour and **was never once
looked at**. It was, at 390x844 against the local estate, with a synthetic feed standing in because
the estate holds no events at all: the window opens on today with the day pill filled yellow, days
with nothing are not drawn, the month separator pins at the top of `.page-scroll-wrap` and hands
over at each boundary, four requests of three months each cover the horizon and stop, and the foot
then says so in words. **The rolling window itself is exactly what it claims.** Two things around it
were not.

**A RULE WAS DRAWN OVER NOTHING.** The filter card's action row holds `exportActions`, which on a
phone was then usually EMPTY: the PDF export is a right most readers do not have, and the subscribe
button was `hidden` below `sm` (`d90f06397`, June 2026). So the row rendered a 1px rule and 16px of
padding under the filter, 17px of card spent saying nothing, and it took the button's breakpoint.
Since 2026-10-01 the button is on every screen (below), so the row is too and has no breakpoint.

### THE SUBSCRIBE BUTTON IS ON PHONES, AND ITS MODAL ORDERS WHAT WORKS THERE (2026-10-01)

Reported: *no button to subscribe to the calendar on mobile*. It had been hidden on purpose since
`d90f06397` on the premise "no `webcal://` handler on phones". **Measured, that premise is half
true:**

- **Mi 9T (LineageOS 23.2, Android 16; Etar + Google's calendar sync adapter, no Google Calendar
  app), 2026-10-01:** `cmd package query-activities -a VIEW -d webcal://...` and `-d webcals://...`
  both answer `No activities found`, and `am start` of either is `unable to resolve Intent`. The
  control (`https://`) resolves the browser. So on THIS phone nothing opens the link - but Android
  is not one phone: an app such as ICSx5 registers the scheme, and the WebView cannot know.
- **iPhone: UNMEASURED.** iOS registers `webcal:` for Calendar, which turns the link into a
  subscription prompt - documented platform behaviour, not read on our hardware. `webcals:` is not
  the scheme Apple documents, and `UIApplication.open` on an unregistered scheme fails without a
  word (the opener plugin resolves regardless), so iOS is handed `webcal:` and everything else
  keeps `webcals:` (the Thunderbird cross-scheme-redirect reason in `CalendarSubscribeModal`).

So the button is drawn everywhere and the ONE modal orders by likelihood. **On a phone**: open in my
calendar app first, then the URL to copy (visible, not folded), then Google Calendar's `cid=` link
and the add-by-URL steps. **On a desktop** the order it always had. The scheme choice is
`lib/calendar/subscribeLinks.ts`, the only copy.

**THE LINK WAS NEVER ALLOWED OUT OF THE APP.** Two defects any phone would have met had the button
been visible: `opener:default` scopes `openUrl` to http(s)/mailto/tel, so a `webcal`/`webcals` link
would have been refused with `Not allowed to open url`; and the modal's `<a href="webcals:...">` was
not in `openExternal`'s `EXTERNAL_PROTOCOLS`, so in the app the click fell to the WebView itself.
`capabilities/default.json` now scopes `opener:allow-open-url` to both schemes
(`tauriCapabilities.test.ts` pins it), and the button calls `navigateExternal` directly. **Android's
opener REJECTS an intent nothing resolves** (`ActivityNotFoundException`), the one answer a WebView
gets about a handler - so that rejection is logged and shown, pointing at the copy row, rather than
leaving a button that did nothing. On the web a browser without a handler does nothing at all and
cannot be told; that is why the copy row is in view on a phone.

**Still owed:** one press on each phone in the APP - the Mi 9T should show the "no app" notice, the
iPhone should show Calendar's subscription prompt. Neither is provable without a build.

### "CAN I PUT THE CALENDAR IN APPLE CALENDAR / ON ANDROID?" - WHAT EXISTS, AND THE ONE-EVENT GAP (2026-10-01)

*A user asked it in French; the answer is in three parts.* **Feeds**: there is ONE feed route,
`GET /api/associations/calendar/feed.ics`, public, whole agenda or `?associationId=` for one
association - no per-user feed exists (a calendar app sends no identity, see the promo section).
**Subscribe** (the button, every screen): iPhone gets a `webcal:` link (Calendar's "Subscribe?"
prompt - unmeasured on hardware); Android gets `webcals:`, which resolves NOTHING on the Mi 9T, so the
modal says so and the copy row + Google's `cid=` link carry it (ICSx5 would register the scheme).
**One event** (`AddEventToCalendarButton`, in the event modal): it existed, but in the iOS app it
wrote a LOCAL `.ics` through the save dialog - into Files, not Calendar - and on Android it only
offered Google's template URL (no use without a Google account; Etar users had nothing).

**Now:** `feed.ics` takes `eventId`, keeping that one event of the window (same builder, same
`UID@canari` as the subscription, so import + subscribe never doubles it).
`eventIcsAbsoluteUrl` builds the link (one day either side of the start) and, since 2026-11-02,
carries the event's own signature `icsSig`, served with each validated event - no signature, no link
([D40 closed](../../profiles-and-access.md#d40-closed---no-event-is-published-to-an-anonymous-reader-2026-11-02)); a phone opens it in the
SYSTEM BROWSER - iOS Safari answers a text/calendar response with "Add to Calendar", Android downloads
it and the calendar app owning `.ics` takes it (Etar's `ImportActivity` resolves
`VIEW text/calendar` on the Mi 9T, measured). iOS goes straight there; Android and desktop keep the
modal, whose first row is now that link on Android. A pending event is not in the feed, so it keeps
the local file. **Owed:** a press on each phone once a build carries the backend route.

**THE GUTTER SPOKE FRENCH TO AN ENGLISH READER.** `monthFormatter` read `getLocale()`; the weekday
under it was a `new Intl.DateTimeFormat('fr-FR', ...)` built inline, per day, per render. An English
reader got `mar.` beneath "September 2026" - and the heading is the half anybody looks at, which is
why it was the half that was right. Both now take one derived `localeTag`, and the weekday formatter
is built once per locale rather than once per row, which matters on a list that draws a year.

### THE PAGE IS NOT THE OWNER OF EVERYTHING IT LISTS

`GET /api/associations/:id/events` returns the events that association **co-owns** as well as the
ones it owns - the `WHERE` clause is `e.associationId = :id OR EXISTS (co-owner row)`. So "the
association whose page this is" and "the association that owns this row" are two different facts,
and **only the row may answer the second one**. The endpoint therefore returns `associationName`,
`associationSlug`, `associationColor` and `associationLogoUrl` per event, the same four fields the
aggregated feed has always returned; `listCalendarEvents` batch-loads them next to the co-owners.

Until 2026-09-14 it did not, and `AssociationCalendarSection` filled them in from its own props. On
a co-owner's page that named one association twice on the same event - owner slot and co-owner slot
- and **`MonthCalendarGridRich` keyed its logo bands on the association NAME**, so the two entries
collided and Svelte threw `each_key_duplicate`. That is not a mis-painted logo: the page died
(production, `/associations/mitv`, one event owned by another club). The global agenda never had it,
because there the owner has always travelled with the event.

Owner + co-owners are now built once, by `eventOwners()` in `$lib/calendar/feedEvents.ts`, for the
grid's bands, the day panel and the event dialog - and every list of them is keyed on
`associationId`. **A name is a label two associations may share and a slug is a URL; neither is an
identity, and a key that can repeat is a crash rather than a cosmetic slip.**

**Display order on the grid block (2026-10-14, user).** `eventOwners()` stays owner-first (modal, labels). The block's colour segments and split logo are painted in `organiserCentred()` order instead: from three associations up the ORGANISER (the event's owner, who invites the others) is the MIDDLE band and the invited ones fill the sides in their given order; with two, the owner stays first. Screen (`MonthCalendarGridRich`) and PDF export (`calendarExport.ts`) both call it, so they cannot disagree. Bands stay equal width: the centre is not enlarged, to keep the colour segments and logo slices aligned.

**Since D39 a co-owner row means ACCEPTED** (migration 074): naming a co-organiser in the event form
asks it, and it reaches nothing - this list, its rights, its readers' agenda - until its publishers
accept. The form reads the states from `GET .../events/:eventId/co-organisers` after it opens and
sends `coOwnerIds` only once they arrived (`coOwnersLoad`), because the event's own `coOwners` names
only the accepted ones ([profiles-and-access](../../profiles-and-access.md#d39-co-organisation-as-built-2026-10-05)).

**Partner side (E2, 2026-11-03).** The form reads `GET .../events/:eventId/write-side` with the states; for a `partner` the date and the co-organiser list are neither drawn nor sent, and a "withdraw" button replaces the list ([profiles-and-access](../../profiles-and-access.md#e2-partner-rights-on-a-co-organised-event-wp-q1-2026-11-03)).

**The detail modal and the picker (2026-10-10).** The modal lists every organiser as a pill chip
(logo, name, link to its page) and, to whoever may edit the event, one quiet "n pending" line read
from the states endpoint (a reader without the right gets none: the endpoint refuses, and the modal
logs it). The picker counts `n / 4` (the owner included), stops offering associations at three picks
and says why; `coOrganiserCap.ts` mirrors the server's constant.

**Typing opens the picker's list, not only focusing (user, 2026-10-13).** Reported as "two
associations added, 'BD' typed, no suggestion - not always". An option is picked on a `mousedown`
whose default is prevented, so the field KEEPS focus through the pick, and a field that keeps focus
never fires `focus` again. The list opened on `focus` alone and every pick closed it, so after the
first pick no keystroke brought it back until the user left the field and came back. The test suite
missed it because its helper re-dispatched a synthetic `focus` before every pick, which no browser
does. The list now also opens on `input`; it closes when focus leaves the picker (a `focusout` on the
wrapper, checking `relatedTarget`) instead of a 150 ms `setTimeout` after `blur`; and a search
matching nothing says "no other association matches" rather than drawing nothing
(`EventFormModal.coOwners.svelte.test.ts` gives focus once, as a pointer does).

**UP TO FOUR ORGANISERS, AND WHAT A ROW SHOWS OF THEM (user, 2026-10-10).** The cap is four
associations in total ([profiles-and-access](../../profiles-and-access.md#d39-co-organisation-as-built-2026-10-05)).
Nothing in the interface capped at two; what LOOKED like a limit was that a pending proposal is
invisible until accepted, and that the list and day rows drew only the organiser's logo beside the
names joined with " + " in one truncating span. Those rows now draw `OrganiserFaces`: at most three
circular `AssociationAvatar` faces ringed in the surface colour, then a `+N` pill, carrying the full
list as its `aria-label` and title. The label is `eventOwnersLabel`: `A`, `A + B`, then `A + N others`
from three on (`organisersLabel`); the full list is `organisersFullList` and the detail modal.
The grid cell's tooltip lists every organiser (`eventTooltip`), and a calendar entry's SUMMARY and the share title read `title - A + B`, `A + N others` from three on (`eventSummary` client side, `organisersSummary` in `calendar-ics.util.ts` for the feed, French "autres").
**Nothing was rendered on a phone**: the stack's ring and overlap, and its look on the row's hover
background, are owed one reading.

The same fact decides what a row says: the day panel takes `ownAssociationId` (not a
`hideAssociationName` boolean) and the dialog is told `showAssociation` per event, so a row the page
merely co-owns still names, colours and badges its real owner.

### WHO MAY DEPOSIT FROM THE GLOBAL AGENDA, AND WHOSE `:id` CARRIES THE RIGHT

`POST /associations/:id/events` is guarded by `AssociationPermissionFlag.PROPOSE_EVENT` on `:id`
(`associations.controller.ts`) and by nothing else. So three kinds of caller reach it, and `/calendar`
must tell them apart because **only one of them posts through an association other than the target**:

| Caller | URL `:id` | `targetAssocId` | Why |
| --- | --- | --- | --- |
| Global admin | the target | not sent | the guard lets them through on any `:id` |
| `PROPOSE_EVENT` holder on the target | the target | not sent | the right lives ON the target |
| BDE `VALIDATE_EVENTS` holder | their BDE association | the target | they hold nothing on the target; the service reads `targetAssocId` only from a validator (`isValidator && dto.targetAssocId`) |

Until 2026-09-16 the button was gated on `canDepositEvent` - global admin or BDE validator - so an
ordinary proposer was sent to their association's page to file a request this page would have made
identically. **The client was hiding a permission the server already grants**, and the fix widens no
server rule: `canCreateEvent = canDepositEvent || proposeAssocIds.size > 0`, and the picker is
narrowed to `depositableAssociations` so a proposer can only aim at an association they hold the flag
on rather than aim anywhere and be refused. `canTargetAnotherAssociation` follows that list's length,
because a picker with one entry is a control with no choice in it.

The endpoint keys on `isGlobalAdmin() || proposeAssocIds.has(target)`, **not on `isGlobalAdmin()`
alone**: that older test sent every non-admin through `depositAuthorityAssoId`, which is `''` for a
proposer, so the request would have gone to `/associations//events`. The association's own page is
unchanged and still works - it always posted the third-column request for its own members.

## WHAT A DAY IS, AND WHERE AN EVENT SITS IN ITS SQUARE

Three rules, all stated ONCE and read by both agenda surfaces and by the PDF export. Two of them
were asked for by the user on 2026-09-16, and the third is what the first one broke if left alone.

### FOUR COPIES OF THE SAME MONTH, AND WHY THAT IS THE DEFECT ITSELF

**Two defects shipped on 2026-09-16 and both were a private copy**, which is the argument for this
section existing. The agenda has THREE surfaces - the month grid, the PDF sheet, and the day panel /
schedule list - and the first two each held their own answer to questions the third asked of a
shared module. A rule with more than one implementation does not stay wrong everywhere; it gets
half-fixed, which is worse, because the surface that was corrected proves the rule works.

| the question | where it is answered now | how many copies before |
| --- | --- | --- |
| which day does this event belong to | `eventCoversDay` / `eventCardsOnDay` / `breaksOnDay` | 3 - and only ONE took the 05:00 rule |
| how much of THIS day does it fill | `dayOccupancy` | 0 - the rule read a start hour that was not about the day |
| which squares does this month have | `monthGridDays` | 2 |
| what is written above the columns | `localizedWeekdays` | 2, disagreeing: "lun" on screen, "Lun" on the sheet |
| is this square today | `isToday` in `utils/dates.ts` | 2 |

`monthGrid.ts` holds the squares and the labels; `feedEvents.ts` holds everything about which events
land on them. **Anything the grid and the sheet must agree on goes in one of those two, and a helper
written inside either renderer is the defect, not a shortcut.**

### A DAY BEGINS AT 05:00, NOT AT MIDNIGHT

`DAY_STARTS_AT_HOUR` in [`feedEvents.ts`](../../../../frontend/src/lib/calendar/feedEvents.ts) - the
only place it is written. A party announced 23:00-02:00 is ONE evening to everybody who goes to it,
and midnight split it across two squares: the grid drew it twice, and the second square claimed an
event on a morning when nothing happens. Five is the hour campus life is actually over, and early
enough that nothing legitimately scheduled starts before it.

**THE TWO ARGUMENTS OF `eventCoversDay` ARE NOT THE SAME KIND OF THING**, and reading them with one
function is how this went wrong the first time. An event's `startsAt` is an INSTANT that has to be
assigned to a day (`calendarDayOf`, which shifts); a `day` is ALREADY a day's identity (`squareOf`,
which does not). Shifting both would have answered the 4th for the square labelled 5, moving every
event back a day - the rule applied twice, once where it belongs and once where it means nothing.
`feedEvents.test.ts` pins that case explicitly with an ordinary daytime lecture.

The value returned is still local MIDNIGHT, not 05:00: it is the day's identity, used for `isToday`
and for formatting, and every caller already reads it that way. Only the ASSIGNMENT moved.

**AND IT REACHED ONLY ONE OF THE THREE SURFACES UNTIL 2026-09-16.** `eventCoversDay` was written and
tested, and the day panel and the schedule list used it - but `MonthCalendarGridRich` and
`calendarExport` each carried a PRIVATE `entriesOnDay` cutting the month at midnight, and neither
was touched. So the evening the whole change was written for went on being drawn twice by the month
grid and by the printed sheet, which are the two surfaces a user actually looks at, while the list
beside them was right. The commit message claimed the grid was fixed; the diff never named it.

Both copies are deleted. `eventCardsOnDay` and `breaksOnDay` in `feedEvents.ts` are what the two
renderers call now, and `feedEvents.test.ts` asserts the 23:00-02:00 party stays off the following
square THROUGH that selector rather than only through `eventCoversDay`. **A rule proved on a helper
nobody paints with is not a proved rule.**

### A LONE EVENT TAKES HALF THE SQUARE, AND WHICH HALF SAYS WHEN

`daySlotLayout` in [`calendarExport.ts`](../../../../frontend/src/lib/utils/calendarExport.ts),
deciding from `dayOccupancy` in `feedEvents.ts`, which pivots on `HALF_DAY_PIVOT_HOUR` (13:00). A
square with a single event used to paint it floor to ceiling, which says nothing about WHEN. Half a
cell says "morning" or "afternoon" at a glance across a whole month, with no type at all - and a
month sheet is read at arm's length, where the times are not legible anyway. 13:00 rather than 12:00
because a midday event reads as the morning's end.

It is NOT a lone event if others are hidden behind it: a cell with one visible event and a "+N
autres" row fills as usual, because the cell is not showing one event.

**A START HOUR IS ONLY ABOUT THE DAY IT FALLS ON**, and forgetting that is what a WEI exposed on
2026-09-16. Both renderers handed the layout `startsAt.getHours()` for EVERY square a multi-day
event covered, so a Friday 18:00 departure painted the bottom half of Saturday and of Sunday too -
two days the event holds end to end, and about which its start hour says nothing.

`dayOccupancy(event, day)` asks the question from the DAY's point of view instead, and the rule it
states is simpler than the one it replaces: **a cell halves only when the event leaves half that day
genuinely free.**

| the event, relative to this square | what the square shows |
| --- | --- |
| began earlier AND ends later | `full` - one slot |
| began earlier, ends here before 13:00 | `morning` |
| began earlier, ends here at or after 13:00 | `full` |
| begins here at or after 13:00, ends later | `afternoon` |
| begins here before 13:00, ends later | `full` - it holds the day to 05:00 tomorrow |
| contained in this day, crossing 13:00 | `full` - it holds both halves |
| contained in this day, on one side of 13:00 | the half it falls in |

**A CONTAINED EVENT USED TO BE READ BY ITS START HOUR ALONE**, which made Forum Perspectives -
08:00 to 18:00, the whole of a Tuesday - paint the top half of its square and leave the bottom one
empty (user, 2026-09-23: *"quand un event est sur les deux parties de la journee, il doit prendre la
case entiere"*). The row above is the fix: a contained event is halved only when it stays on ONE
side of the pivot.

**AND THE HOURS ARE NOT RAW `getHours()`.** The page used to claim that they could be, "a property
of `calendarDayOf` rather than a coincidence" - and that claim was false in exactly the case it did
not consider. A day here runs 05:00 to 28:59, so an instant `calendarDayOf` assigns to a square may
read 00:00-04:59 on the wall clock, which is BELOW the pivot rather than eleven hours above it. A
party from 18:00 to 02:00 therefore answered `morning` for the day it had held end to end, and so
did the Saturday of a Friday-18:00 to Sunday-02:00 trip. `hourWithinDay()` in `feedEvents.ts` adds
the 24 back, and it is the only thing either renderer is allowed to compare against the pivot.

**THE RULE LIVES BESIDE `fitEventText` AND `splitLogoBands` FOR THE REASON THOSE TWO DO** - the
screen grid and the PDF export both import it, and a layout rule written in the component would be
a rule the sheet does not have. **The day number belongs to slot 0, and slot 0 no longer always
holds an event**: when the lone event is an afternoon one, the empty top half carries the number,
and the event block stops reserving `DAY_NUM_H` for it. Both renderers do this, and getting only
one of them right is a half-fix that shows up as a number drawn twice or not at all.

### CREATING AN EVENT ON THE SQUARE YOU CLICKED

`blankEventFormValues(onDay)` takes the selected day, via `daySquareDate(focusDate, selectedDay)` -
shared, because both surfaces hold that same `focusDate` + `selectedDay` pair. Having picked a day
and then being handed today's date is the form ignoring what was already said.

**The seeded hour is clamped to `DAY_STARTS_AT_HOUR`**, which is not cosmetic: seeding 02:00 on the
5th would open a form whose event belongs to the 4th by the rule above, so the grid would draw it on
the square BEFORE the one the user clicked.

## The event form - ONE component, and capabilities decide the rest

Four modals ("Proposer", "Modifier" on an association's page; "Deposer", "Modifier" on the global
agenda) were two implementations of the same form under three names, 840 and 732 lines declaring the
same six fields twice - and neither could do what the other could. They are now one component,
`$lib/components/calendar/EventFormModal.svelte`, over one module, `$lib/calendar/eventForm.ts`.

**An institution's event chooses its reach** (owner, 2026-11-13): when "Au nom de" is an institution,
the form draws the posts' `InstitutionReachPicker` (`subject="event"`, options from
`getEventReachOptions`) and "Déposer" stays disabled until a space and a public are chosen
(`canSetReach`, `offersReach`, `reachBlocksSave`). The model, the predicate and the co-organiser
rules are in [profiles-and-access](../../profiles-and-access.md#an-institutions-reach-per-calendar-event-as-built-owner-2026-11-13).

It draws its own panel rather than the shared `Modal`, and reads the keyboard the way `Modal` does:
`focusTrap` on the panel (Tab stays inside, the focus goes back when the form is gone), and a
`keydown` on the panel that stops the key and closes on Escape - one Escape, one dialog
(`EventFormModal.keyboard.svelte.test.ts`).

**What differed was never the form. It was which fields each surface may DECIDE**, so that is a
prop:

| Capability | Granted to | Effect when unset |
| --- | --- | --- |
| `canSetKind` | anyone the SERVER lets decide it: `canDeclareBreak` on the association page, `canDepositEvent` on the agenda - both are `mayValidate`, a BDE validator or a global admin | the `event`/`break` toggle is not rendered AND `kind` is not written to the payload |
| `canLinkForm` | whoever may list the target's forms: `canEdit` on the association page, `isGlobalAdmin \|\| proposeAssocIds.has(target)` on the agenda | the registration-form select is not rendered AND `linkedFormId` is not written |
| `canTargetAnotherAssociation` | the global agenda | the "on behalf of" select is not rendered AND the co-owner picker excludes the seeded owner |

**THE COMPONENT WAS UNIFIED IN 2026-09; THE CALL SITES WERE NOT, UNTIL 2026-09-14.** The agenda
passed one capability and neither `linkableForms` nor `poster`, so from `/calendar` a global admin
could edit every field of an event except its kind, its registration form and its poster - and the
server would have accepted all three from exactly that person (`assertMayDecideKind` gates `kind` on
`mayValidate`, which is who `canDepositEvent` already is). A capability the API grants and no screen
offers is a right reachable only by hand.

Two mechanics make the agenda's version work, and neither exists on the association's page because
neither has to: the form picker follows `values.targetAssociationId` rather than the page, since this
is the only surface where the owning association can change mid-form; and `canLinkForm` is decided
from the associations already loaded, because `GET :id/link-candidates` wants `PROPOSE_EVENT` on the
TARGET - a fact known here, so the control is shown where the request would succeed instead of being
sent to find out.

The poster's state and its two endpoints are `$lib/calendar/eventPoster.svelte.ts`, shared: it reads
the association and the event through getters at CALL time, which is what lets one implementation
serve a surface whose target moves while the form is open.

**A field a surface cannot see is never written, and that is the point rather than a nicety.**
`linkedFormId: null` on an update DETACHES a registration form: the agenda's form holds `''` because
it has no such input, so writing it from there would silently clear a link the association's own page
had set. `toCreatePayload` / `toUpdatePayload` take the capabilities for exactly this reason, and
`eventForm.test.ts` pins it. Every capability defaults to the NARROWEST answer, so a new call site
that forgets a flag renders the plain form rather than quietly offering a right.

The component owns the form: its values, its validation, the `saving` flag, the error line, and the
mapping of a refusal to a sentence (`calendarErrors.ts` - the date rules arrive as CODES, never as
the server's English). **The CALLER owns the endpoint**, which is the one thing the two surfaces
genuinely disagree about:

| Surface | Create | Update |
| --- | --- | --- |
| `AssociationCalendarSection` | `POST /api/associations/:id/events` on itself | `PATCH` on itself |
| `/calendar` (global admin) | `POST` on the target association | `PATCH` on the OWNING association |
| `/calendar` (BDE validator) | `POST` on their own BDE association, with `targetAssocId` | `PATCH` on the OWNING association |

An event never changes owner, so the update URL is the owning association on both surfaces.

The poster is offered only while EDITING, because the upload endpoint addresses an existing row.
That is a consequence of the endpoint rather than a policy, and it lives in the component rather than
being re-derived by each surface. Its two endpoints RETHROW into the modal's error line, since the
component that owns a line owns everything that can fill it.

**Creation is a PROPOSAL on both surfaces, and there is no caller for whom it is not** - a BDE
validator and a global admin depositing from `/calendar` land in the same queue every member's
proposal does (user, 2026-09-14). The deposit modal says so (`calendar_deposit_pending_note`) and
its button reads *Envoyer pour validation* rather than *Publier*; the badge on the `/admin/agenda`
link counts what is waiting, the deposit included. What `/calendar` still decides that the
association's page does not is WHO an event belongs to. The server side is
[social-service](../../services/social-service-associations.md#calendar-events).

## Entry kind: event vs break

Each calendar entry has a `kind`: `event` (default) or `break`. A `break` is a no-course /
vacation / public-holiday period. It is created and edited exactly like an event (with the `Type`
toggle in the event modal), and is BDE/association-managed - not tied to the national calendar, so it
matches the school's real schedule. Rendering differs:
- `event`: a card occupying an event slot.
- `break`: takes no slot and does not prevent other associations' events on those days - purely
  graphical. It is **the title written across the day at an angle** - a stamp, the way "Vacances" is
  written by hand on the sheet this one copies (user, 2026-09-23: *"remplace. Et c'est le rendu de
  tout break"*). The faint full-cell tint it replaced was invisible over a photographic background,
  which is why the hand-made sheet never used one. A break day that ALSO carries events keeps an
  accent strip along its bottom edge instead: a word rotated across two event cards makes three
  things unreadable.

**WHICH OF THE TWO MARKS A DAY GETS IS `breakMark(hasBreak, eventCount)`, EXPORTED FROM
`calendarExport.ts` AND CALLED BY BOTH RENDERERS.** The screen grid is a preview of the sheet, so
the day one of them stamped where the other striped, the preview would be lying about what prints -
and that is exactly what it did until 2026-09-23, when the screen washed every break day at 14% and
clamped its title into the bottom two lines while the sheet had already moved to the stamp. The
threshold is ONE event, not "a few": a rotated word across a single card already makes both
unreadable, which is why the two marks exist rather than one.

**WHAT THE SCREEN DOES NOT TAKE FROM THE SHEET IS THE SHADE.** `offDayShade` deepens a break day's
cell on the sheet; on screen the ground stays the `bg-cn-bg` / `bg-cn-surface` token pair, because
those two resolve per theme where a fixed ratio would not - a cell darkened 24% off a dark-mode
surface is a hole, not a day. The stamp and the strip carry the meaning on screen; the shade is the
sheet's own answer to a photograph behind it.

Breaks are excluded from the event-slot layout in both the interactive grid
(`MonthCalendarGridRich`) and the PDF export (`$lib/utils/calendarExport.ts`), but still appear in the
day panel so they remain editable/deletable.

### A SQUARE OUTSIDE THE MONTH IS NOT DRAWN, ON EITHER SURFACE

Both renderers emit the cell and paint nothing in it (user, 2026-09-23: *"on peut supprimer les
cases qui ne contiennent pas de jour"*). Dropping the element would slide the 1st onto the wrong
weekday, so it keeps its place and its size and loses its fill. On the sheet the background
photograph runs through it; on screen the card's ground does, and the month reads as a shape cut out
of the card rather than as a rectangle with grey corners.

**The screen grid rules with one right and one bottom border per cell, so the line to the LEFT of a
day belongs to its neighbour** - and an undrawn neighbour draws none. A day whose left neighbour is
out of the month therefore draws that one edge itself (`leftIsUndrawn`), which is the whole of the
change beyond deleting a fill.

## PDF export

`src/routes/calendar/export/+page.svelte` + `$lib/utils/calendarExport.ts` render a monthly A4
landscape sheet, rasterised and re-drawn as vector text by `$lib/pdf/searchableRaster.ts`. The live
preview is rendered **in-document** (not an iframe) so it uses the app's real fonts and matches the
export pixel-for-pixel.

Each slider of the settings panel is inside the `<label>` that holds its caption, so the caption
(which carries the value) is its name. `utils/rangeInputNames.guard.test.ts` reads every component
for a `<input type="range">` with no name - a label around it, an `aria-label`, or a `<label for>`.

### THE SHEET IS A REPRODUCTION, AND THE THING IT REPRODUCES IS A CANVA

The BDE did not use this export: they rebuilt the month by hand in Canva every month, and the goal
stated on 2026-09-23 was to retire that file - *"l'objectif est de ne plus avoir besoin du Canva
[...] on vise le pixel mais surtout l'esprit"*. The October 2026 design (`DAHVWmNqj34`) was measured
rather than eyeballed, and its numbers are this sheet's constants, scaled by 1080/1168: cell pitch
163.2 x 120.8 becomes `COL_GAP` 23 / `ROW_GAP` 16, the 105.92px title becomes `TITLE_SIZE` 98, the
33.79px weekday row becomes `WEEKDAY_SIZE` 31, the rotated "Vacances" becomes `BREAK_LABEL_SIZE` 22
at `BREAK_LABEL_ANGLE` -20deg.

**THREE THINGS DIVERGE FROM THE CANVA DELIBERATELY**, each on the user's answer:

| the Canva | this sheet | why |
| --- | --- | --- |
| the first row is filled with September's last evenings | those squares are NOT DRAWN - the background runs through them | the feed is one month wide; widening the fetch was refused (*"non, c'est bon"*), then the squares themselves were (*"on peut supprimer les cases qui ne contiennent pas de jour"*) |
| the day number is large, bottom-right, UNDER the event cards | small, top-left, pinned over the tile (no longer a row of its own, 2026-10-06) | *"tout doit etre lisible et rien ne doit se chevaucher"*; the outline below keeps it readable if a long title reaches it |
| no distinction for a weekend or a holiday | both recede, and a weekend IN a holiday recedes twice | *"on peut garder une distinction de fond quand meme, c'est plus lisible"*, then *"le WE et les jours de pause pourraient etre en un peu plus fonce"* |

**EVERY EVENT TITLE IS WHITE WITH A DARK OUTLINE, CENTRED IN ITS OWN TILE (user, 2026-10-06, who works in Canva).**
The old rule picked `contrastColor(tile colour)` - black above 55 % luminance, white below - so a
yellow tile had a black title and a blue one a white title, with no logic a reader could see. Now
`textOutlineCss()` gives white fill + `-webkit-text-stroke` with `paint-order:stroke fill` (only the
outer half of the stroke shows, the glyph keeps its weight) on every title AND on the day number
inside an event tile; a number on an empty day keeps `contrastColor(cellBg)`. The first title of a
cell used to sit below the centre because the day number owned a row above it; the number is now
absolutely pinned top-left and the title is centred both ways in the whole tile (each band of a
stacked cell in its own). Long titles still shrink/clamp through `fitEventText(slotH)`.
`DAY_NUM_H` remains the SCREEN grid's reserved row only.

**A SQUARE OUTSIDE THE MONTH KEEPS ITS PLACE AND PAINTS NOTHING.** Dropping the element would slide
the 1st onto the wrong weekday, so the cell is still emitted - with no background at all, which is
what lets the photograph run where September and November would have been.

### HOW MANY REASONS THIS DAY HAS TO RECEDE

`offDayShade(isWeekend, hasBreak)` in `calendarExport.ts`, exported rather than inlined. A Saturday
is off; a day inside a break is off; **a Saturday inside a break is off twice, and the two COMPOUND
rather than override** - one flat "off" colour would make the holidays and the weekends the same
object, and the point of the shade is to find the school weeks without reading a word. A floor
(`OFF_DAY_SHADE_MAX`) stops two full steps from turning a cell into a hole when `cellBg` is already
dark.

It is a rule about reading the sheet, not a colour, which is why it is exported: the day the screen
grid is asked to agree with the sheet it must agree by CALLING this, never by copying 0.24 into a
component where it will drift.

### TWO FONTS ARE THE CANVA'S AND EVERYTHING ELSE IS CANARI'S

*"La police de titre (le mois, les jours) doit etre celle actuellement choisie dans Canva, mais pour
tout le reste, les polices de Canari sont prioritaires."* The weekday row is **Chewy**, which is the
Canva's own face and is Apache-2.0. The title is **Leckerli One** (SIL OFL), NOT the Canva's Railey:
Railey is not redistributable and is not on Google Fonts, so a substitute was rendered side by side
and chosen by the user. Event titles, day numbers and the break stamp stay on Nunito.

**BOTH SHIP ONE WEIGHT ONLY, SO THE SHEET ASKS FOR `font-weight:400` EXPLICITLY.** Ask for 700 and
the raster layer gets a synthetic bold while the vector layer draws the real regular on top of it -
two different shapes at the same coordinates. Each face is registered twice for that reason: as web
CSS (`@fontsource/*`, imported by the export route alone, since the on-screen grid draws neither) and
as a static TTF for jsPDF (`@expo-google-fonts/*`, in `$lib/pdf/appFonts.ts`). `exportCalendarMonth`
names every face it draws with in its `fonts:` wait list; a face missing there is rasterised in
whatever the browser had ready.

### THE OUTLINE HAS ROOM AND THE SLOTS SUM TO THE CELL (2026-10-07)

Two defects reproduced by rendering October with two half-day events on the 13th (before/after in
`<workstation>/canari-export-preview/export-bugs-*.png`, outside the repo).

- **The outline was cut left and right.** A title is `overflow:hidden` for its line clamp, which clips
  at the padding box, while `paint-order:stroke fill` paints the stroke's outer half beyond the glyph.
  `outlineRoomCss(fontSize)` pads the title by `ceil(strokeWidth / 2)` and cancels it with the same
  negative margin, so the wrapping width is unchanged. Left and right only since 2026-10-18: a room below the last
  line let the top of the clamped next line show through it. The room is derived from `outlineWidth`, the
  same number `textOutlineCss` strokes with.
- **A grey sliver under the cell.** `floor(CELL_H / nSlots)` per slot left up to `nSlots - 1` px of the
  cell unpainted. `slotHeights(cellH, n)` returns integers that sum exactly to the cell (the remainder
  goes to the last slots) and every row, blank halves and the "+N" row included, takes the next one.
- **Resolution.** `rasterScale` went from 2 to 3 (3240 px wide instead of 2160 for the A4 page).

### THE PDF AND ITS PREVIEW DIVERGED THREE WAYS (2026-09-27)

Reported on prod for October 2026 and reproduced offline by rendering the preview and the exported
PDF of the same month side by side, then diffing them. All three causes were in the shared
searchable-raster layer, not in the sheet:

| symptom in the PDF | cause | fix |
| --- | --- | --- |
| title and weekdays in Fredoka | `pickAppFont` searched the whole stack for a name, so the fallback `'Fredoka Variable'` beat `'Leckerli One'` | the stack is read family by family, in order |
| no accent block shadow | the raster pass set `text-shadow: none` along with the transparent fill | only the fill goes; a shadow paints from the outline whatever the fill |
| "Vacances" level, not at -20deg | the vector overlay knew nothing of `transform: rotate` | the accumulated angle is read off the matrix and passed to jsPDF, start point computed in the run's own frame |

Once the shadow stays in the raster, the vector glyph must land on the pixel the browser used, so
the baseline is now MEASURED (a zero-size inline-block probe) instead of estimated at
`0.35 * fontPx`. With a photograph, logos and a split watermark the residual difference is
antialiasing at glyph edges (mean 1.7/255). One known remainder: a clamped event title may break
one word later in the raster (snapdom's foreignObject) than in the preview; `reconcile: true`
was tried and changes nothing.

### TWENTY CONTROLS BECAME SEVEN, AND NINE OF THEM HAD NOTHING LEFT TO COLOUR

*"Ce truc la est quand meme une vraie usine a gaz."* The panel is now one image picker, four sliders
(image strength, scrim, cell opacity, logo strength) and three colours (text, accent, cells).

Nine of the deleted controls were not a simplification but a consequence: the header bar, the
weekday bar and the grid rules are not part of this design, so `headerBg`, `weekdayRowBg`,
`borderColor` and `gridOuterBorder` had nothing to paint. Four more were never choices - the two
weekday label colours are one text colour, `emptyDayColor` is whatever contrasts with the cell, and
the shadow offset follows the font size. `weekdayFullNames` is gone the same way, always true
(*"supprime ce parametre [...] les conventions du Canva sont generalement les bonnes"*). `pageBg` is
derived: it only shows through where no image is set, so it is the cell colour lightened.

**THE PHOTOGRAPH'S CONTROLS EXIST ONLY WITH A PHOTOGRAPH (2026-10-05).** Image strength, scrim, vignette (radial gradient to the scrim colour, 0-100 %) and blur (0-40 px) are all hidden until an image is loaded. Blur is a CSS `filter` on the image layer alone, grown `2 x radius` past the sheet so the faded edge is clipped; vignette is a gradient, not a filter. Both default to 0, so an existing sheet is unchanged. The options are saved with the month when a space is chosen ([saved project](#a-month-is-a-saved-project-and-publishing-it-freezes-two-files)), and `resetOptions` restores their defaults with the rest. Helpers: `vignetteLayerHtml`, `blurLayerCss` in `calendarExport.ts`.

### THE PALETTE IS READ OFF THE PHOTOGRAPH

`$lib/calendar/sheetPalette.ts`, on the user's ask: *"tu pourrais faire aussi en sorte que les
couleurs de mise en valeur soient automatiquement modifiees a l'import d'une image pour que le theme
soit harmonieux."* Choosing the picture is the real gesture; hunting for the two colours that go with
it is arithmetic.

The vote is a **sum of saturation-weighted unit vectors, not a histogram**. Hue is circular, and a
histogram splits a red subject across the 0 and 359 buckets, so the one colour everybody in the room
would name comes last. Pixels below 12% saturation or outside 12-92% lightness are dropped first: a
photograph is mostly highlights and shadows, and a blown-out white corner is nominally orange.

**The text stays white and that is not laziness.** What separates it from the background is the hard
offset duplicate behind it, not its own contrast - so the one degree of freedom is spent on the
ACCENT, which flips deep on a light image and bright on a dark one. Measured in a browser on
2026-09-23: a pale pink image returns accent `#891a29`, against the `#a01f2d` a human picked by hand
in the Canva. A monochrome image returns `null` and the user's colours are left alone, which is a
real answer rather than a failure.

It runs on IMPORT only, never on reset: a reset is a request for the defaults, and quietly putting
the picture's colours back would make the button do nothing visible.

### THE SHEET ON A PHONE: NO LOGOS, AND A DOWNLOAD BUTTON THAT DID NOTHING (2026-09-29)

Reported from the app with a screenshot of the export page: *"Sur mobile, le bouton telecharger ne
marche pas et les logos des associations ne s'affichent pas."* Two independent defects on one
screen, both invisible to every gate here because both need a WebView to appear.

**The logos.** An association's `logoUrl` is stored app-relative (`/api/media/public/<id>`), and
`associationLogoSrc()` is what turns it into something a Tauri page can load - the origin is
`tauri://localhost`, whose asset server answers `index.html` for that path. `MonthCalendarGridRich`
has called it all along; `calendarExport.ts`, which draws the same logos for the preview AND
pre-fetches them for the PDF, used the raw field for both. On the web the two are identical, which
is why the copy survived. On a phone the `<img>` failed to decode with nothing thrown and nothing
logged, and the export's own pre-fetch read the shell's HTML as a **200** and inlined it as a data
URL - so a `resp.ok` check could never have caught it. Both sites go through `associationLogoSrc`
now, and `calendarExport.test.ts` pins the preview's `src`. The scanner in `apiUrl.absolute.test.ts`
was blind to it twice over: the URL is a variable, so there is no literal `/api/` to match, and the
element is built inside an HTML string rather than bound as `src={x.logoUrl}`. Because it is built
as a string, every value it interpolates - each logo `src` included - goes through
`escapeHtmlAttribute`, and `associationLogoSrc` draws only a path or an http(s) URL
([associations](associations.md), "What `logoUrl` may hold").

**The button.** `exportSearchablePdf` finished with `pdf.save()`, which is jsPDF's own object URL
plus an `<a download>` click - the exact gesture `utils/fileDownload.ts` exists to replace, and the
only path in the app that still made it ([mobile](../mobile.md)). The click dispatches and resolves,
so there is no exception, no log and no file. It hands the blob to `downloadDecryptedFile` now, which
means the agenda sheet, the trombinoscope and the carte de la vie asso all reached the OS save dialog
in one change. The fake jsPDF in `searchableRaster.test.ts` THROWS from `save()`, so a regression
fails there rather than on a device.

**Still owed: one press on real hardware.** A green suite says the blob reaches the right function;
it says nothing about the picker, and the two `capabilities/default.json` grants this depends on
(`fs:allow-write-file`, `dialog:allow-save`) are the kind that ship and install before rejecting.

### THE NOVEMBER 2026 SHEET: OUTLINES AND A PNG, NOTHING MOVED (2026-10-18)

The user sent the November 2026 PDF (autumn photograph) asking for better outlines and a PNG button
beside the PDF. **PLACEMENT IS NOT TO CHANGE (user, 2026-10-18):** a first pass moved the day number
into a row above the tiles and the logo into a slot left of the title, and was reverted - the
number stays pinned over the tile and the logo stays the centred watermark (2026-10-06). What
changed is paint only:

| seen on the sheet | change |
| --- | --- |
| days faded into the photograph | every in-month day has a rounded (8px) 2px `SHEET_INK` frame drawn OVER its content (`dayFrameHtml`); default cell opacity 58 -> 82 |
| stacked events of one day merged into one band | the 1px 10 % rule between them is a 2px 75 % one (`sheetRuleCss`) |
| the title had an outline, the empty days' numbers and "+N" none | all are white with the dark outline, in the same place and size |
| a sliver of a clamped title's next line under its last one | `outlineRoomCss` pads left and right only |

**THE FRAME IS A SETTING (user, 2026-10-18: *"les bords noirs des cases sont reglables ?"*).** Under
the cell-opacity slider: "Bordure des cases" (none / thin 1px / medium 2px / thick 3px, default 2px)
and, unless it is none, "Couleur de la bordure" (dark / light). One setting drives both the frame
and the rule between stacked events (`cellBorderWidth`, `cellBorderColor`); at none the frame goes
and the rule falls back to the sheet's old faint 1px. Saved with the month like every control
here ([saved project](#a-month-is-a-saved-project-and-publishing-it-freezes-two-files)); Reset
restores the default. The PDF and the PNG read the same options.

Open: the number can still sit on a long title in a busy cell, which the placement decision accepts;
the real November photograph has not been re-exported - the user's look is owed.

**THE PNG IS THE PDF'S SHEET.** `withRenderedSheet` is the one render path: it pre-fetches the logos,
builds the offscreen page and hands it to the PDF writer or to the PNG rasteriser, so the two files
cannot differ on layout. The PNG keeps its text in the raster, at `pngRasterScale(devicePixelRatio)` =
2 x the screen density capped at `PNG_MAX_RASTER_SCALE` 3 - the scale the PDF already rasterises at on
every device, so a PNG never costs more canvas than the PDF does. Measured on a full six-row November
with a busy photograph (desktop Chrome): scale 2 = 2160 x 1528, 4.1 MB, ~0.9 s; scale 3 = 3240 x 2292
(30 MB of canvas, under half of iOS's ~16.7 Mpx limit), 7.6 MB, ~0.5 s warm; the PDF of the same
month is 1.0 MB in ~1.2 s. Compare the carte's D8, whose A0 cost is still owed. Both files go through
`downloadDecryptedFile`, so a phone app gets the OS save dialog for either - the hardware press owed
for the PDF above is owed for the PNG too. Same gate as the PDF (`mayExport`), filename
`canari-agenda-YYYY-MM`.

## A month is a saved project, and publishing it freezes two files

Owner, 2026-12-01, on the model of the [carte de la vie asso](../../carte-vie-asso.md): set the photo
and every control, save, then publish. *"permettre aux gens de telecharger l'emploi du temps comme
certains peuvent deja le faire (pdf, png). Le bouton n'apparait pas avant que ce soit pret, il
apparait apres."* Before this, the export page held its options as page state and nothing survived
a reload: the BDE rebuilt the month from nothing every time, and only officers could download.

### What the owner decided (not to be re-asked)

- **Saved**: one project per month, covering ONE OR SEVERAL spaces (see Ownership), its photo and
  every setting, PRE-FILLED from the latest earlier month covering a ticked space. A past month
  reopens as it was saved.
- **Published**: the readers download a PDF and a PNG. **No button exists before publication**; it
  appears after.
- **Frozen**: what is published is exactly what was validated, republished by hand. The editor says
  when the published files are older than the saved settings or the live events.
- **Ownership (owner, 2026-12-16, replacing the 2026-12-01 "a month belongs to ONE space")**: a
  month's sheet covers the spaces its editor ticks, every space they may edit ticked by default,
  and is published ONCE: one PDF and one PNG attached to every ticked space, never the same file
  once per space ([decision](../../decisions/2026-12-16/one-month-sheet-for-several-spaces.md)). A
  space belongs to at most ONE project per month (the schema says so). The sheet draws the UNION of
  the ticked spaces' events ("tous ceux des espaces coches"). Whoever holds the agenda-export right
  of EVERY ticked space - the BDE `MANAGE_ASSO` standing, the carte's predicate
  (`MANAGED_CARTE_SPACES_SQL`, `poster-scope.ts`), or a platform admin - edits and publishes.

### Storage (migration 190, then 218 - additive)

| Table | Holds | Why |
| --- | --- | --- |
| `calendar_month_projects` | `id`, `month`, `settings` jsonb, `photo` jsonb (a media reference, or null); `(id, month)` is unique so a link can carry the month | the saved project |
| `calendar_month_project_spaces` (218) | `(projectId, spaceId, month)`, PK `(projectId, spaceId)`, **`UNIQUE (spaceId, month)`**, FK `(projectId, month)` to the project, FK `spaceId` to `spaces` | which spaces a project covers; the unique key is the rule "a space has at most ONE project per month" |
| `calendar_month_publications` | one row per project: `pdf`, `png` (media references), two fingerprints, `publishedAt` | the frozen files, attached to every space the project covers |

**Migration 218** copies every 190 row 1:1 (one project, one link), non-destructively. The legacy
`calendar_month_projects."spaceId"` stayed, nullable and unused, so 218 holds no DROP COLUMN.
**Migration 235** drops it (a HELD migration: it needs its approval line in
`infrastructure/migration-approvals.txt`) once 218 had shipped in stable 1.11.1 and 1.11.2; its own
commented `DOWN` block restores the nullable column, refilled with the lowest linked space, and the
218 rollback then applies as written. Nothing reads or writes the column: the service's project
insert names only `month, settings, photo`, and every read goes through the link table. The column is gone only once a stable ships 235 (a held migration, so its approval line comes first); the lead measures it on dev through a pre-release before that stable. **Measured on dev, `1.12.1-alpha.1` (2026-12-19):** 235 applied with its approved hash, the column is gone, and both dev projects keep their link rows (0 without one). The rollback is the commented `DOWN` block of the file: it copies a shared
project once per space (publication included), so the 190 shape comes back with no data lost.
`calendar-month-project-spaces.integration.spec.ts` applies 190 then 218 on a real database and
proves both ways. **There is no trigger**: a project whose every space was deleted (the link rows
cascade away from `spaces`) covers nothing and no reader reaches it; the hourly reconcile removes
it, and so releases its files.

The tables cascade from `spaces` and `projects`; **no account id is stored**, so nothing joins
account erasure. A media
reference is `{mediaId, key, iv, mimeType, size}`, rebuilt field by field by `parseSheetMediaRef`
(`calendar-month-rules.ts`), its type checked against its slot (`SHEET_MEDIA_TYPES`: a JPEG, PNG or
WebP photo, a PDF, a PNG) and its size against 64 MiB.

**The rendered files are STORED, not re-rendered per reader.** Re-rendering would make the reader's
sheet depend on the reader's fonts, viewport, the live events and the client version - the opposite
of "frozen". The sheet is rendered in a browser (`buildCalendarHtml` + `html2canvas`), so the server
cannot render it; storing the bytes the officer validated is the only way every reader gets the same
sheet (~1 MB of PDF and ~4 MB of PNG per published month).

**The bytes live in the MEDIA SERVICE, never in Postgres** (review of #4342). The first draft kept
them as `bytea` in the publication row, on the premise that the database backup is what keeps them.
That premise was false: the object store is backed up nightly too, by restic, which DEDUPLICATES -
an unchanged file costs nothing the next night - whereas a nightly `pg_dump` re-dumps every bytea
every night. And the media service already carries any size past the host's WAF limit (10 MiB per
body) through its chunked upload (`encryptAndUpload`), which removed the staged-parts table, its
two-request protocol and the 8 MiB ceiling the first draft needed. The essential is still never
lost (charter principle 2), by the backup made for files.

**Each object is encrypted by the client** (AES-256-GCM, `$lib/calendar/monthMedia.ts`) and uploaded
as `calendar-sheet-pending`, the one class only this editor names, swept by age (48 h) unless claimed.
**The key is stored server-side, in the reference**, and handed only to a caller the route admits:
the encryption is the ACCESS CONTROL of an object `GET /media/:id` serves to anyone holding its id,
not end-to-end secrecy - the sheet is a poster for every student of the space, and the server that
admits them must be able to give them the key.

**Ownership is a claim, on the booking poster's model** (`calendar-month-media.ts`, and the media
service's `CLAIM_FAMILIES`): a save citing a new photo, or a publish citing a new PDF and PNG, claims
them INSIDE its transaction under advisory locks on `calendar-sheet:<mediaId>`; the media service
moves the caller's own fresh pending upload to `calendar-sheet`, bound to `calendar:<spaceId>` (the LOWEST
ticked space id: a label, never the statement of who cites the object), and refuses anything else (400 `MEDIA_NOT_YOURS`; an unreachable media service is 503 `TRY_AGAIN`, the
write rolled back). Separate classes from the posters, deliberately: the poster reconcile releases
every claimed poster no booking cites, and would release a month's files. The class survives the
uploader's account erasure - the month is the space's.

**Release is ALLOWLISTED and comes after the commit.** A save that replaces or drops a photo, a
publish that replaces a pair, an unpublish: each releases the objects it stopped citing once its own
transaction committed, one object per transaction, under that object's lock, and **only when no row
still cites it** (`isSheetMediaCited` - the column itself is the allowlist; a photo copied to the
next month by the pre-fill is the SAME object and stays). The release route moves only a claimed
`calendar-sheet` to `ephemeral`, refusing any other class. A failed release logs at ERROR and never
fails the write. **An hourly reconcile** (`@Cron('53 * * * *')`) lists every claimed month object
and releases those no row cites - a release that failed, a commit that crashed after its claim, and
**a deleted space**, whose rows cascade away: its photos and files are released within the hour.
The orphans of a deleted space are EXPECTED (this is the path that releases them) and are told at
info; an orphan whose space still exists accuses a dead write or a failed release, at WARN - the
space is read out of the claim's binding (`spaceOfBinding`).

**The client never names a photo by id except the one it just uploaded.** A save names its photo by
SOURCE (`photoSource`: `current` keeps the month's own, `none` drops it, `YYYY-MM` takes the photo
of that saved month covering a ticked space - the pre-fill - and `{upload: ref}` cites a fresh
upload, which the save claims); the server resolves it under the locks of the ticked spaces.

**A save sets the SET of spaces, and merges (owner, 2026-12-16).** It makes the project cover exactly
the ticked spaces: an unticked space is freed (it may join another project of the month), and the
projects of the month already covering a ticked space are MERGED into one - the most recently
updated stays, the others and their publications are deleted and their objects released, because a
space has one project per month. The editor lists exactly which sheets and publications a save would
absorb (`absorbed`: each sheet's spaces and whether it is live) before it does. **Any manager of
one ticked space edits a shared sheet (owner, 2026-12-16):** a save keeps every space of the touched
projects the caller does not manage (`sharedSpaces`, shown read-only), so a manager can only add or
free spaces they manage; the platform admin manages all. There is no 409 for this case.

**Publishing is one small JSON commit.** The editor renders the PDF and the PNG, uploads both, then
`POST editor/publish` with the two references and the fingerprints; the server locks the space,
requires a saved project (409 `NOT_SAVED`) covering EXACTLY the ticked spaces and alone on them (409
`SPACES_NOT_SAVED`: save first), claims both and swaps the pair in one upsert, attached to every
covered space through the project. Readers
therefore see the old files or the new pair, never a PDF of one publish and a PNG of another.

### The sheet is the SPACES', not the editor's (review of #4342)

The events a month's sheet draws come from `GET editor/events?spaceIds&from&to` (`spaceIds`
comma-separated, a JSON array in a body): the UNION of each ticked space's feed, an event reaching
two of them counted once (`spaceEvents`). Each feed is `listAggregatedCalendarFeed` with the space
as the selection, NO viewer, and `spaceReader: true` -
what a student of that space is shown, identical for every editor. `eventReachesSpaceMatchingSql`
still withholds the events reaching only the space's staff; `spaceReader` keeps those whose reach is
its students, which the anonymous selection drops. A staff member whose own agenda reaches the space
reads the same student-facing sheet - a poster for the students, as the Canva it replaces was. **So
does every other reader the download route admits**: a member of an association, or the holder of
a read grant, whose live agenda shows them an event reserved to their association or grant, finds
the published sheet without it - the sheet carries what the space's STUDENTS are shown, nothing a
membership or a grant adds; their live agenda still shows it.

**It fails closed**: `spaceReader` lifts the anonymous restriction, so `listAggregatedCalendarFeed`
refuses it (500, logged at error) unless a campus AND a formation narrow it - never every space's
students' events (`associations.space-reader-feed.spec.ts`).

### The editor acts on what was on screen when it was asked (review of #4342)

- **A publish is a snapshot**: the space, the month, the events, the options and the photo source
  are read at the click, and nothing after an await reads the page again - the render and the two
  uploads take seconds.
- **Nothing moves while a write is in flight**: the month arrows, the saved-month chips and the spaces
  checklist are disabled while `busy`, and their handlers return.
- **A late answer never lands in another month**: a load is dropped unless it is still the one asked
  (`loadSeq`) AND for the month and the set of ticked spaces on screen; a write's answer updates the saved-months list
  but the controls only when it IS the month on screen (`applyWrittenState`). Save and Publish are
  offered only when the loaded state is the month and the ticked spaces shown (`onTarget`, keyed by `keyOfSpaces`). Ticking or unticking a space reloads the state; a ticked set that differs from the saved project's makes the draft dirty, so a publish saves first.
- **A photo that could not be decrypted refuses the publish**: the month still cites it, the sheet
  on screen draws without it, so publishing would freeze a sheet missing its photo. The editor logs
  at ERROR, shows a toast and a line in the panel, and disables Publish until the photo is chosen
  again or removed. A logo the sheet cannot fetch logs at ERROR too.

`page.monthProject.svelte.test.ts` pins both: a navigation attempted during a pending render moves
nothing and the publish goes to the month and space of the click; a photo that fails to decrypt is
shown and refuses the publish.

### Endpoints and who may call them

`associations/calendar-months` (`calendar-months.controller.ts`), every route behind
`NginxAuthGuard` - **there is no anonymous route**
([D40 closed](../../profiles-and-access.md#d40-closed---no-event-is-published-to-an-anonymous-reader-2026-11-02):
no event is served to an anonymous reader, and a sheet is a list of events).
`calendar-months.controller.spec.ts` asserts the guards of every route from their metadata.

| Route | Who |
| --- | --- |
| `GET editor/spaces`, `GET editor/months`, `GET editor`, `GET editor/events`, `PUT editor`, `POST editor/publish`, `POST editor/unpublish` | `GlobalAdminOrBdeSuperAdminGuard`, then EVERY named space (`spaceIds`) must be one the caller manages - **an unmanaged one answers 404 `SPACE_UNKNOWN`, never 403** (the carte's rule: no existence oracle); none or a malformed id is 400 `SPACE_IDS_INVALID` |
| `GET published?month` | a signed-in reader whose agenda reaches ANY space the sheet covers (`AGENDA_REACHED_SPACES_SQL`), a manager of one, a platform admin: the month's sheets (ONE per publication, with its `spaces`) and their two references, keys included; anything else gets none |

Writes take `SELECT ... FROM spaces ... FOR NO KEY UPDATE` first, like the carte. Refusals are typed
(`CALENDAR_MONTH_ERROR`, `calendar-month-rules.ts`). Settings are checked against ONE contract,
`libs/contracts/calendar-sheet-settings.json`, asserted by a backend spec and a frontend test; an
unknown key is dropped, a missing or out-of-bound one refused. The reader decrypts through
`downloadDecryptedFile`, saving `canari-agenda-YYYY-MM.pdf|png`.

### "The published version is older"

At publication the client stores two SHA-256 fingerprints (`monthProject.ts`):
`settingsFingerprint(saved settings, photo mediaId)` and `eventsFingerprint(month, events)` - the
fields the sheet DRAWS (id, title, times, kind, presentation, neutral colour, organisers' names,
colours and logos), sorted by id; a description edit does not call the sheet old. The editor
recomputes both when the saved state or the month's events SETTLE (never on a slider frame) and
names which side changed, with Republish beside it. Nothing republishes by itself - frozen means
frozen. A late answer for another month is dropped (`stalenessSeq`, `eventsSeq`, `eventsTarget`),
and Publish is disabled until THIS month's events of THIS space loaded: a failed load would freeze
an empty sheet.

### Where the button sits

`PublishedMonthDownloads.svelte`, first in the agenda page's `exportActions` snippet - so in the
desktop rail under the filters, and on a phone in the card above the list, where `focusDate` follows
the month scrolled to. It renders NOTHING until `GET published` answers a sheet for that month (no
disabled button, no placeholder); one label per sheet, which ALWAYS names the spaces it covers: a
platform admin is listed every space's sheet, and one published for the wrong space looked like
everybody's (2026-12-17). **A signed-out reader asks nothing** (no saved user id): the route has no anonymous answer,
and an anonymous `/calendar` would only collect a 401 per month. The download goes through
`downloadDecryptedFile`, so a phone app gets the OS save dialog. The officers' own ad-hoc export link
stays beside it.

### Decisions taken without asking (reversible, owner's absence rule)

- **The association filter (`?association=`) and a caller who manages no space stay ad-hoc**: the
  page works as before, with nothing saved and nothing published.
- **Unpublish exists**, behind a confirmation, as on the carte: a sheet published by mistake must be
  removable without publishing another.
- **The published PNG is rendered at scale 2** (`PUBLISHED_PNG_RASTER_SCALE`): ~4 MB.
- **Register and policy**: row C35 of the [register](../../compliance/register-of-processing.md); the
  privacy policy says the same.

### What no test covers

The SQL runs against an in-memory fake in `calendar-months.service.spec.ts` and
`calendar-month-media.spec.ts`; the real migration and queries are owed a pass on dev, as is the
claim and release round trip against a real media service. The download in the Android and iOS
apps, a real BDE photograph, and a busy month's files through the chunked upload are owed a reading
([backlog](../../device-readings-1-10-1-mi9t-last.md)).

## ICS export

`GET /api/associations/calendar/feed.ics` returns an ICS file for the aggregated agenda, optionally
filtered to one association via `?associationId=`. There is no separate per-association route - it's
the same aggregated feed as `GET /api/associations/calendar/feed` (JSON), with an ICS body instead.

`from`/`to` are optional on both routes: a "subscribe by URL" link is saved once by the calendar app
and re-polled forever with the exact same URL, so the caller can never add parameters to it after the
fact. When omitted, `AssociationsService.defaultCalendarFeedRange()` supplies a rolling
3-months-back/12-months-forward window. Since 2026-11-14 the subscription link the frontend builds
carries NO window (`agendaSubscriptionIcsPath`, the token alone), so a link saved today still shows the
coming months a year later.

## The subscription link is SIGNED, and the selector offers only the reader's own spaces (2026-10-06)

`feed.ics` refuses a campus / formation / association selection without the `sig` the server made for
it, and signs only the reader's own spaces (design and codes:
[profiles-and-access, D40 amended](../../profiles-and-access.md#d40-amended---the-selection-is-signed-and-only-the-readers-own-spaces-are-signed-2026-10-06)).
**Since 2026-11-14 the link is its HOLDER's** ([D40 re-decided](../../profiles-and-access.md#d40-re-decided-2026-11-14---the-link-is-its-holders)).
In the frontend: `requestAgendaSubscription` (`associations/api.ts`) calls `POST /api/associations/calendar/subscription`
and answers the token; `createSubscriptionLink` (`calendar/subscriptionLink.svelte.ts`) asks ONLY on
the reader's tap (`ask()`, the modal's "Obtenir mon lien d'abonnement"; opening the modal leaves no
live bearer row) and for the selection shown at that tap, and holds the token apart from that selection,
so a URL is never built from the PREVIOUS choice; `/calendar` and the association's calendar section build the URL with
`agendaSubscriptionIcsAbsoluteUrl(token)` - the token alone. `CalendarSubscribeModal` takes `signing`,
`onAsk`, `onRevoke` and `revokeStatus`: it says a link shows what its holder sees, and its revoke button,
once `showConfirm` is answered yes, calls `revokeAgendaSubscriptions` (`DELETE
/api/associations/calendar/subscriptions`); the next link is asked like the first.
`AgendaSelectionFields` takes the `reader` and offers `campusSelectOptions(reader)` /
`formationSelectOptions(reader)` - "any" plus the reader's own values - on both the modal and the PDF export.
The one-event link (`eventIcsAbsoluteUrl`) carries its own event signature (`icsSig`, 2026-11-02).

## A post links an event; the event does not link a post

`Post.linkedCalendarEventId` is the only column - there is no `linkedPostId` on
`AssociationCalendarEvent`, unlike `linkedFormId`, which the event DOES carry (see above).
`resolvePostCalendarEventLink` requires an `associationId` to set it, so a post carrying this field
is always an association post, never a personal or anonymous one - its writer is served like any
association post's (`viewerSeesWriter`: to its moderators and its writer only).

**The event's own card shows the post by asking, not by reading a column** - reported by a user
2026-09-18 after the reverse direction rendered nothing. `PostsService.findPostLinkedToCalendarEvent`
queries `posts WHERE "linkedCalendarEventId" = $1`, takes the most recent match if more than one
post ever names the same event, and runs the result through the same `shapeListRow` every other
read path does (a no-op here, since the row is always an association post). Exposed at
`GET /api/posts/calendar-link/:eventId` - the mirror of the forward lookup at
`GET /api/posts/:postId/calendar-link` - and fetched by `CalendarEventDetailModal` when it opens,
rendered as a pill beside the `linkedFormId` one when a post exists.

**Two more defects shipped in the forward direction, same report.** `listPosts` and `searchPosts`
build their rows from a raw SQL column list that never named `linkedCalendarEventId` at all - so a
post's own "see the event" pill was there right after creating or editing it (that path loads the
full TypeORM entity) and gone the moment the feed was reloaded (that path did not). And the pill's
`href` pointed at `/associations/:slug?section=agenda` - a query param NOTHING ever read
(`AssociationDetailView` had no code reading `?section=` at all) and a section name
(`agenda`) that was never this page's own name for it (`calendar`) even if something had. Fixed to
`?section=calendar&fromPost=:postId`: `AssociationDetailView` now reads `section` on mount, and
`AssociationCalendarSection` reads `fromPost`, fetches `getCalendarEventLinkedToPost(postId)` (the
forward lookup, now returning the full `AssociationCalendarFeedEvent` shape the modal renders -
association identity included - rather than the bare `serializeCalendarEvent` it used to), and
calls `agenda.openDetail(event)` directly. That call needs no month loaded: `openDetail` only ever
sets local state, so it is independent of `agenda.reload()`'s own window.

## Neutral campus events (owner, 2026-11-08)

The BDE secretary asked to put events on the agenda that are NOT branded BDE. Owner decisions: the
people who already file the BDE's events choose, when filing, "au nom du BDE" or neutral; a neutral
event shows a generic label and no association name or logo; who filed it is seen by moderation
only. **What "moderation" became, and what the UI says**: the event's STEWARDS (below) - the people
who may edit or validate it - see the owning association (`Déposé par <BDE>`), never the individual
creator's name, which no agenda surface shows anyone. The form's hint says exactly that
(`asso_calendar_event_neutral_hint`: "only the agenda's managers see which association filed it").

**The label is "Campus"** (`calendar_neutral_label`, the same word in both locales). The UI had no
better existing word: (the agenda's filter then said "Toutes les associations", which named
associations; it is now the [space filter](../../profiles-and-access.md#the-agendas-space-filter-owner-2026-11-10))
and "Campus" is already the axis of the spaces model (a reader's campus) and of the public feed
selection. It is also the word the server can write itself, untranslated, in the anonymous `.ics`
(`NEUTRAL_EVENT_LABEL`), which has no locale.

### The BDE stays the owner; only the presentation changes

**Stored as a flag, not as an event without an association**:
`association_calendar_events.presentation` (`association` | `neutral`, migration 144, default
`association`). `associationId` stays the BDE, so every path that keys on it keeps working with no
new branch: edit and delete rights (`assertMayWriteEvent`: PROPOSE_EVENT on the BDE, the BDE agenda
right over it, or a platform admin), the validation queue and its proposal notice
(`notifyEventValidatorsOfProposal`), the audience (`eventVisibleToViewerSql` reads the owner's
rules, so a neutral event reaches exactly the BDE's spaces), the date-move demotion and its notices,
and the account erasure of `createdBy`. An event with NO owner would have needed a second answer to
each of those questions; a flag needs one answer to one question - what a reader is told.

**Who may file one**: the route already demands PROPOSE_EVENT on `:id` (the right that files the
BDE's events; a BDE validator depositing through `targetAssocId` is the other existing way in). The
service adds `assertNeutralPresentationAllowed` (`event-presentation.ts`): the OWNER must be a BDE
(`Association.isBDE`, read from `spaces`), else `CALENDAR_NEUTRAL_NOT_A_BDE` (403). Editing and
deleting it later is the same rule as for any event of the BDE, and changing the presentation is the
organiser side's only (E2, `partnerOrganiserOnlyRefusal('presentation')`).

**What a neutral event may not carry**, each a typed 400 the form translates (`calendarErrors.ts`):

| Refused | Code | Why |
| --- | --- | --- |
| a co-organiser (asked or accepted) | `CALENDAR_NEUTRAL_NO_PARTNERS` | each is a named association on the event, and the partner's own proposal names the organiser |
| a linked registration form | `CALENDAR_NEUTRAL_NO_FORM` | the form page names its association; migration 144 holds this one as a CHECK too |
| a post linking it | `CALENDAR_NEUTRAL_LINKED_POST` | the post is published in the BDE's name; refused both ways - linking from the composer (`resolvePostCalendarEventLink`) and turning a linked event neutral |

Turning an existing event neutral NEVER withdraws its partners or detaches its form silently: the
form leaves both fields unsent while neutral is chosen, and the server refuses until they are
removed by hand.

**The link and the switch are serialised, not reconciled.** The post write resolves its link INSIDE
its own transaction, reading the event row `FOR SHARE` (`PostsService.saveWithEventLink` ->
`resolvePostCalendarEventLink(..., manager)`); the presentation switch holds the same row
`FOR NO KEY UPDATE` (`withEventLock`) while it asks whether a post links it. The two locks conflict,
so whichever commits first is seen by the other and the second is refused with
`CALENDAR_NEUTRAL_LINKED_POST`. (A check made before the post transaction, as first built, left a
window where both passed: the switch's EXISTS could not see an uncommitted post.) Only a link SET or
CHANGED is checked: the edit form sends the current link with every edit, and an unchanged one is
already committed, so the switch sees it - re-checking it made a post uneditable once its event was
rejected or deleted. Both orders are run against PostgreSQL in
`posts/calendar-link-lock.integration.spec.ts`. The three post
readers then STATE the rule rather than heal a breach of it: the two forward ones
(`findCalendarEventByLinkedPost`, `findValidatedCalendarEventSummary`) and the reverse one
(`findPostLinkedToCalendarEvent`, `GET /posts/calendar-link/:eventId`, which joins the event) read
`presentation = 'association'` only, and the detail modal does not ask the reverse one for a
neutral event.

### Who is told the owner - the stewards - and what everybody else receives

`presentEventsToViewer` is the ONE exit of every listing a reader receives: `listCalendarEvents` (an
association's agenda), `listAggregatedCalendarFeed` (the agenda, the JSON feed, the `.ics`, the
one-event `.ics`) and `listPendingCalendarEvents` (the queue). A reader is a **steward** of a neutral
event exactly when they may WRITE it (`assertMayWriteEvent`): a platform admin, PROPOSE_EVENT on its
owner through `mayActOnAny` (the member bitmask AND the BDE `MANAGE_ASSO` super-admin - the three
tiers of `mayAct`), or the BDE agenda right over it (`associationsUnderBdeAgendaRight`). So a
`MANAGE_ASSO`-only BDE member who files a neutral event sees it and edits it; nobody may edit a row
they are shown masked. "The creator is visible to moderation only" costs no new predicate. For everybody else, anonymous
readers included:

- the row is **masked**: `associationId` `''`, `associationName` and `associationSlug` `''`,
  `associationColor` and `associationLogoUrl` null, `createdBy` `''`, `validatedBy` and `rejectedBy`
  null, `coOwners` `[]`; `presentation: 'neutral'` is what the client draws "Campus" from, never the
  blanks;
- on the OWNER's own agenda (its page, or the global agenda filtered on it, `listedFor`) the row is
  **not listed at all**: a list of "the BDE's events" names the owner as surely as a field.

The stewardship costs two batched queries, so it is asked only when the page holds a neutral event.

**What masking cannot hide, inherent to "the BDE stays the owner"** (accepted with the design, not
defects): the audience is the BDE's, so (1) a neutral event reaches exactly the readers of the BDE's
spaces, and a route readable by BDE membership only tells its reader the event is the BDE's; (2) on a
campus with ONE BDE, the campus `.ics` holding a neutral event says which spaces, hence which BDE,
it serves; (3) the pending queue (`GET calendar/pending`) lists an association's pending events to
its own members who may open it, so a BDE member there who is no steward receives a neutral row
MASKED, yet knows it is the BDE's by the queue it came in.

### The colour of neutral events is the BDE's choice (owner, 2026-11-14)

Every neutral event used to wear one accent derived from the fixed key `campus`, which rendered an
ugly yellow on the month grid. Each BDE now chooses it ("Réglage du BDE"):

- **Stored** on the association: `associations."neutralEventColor"` varchar(7), nullable, migration
  171 (additive, idempotent, a `#rrggbb` CHECK added NOT VALID then validated). NULL is the derived
  accent, so nothing changes until a BDE chooses.
- **Written** through `PATCH /associations/:id` as the field `neutralEventColor`, placed in the ONE
  table `UPDATE_FIELD_RIGHTS` (server and client mirror) under `EDIT_PROFILE` - the right that already
  edits the association's colour and logo, so a non-holder is refused by the existing per-field
  check. The service refuses a VALUE on a non-BDE (`CALENDAR_NEUTRAL_COLOUR_NOT_A_BDE`, 403; a clear
  is let through, so an association that stopped being a BDE can drop the colour its past events
  wear), refuses a colour equal to the association's own `color`, either field changing
  (`CALENDAR_NEUTRAL_COLOUR_IS_THE_BDE_COLOUR`, 400 - `color` is in every member read and paints
  the BDE's own events, so equal colours would name it; the form disables that swatch and says so
  before sending), accepts
  `#rrggbb` only (the association colour's `@Matches`), clears on `""`/`null`, logs `[ASSO]` on a
  change. The field is NOT in the association projection (`toAssociationView`): a member read that
  carried it would let anyone match a masked event's colour to the BDE (review of #3539). The
  settings form reads it from `GET /associations/:id/neutral-event-colour` (EDIT_PROFILE), gets it
  back in `PATCH :id`'s answer only when it wrote it, and sends it only when it changed.
- **Carried** on each neutral row as `neutralEventColor` (`neutralColourOfRow`: the owner's value on a
  neutral row, `null` on every other row so an association event never discloses it). It SURVIVES
  `maskNeutralEvent`, deliberately: it is the one thing a reader needs to paint the event.
- **Painted** by `eventOwners`' neutral identity, the single list every surface reads (month grid,
  day panel, schedule list, detail modal chip, PDF/PNG export), so there is no per-surface copy. The
  month grid takes it as the cell's fill and still draws NO watermark (#3823); the day panel, list
  and modal chip tint their `NeutralEventMark` disc with it (white icon), and keep the muted disc
  when the BDE chose nothing - a colour derived from "Campus" is what that mark refuses.
- **UI**: `EditProfileTab` shows "Couleur des événements Campus" (presets, `ColorPicker`, reset) on a
  BDE only.

**Accepted limit of the owner's choice (masking)**: the colour is a per-BDE value readable by every
reader of a neutral event. On a campus with TWO BDEs that chose different colours, a distinctive
colour is a fingerprint of which BDE filed an event. This sits beside the limits above (the audience
already tells a reader the BDE's spaces; one BDE per campus is unmasked by the `.ics`) and adds
nothing on a campus with one BDE. The `.ics` carries no colour. Readers learn the colour, never the
BDE's id, name, slug or logo, and no member read lists the colours against the associations (only
the EDIT_PROFILE holders of the BDE read its own; a BDE member who is no steward still learns it
from its BDE's masked rows in the pending queue, as that queue already tells them whose rows they
are). Not an owner answer: the lead's reversible call,
recorded in [the decisions of 2026-11-14](../../decisions/owner-decisions-of-2026-11-14.md#the-colour-of-neutral-campus-events-3539).

### Every surface that names an organiser, checked

| Surface | What it shows for a neutral event |
| --- | --- |
| month grid cell (`MonthCalendarGridRich`) | the BDE's chosen colour (else the derived "Campus" accent) only: no logo watermark and no initials, as on the export (the cell kept its watermark after #3455 and wore a translucent "CA" until 1.7.1, owner 2026-11-18; `MonthCalendarGridRich.neutral.svelte.test.ts`) |
| day panel, schedule list (`eventOwners`, `eventAccentColor`) | one identity "Campus", key `campus`, no logo, drawn with `NeutralEventMark` (a generic calendar icon in a muted disc, never the orange initials an avatar falls back to, owner 2026-11-13; the disc wears the BDE's chosen colour when there is one), the accent the BDE chose or else one derived from that key - the same for a steward, who receives the owner but is shown what readers see |
| detail modal | a "Campus" chip (the same `NeutralEventMark`, tinted with the BDE's chosen colour when there is one) that links nowhere; the share / add-to-calendar source URL is `/calendar` |
| `.ics` (subscription and one event) | `SUMMARY: <title> - Campus`, `URL: <site>/calendar` |
| PDF / PNG export (`calendarExport.ts`) | the colour band only (the BDE's chosen colour, else the derived "Campus" accent): no logo watermark, no initials, no mark, no missing-logo warning |
| pending queue (`/admin/agenda`) | "Campus" and, for a steward, "Déposé par <BDE>"; a masked row offers no association link and no delete |
| post composer's event picker | neutral events are not offered (`listLinkableValidatedCalendarEvents`) |
| notifications and pushes | unchanged and safe: every event notice (`event_proposed`, `event_validated` / `updated` / `deleted` / `rejected`, the reopen notices) goes to the BDE's own proposers or to its validators - stewards - and carries the TITLE only |
| engagement openings (WP-4, not built) | **when built**, a neutral event is NOT an opening "of the BDE": no follower of the BDE is told under the BDE's name. If it is announced at all, it is to the event's audience as "Nouvel événement sur le campus", with no association ([engagement](../../engagement.md#d-openings-for-followers---one-notice-never-two)) |
| SEO / public share card | none exist for an event (`/events` is an empty page; no event is published to an anonymous reader except through a signed `.ics`, which is masked) |

**Owed on the phones** (after a pre-release): filing a neutral event from the BDE's page and from the
global agenda on the Mi 9T and the iPhone 12; reading it as a student account (no BDE name, logo,
link or creator anywhere on the grid, the list, the detail modal, the add-to-calendar sheet);
reading the BDE's page as a student (absent) and as the secretary (present, "Campus", editable,
deletable); the subscribed `.ics` on the iPhone showing `- Campus`.

## HOW FAR BACK THE AGENDA GOES: THE READER'S OWN PROMO (2026-09-20)

*"ce serait bien de mettre une limite pour remonter sur l'agenda en regle generale, comme on a une
limite pour les posts (quelqu'un de la promo X ne peut pas voir avant aout X je crois)"* (user).
They remembered it exactly: the posts feed has cut its history at `${promo}-08-01` for a long time,
and the agenda never did - so a first-year could scroll the grid back into a school they had not
joined.

**THE RULE IS NOW ONE FUNCTION, AND THE FEED IS ITS SECOND CALLER**:
[`promo-visibility.ts`](../../../../apps/social-service/src/common/promo-visibility.ts) in
social-service, next to `user-blocks.ts` and for the same reason. It answers one question - what date
does this reader's history start at - and returns `null` for the three cases that have no answer: a
global admin, an anonymous reader, and a viewer whose row carries no promo.

**IT APPLIES TO BOTH CALENDAR READS, AND THAT IS NOT OPTIONAL.** `GET /calendar/feed` (the aggregated
agenda) and `GET /associations/:id/events` (an association's own tab) return the same rows through
two query builders. A limit only one of them honours is not a limit: the other route lists the same
events, takes the same `from`/`to`, and is already called by the same page. Both take a
`CalendarViewer` - `{ userId?, isGlobalAdmin? }` - built by the controller from the `x-user-id` and
`x-global-admin` headers nginx forwards.

**THE COLUMN IS `startsAt`, NOT `createdAt`.** What a reader means by "how far back does the agenda
go" is the date of the event; the day somebody typed it in answers a different question. This is the
one place the agenda's rule differs in shape from the posts feed's, which cuts on
`COALESCE(scheduledAt, createdAt)` because a post has no other date.

### It is a RELEVANCE limit, and calling it anything else would be a lie

The aggregated agenda is a **public** route, and its `.ics` twin is subscribed to by calendar apps
that send no identity and never will - so an event before the cutoff was never secret, and the `.ics`
feed carries no cutoff at all. That is not a hole in a security control; it is the absence of a
security control that was never claimed. **Anything that must be SECRET is refused by a guard.**
Writing this down is the point: a reader who believed the cutoff was confidentiality would find the
`.ics` route and file a P1 against a mechanism working as designed.

### The arrows are NOT clamped, and that is a decision

`createAgendaMonth` is the one implementation of "which month am I looking at", so a clamp would be
cheap to write - and it would put the rule in a second place, on a client that would then have to
fetch the viewer's promo and agree with the server about August. The posts feed does not clamp
anything either: it simply ends. Paging back past the cutoff shows empty months, which is what the
end of a history looks like. **What would make a clamp free is the feed answering with an envelope
that names its own floor** - one number, derived server-side, with nothing to drift. Nobody has asked
for it.

### What no test covers

Every test here is a unit test over a query-builder stub: they prove the clause is built, with the
right column and the right date, and that it is absent for an admin and for an anonymous reader.
**Nothing has run this against a database**, so the `::timestamptz` cast is asserted as text and not
as a plan. The population it will meet is also unmeasured - how many events on prod start before the
cutoff of a current promo is one `GROUP BY` nobody has run.

## THE PUBLIC FEED PER SELECTION (D40, 2026-10-05)

`calendar/feed` and `feed.ics` accept `?campus=` / `?formation=`; see
[profiles-and-access](../../profiles-and-access.md#d40---the-anonymous-agenda-per-selection-as-built-2026-10-05).
A bare anonymous feed is refused (400); the subscribe modal and the PDF export page therefore carry a
campus/formation selector (`AgendaSelectionFields`), defaulted from the reader's own spaces.

## A post's event chip opens the global agenda on the event (2026-11-13)

`PostCard`'s "Evenement : ..." chip links to `/calendar?fromPost=<postId>` (`postEventHref`). `/calendar` resolves the post through `openEventLinkedToPost` (`lib/calendar/postEventLink.ts`, shared with `AssociationCalendarSection`, which still honours old `/associations/<slug>/calendar?fromPost=` links): month grid moves to the event's month, then the detail modal opens, REGARDLESS of the space or association filter; no visible event means the plain agenda (debug line). The URL keeps `fromPost` on close, as the association section always did.

## A notification or a push opens the agenda ON its event (2026-12-17)

Owner's reading on 1.11.1: tapping "X a publie un evenement : Maraude" (`event_open`, `postId` = the EVENT) landed on `/calendar` at the current month and not on the event. ONE mechanism now serves the bell, the notifications page, and the web, Android and iOS push taps: **`/calendar?event=<eventId>`** (`calendarHref`, `CALENDAR_EVENT_PARAM` in `lib/posts/notificationTarget.ts`; the push says `fr.emse.canari://calendar?event=<id>`, read by `appRouteForDeepLink`).

- **The page** (`routes/calendar/+page.svelte`) asks `GET /api/associations/calendar/events/:eventId` through `openEventById` (`lib/calendar/postEventLink.ts`, sharing `showEvent` with the post chip): the grid moves to the event's month, the agenda reloads, the detail modal opens, whatever the space or association filter. A tap while the agenda is already open does the same (`afterNavigate`). Nothing is opened, a short toast says so (`calendar_event_link_unavailable`) and the agenda loads as usual when the server shows the reader nothing. The parameter is SPENT once read (`replaceState` drops it), so a reload or a return never reopens a closed detail or repeats the toast, and tapping the same notice again is a new navigation that opens it again; Back returns to where the reader came from. Only a uuid is ever written into the link (`isUuidLike`), and a typed non-id (the server's 400) is treated like the 404, without a warning.
- **Visibility is the server's** (`AssociationsService.findCalendarEventForViewer`): the same `listAggregatedCalendarFeed` the agenda reads, narrowed to the event id and to its own instant (plus or minus 1 ms: the column holds microseconds, a JS Date does not), so the audience, promo cutoff, neutral masking and the pending rule are the agenda's, with no second copy. Deleted and not-visible are the same 404; pending events come back to whoever the feed returns them to.
- **Which rows name an event.** `event_open`: `postId`. `event_pending`, `event_pending_coorganiser` (parties), `event_coorganiser_accepted`: `meta.eventId`, already written for the bell's gate. `event_validated` and `event_updated` now write `meta.eventId` too (no migration: `meta` is JSON). `event_rejected` and `event_deleted` have no event left and keep the plain agenda; the validators' rows (`event_proposed`, `audience: validators`) keep the validation queue. A row stored before this, with no `eventId`, keeps the plain agenda: the event is never guessed by title.
- **The push** carries `eventId` in its data beside `action` (the id of an event is not content: `postId` and `associationId` already travel); `socialDeepLink` writes the `calendar?event=` link when `action` is not `proposed` and an id is present. Both native platforms already open the server's `deepLink` verbatim (`post/<id>?comment=` precedent), so no native change. A build from before this reads the host `calendar`, ignores the query and lands on the agenda, as before.

A PostgreSQL spec (`calendar-event-by-id.integration.spec.ts`) pins the rules: promo cutoff and out-of-space both 404, an accepted co-organiser's door, a masked neutral event, a multi-day event, microseconds, a pending event shown to a proposer only.

## Association filter menu lists only active associations (2026-12-21)

The "Associations" filter menu (and the "..." sheet on a phone) lists only associations that own or co-own an event in the period on screen, derived client-side from the loaded events BEFORE the hide filter (`associationsWithEvents`, `lib/calendar/agendaAssociationFilter.ts`): it is what would show if nothing were hidden, so a hidden association with events stays listed, unchecked, and one without is not listed while its hidden choice is kept. With none to list the menu shows a short empty line.
