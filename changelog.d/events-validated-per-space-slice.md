### Added - an event is validated per space slice, and a date move puts every decision back to pending

The new table `association_calendar_event_decisions` carries one decision per governor of an event's spaces; existing validations and refusals are backfilled by a held migration (261), the agenda, the `.ics` feed, the queue and the validators' notices read the slices ([spaces-and-audiences-reform](docs/wiki/spaces-and-audiences-reform.md#44-as-built-wp-e-2026-12-28)).
