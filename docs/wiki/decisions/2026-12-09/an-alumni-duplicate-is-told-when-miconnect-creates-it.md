# An Alumni duplicate is told to the admins when MiConnect creates it, never when a page is opened

Owner, 2026-12-09: the "Doublon Alumni a rattacher" notice reached him only after he opened
`/admin/alumni-duplicates`, and "il ne doit donc pas y avoir de verification reguliere". Canari found
a duplicate at only two moments: the sign-in that creates its Canari account, and the admin page's
reading. A person who signs in through Alumni on a sibling site creates the MiConnect account and
never a Canari one, so neither moment came.

**Decision: event-driven, no poll, no timer.** MiConnect pushes the creation, as it already pushes a
completed merge (D54). The enrolment flow's login stage records an Event
`custom_alumni_account_created`; a rule sends it once through a webhook to
`POST /api/hooks/miconnect/alumni-account-created`; core-service runs the existing flag path for that
uuid. One path, one eligibility rule, one durable once-per-duplicate (`announcedAt`): idempotence
comes from durable state, termination from the event, never from a clock.

- **The page reading stays as the witness, and never tells (owner, 2026-12-09, review).** A duplicate
  that only the reading flags is flagged (so the page and the badge show it) and logged at warning,
  because a fallback is a signal (a lost push, or no candidate yet at creation); its notice stays owed
  and goes out only from the event path (a later push for that account, a sign-in), exactly once
  (`announcedAt`).
- **A failed handling is a 503, so the sender retries.** The hook answers `503 { outcome: 'failed' }`
  when the flag failed or the admins could not be told (classified by the outcome type, never a
  message); a replay then finds the flag `known` and flushes the owed notice. authentik's webhook
  transport sends through the notification-transport task, which, as far as its source is remembered
  (NOT verified against the pinned 2026.8.6, whose source is not in this repository), raises on any
  non-2xx and retries a bounded number of times with backoff; `send_once` only means one notification
  for the rule instead of one per user, not "never retry". The retries are few, so a long outage can
  still exhaust them: the durable net is the owed `announcedAt` flushed by the next event, and the
  warning of the page reading. Verify the retry on the test stack in the reading below.
- **Charter principle 3 (your attention is not for sale)** is unchanged: admins only, once per
  duplicate. Principle 2 (the essential is never lost) is why a lost push is still caught.
- **Rejected:** a periodic reconciler (a clock, and exactly the "regular check" refused), and
  polling MiConnect for new `alumni-` accounts.
- **Owed:** a reading on the deployed blueprint, [backlog](../../backlog.d/alumni-merge-sso-window-and-notices.md#p2---read-the-alumni-account-created-push-once-its-blueprint-is-applied).

Mechanism: [profiles-and-access](../../profiles-and-access.md) (D59) and
[admin](../../frontend/modules/admin.md).
