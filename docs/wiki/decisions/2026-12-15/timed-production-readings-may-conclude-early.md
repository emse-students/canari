# The timed production readings may be concluded early

Owner, 2026-12-15. Charter principle 2 (the essential is never lost), [principes](../../../principes.md).

The admission 14-day reading and the push G6 7-day reading may be concluded before their window ends
if the interim measure is very satisfying. The lead takes them; the verdict of each entry is written
by the measure, not by this page.

## The interim readings taken the same day (lead, read-only, ~16:10 UTC, counts only)

- **Admission, readings 1 to 3: CONCLUDED early, at 9 of 14 days.** Entrant kinds since 2026-12-06: 0
  rows; gate-no-leaf and gate-unread since 2026-12-06: 0 rows; new-person in group conversations since
  2026-12-06: 0 (read before subtracting the pre-038 list; zero needs no subtraction). The whole
  `uninvited_entries` table holds 2 rows ever (`unvouched-device`, week of 2026-11-23; `direct-peer`,
  week of 2026-12-07); the `direct-peer` row proves the member-side writer works. Owner: very
  satisfying. The re-arm (slice 5) is unblocked on that basis
  ([entry](../../protocols/admission-fix-forward-slice-5.md)).
- **Push G6: NOT concluded.** 1.5 days since the 2026-12-14 11:32 UTC switch, all wakes android.
  `message/visible`: 374 woken, 362 served, 3.2 % unfetched, above the 1 % threshold (2026-12-14
  1.32 %; 2026-12-15 6.1 % on an incomplete day); `message/silent`: 762 woken, 736 served, 4 gone.
  The 7-day window continues to about 2026-12-21; above 1 % over the week the switch goes back to
  `full` ([entry](../../backlog.d/push-payloads-content-free-push.md)).
