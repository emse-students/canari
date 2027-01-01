# Bench seats on dev (a signed-in test account)

**Purpose.** The screens a seat or a series opens, readable on `dev.canari-emse.fr` by the lead's bench account, with nothing about
that account in the public repo. The seed itself is [dev-environment](dev-environment.md#the-data-a-fictional-seed-and-nothing-from-production).

**Why it is not in `seed.sql`.** The seed holds no account of the testers: their rows are born at first sign-in, under an OIDC subject
the repository never names. `tools/dev-seed/bench.ts <subject>` therefore prints idempotent SQL for ONE signed-in account, and nothing
generated is committed.

**What it grants** (every row fictional, ids derived from public strings, the same `uuid()` as the seed):

- a seat in `BDE Fictif` holding `POST_AS_ASSO`, `PROPOSE_EVENT`, `VALIDATE_EVENTS` and `MODERATE`: the republish dialog (republish the
  public `Fanfare Fictive` post as the BDE), editing an event of the BDE, and the mute dialog on the people of the BDE's space
  (`/admin/moderation`, or a person's moderation tab; a BDE moderator may mute a person of its spaces);
- one VALIDATED weekly event of the BDE created by that account, four sessions from tomorrow, so the occurrence editor opens on a
  session with no pending event to validate. The rule's weekday is computed in SQL from the start's own Paris date, so the first session
  is always on a weekday of the rule whenever it runs.

**What it does not build.** A community with a channel (the poll composer): communities are MLS, and rows without a key-distribution
group are unreadable ([seed](dev-environment.md)). The tester creates one through the app.

**Run it** (once per reset, after the account has signed in on dev; `DEV_PG` is found by the compose label as in the admin grant of
[dev-environment](dev-environment.md#the-data-a-fictional-seed-and-nothing-from-production)):

```sh
bun tools/dev-seed/bench.ts <subject> | docker exec -i "$DEV_PG" \
  sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d auth_db'
```

The operator picks `DEV_PG` by the compose label (project `canari-dev`); the script names no host. Inside one transaction it raises first when the seeded `BDE Fictif` row is absent (so a non-dev database fails before any insert), then when the `users` row of the subject is absent. A second run keeps the seat and moves the event's
window to tomorrow. A subject is refused unless it is 1-255 characters of `[A-Za-z0-9_.:@-]`.

**Checked by** `tools/dev-seed/bench.test.ts`: columns and required columns from the entities, the flag bits from the enum, the weekday
read from the start, only guarded idempotent INSERTs, a literal-closing subject refused.
