# Calendrier: the arrows move by a week, and flank the week strip on a phone

Owner, 2026-12-21, phone: "Les boutons droite/gauche devraient changer de semaine, pas de jour, et etre de part
et d'autre au dessus du calendrier". Charter principle 7 (simplicity), [principes](../../../principes.md).
Choices below are the lead's and reversible.

1. **One rule for every view: previous / next moves by ONE WEEK** (`stepAnchor` in `timetable/timetableLogic.ts`,
   unit-tested). Found while checking: the desktop Semaine and the Liste already moved by 7 days; only the phone
   Jour moved by one day. Now Jour moves the selected day by -7 / +7, so the same weekday stays selected. The Mois
   view keeps its own meaning (one month, to its first day) since a week is not a step of a month grid; its arrows
   keep the plain "Precedent" / "Suivant" names, the others are named "Semaine precedente" / "Semaine suivante".
2. **Phone Jour: the arrows sit at the two ends of the week strip**, on the strip's own row
   (`[<] L M M J V S D [>]`, ghost icon buttons at the 2.5 rem tap size). Measured at 390 px: the strip keeps 264 px
   (about 37 px a day), nothing truncated, no horizontal scroll. The date title and "Aujourd'hui" stay on the row
   above; "Aujourd'hui" is the only control left in the page toolbar in that view.
3. **Swipe**: the strip has none. The swipe on the day's grid keeps moving by one day: it turns the page of the
   content under the finger, the arrows turn the week. A touch on a strip day still selects it.
4. **Design pass (phone)**: the day strip, the tabs and the grid keep the page's `space-y-3` rhythm; the empty day
   now carries the faint calendar icon of the app's one empty state instead of a lone line floating in the page.
   Bigger items are proposals, not built: the shared `PageHeader` bottom margin (1.5 rem) is generous on a phone,
   and the title row could share its line with the "Aujourd'hui" button.
