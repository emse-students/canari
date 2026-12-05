## Reading owed - the MiConnect editor token's narrowed write path, on production

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

Built: the editor role no longer holds a global write right on users; its one write path is the flow
`miconnect-profile-write`, whose policy writes `name`, `attributes.profile` and the merge-mark keys on
person, non-superuser accounts and refuses everything else; `editor-reach.sh` reports, daily against
production, any grant beyond the released blueprint and any write the account authored outside that
path ([authentik](../infrastructure/authentik.md#the-profile-editors-one-write-path-181)). CI proves
each refusal by using the token (`test-profile-editor.py`).

The reading that closes it, after the stable that ships it (`1.8.1`): the stable's blueprint apply prints a `REVOKED`
line for the role `miconnect-profile-editor`; the next `drift` run's editor-reach step is green
on production; and one admin profile correction made from Canari on production lands (a
`[PROFILE_WRITE] written` line in the MiConnect worker log, the profile changed in Canari).

**2026-12-02: PARTIAL.** The drift run of 2026-11-30 (scheduled workflow, "What the host runs against what was released") ran the editor-reach check against production and printed `EDITOR-REACH-OK`. Production's MiConnect worker log holds no `[PROFILE_WRITE]` line in the last seven days, so the third condition (one admin profile correction made from Canari on production lands) was not observed: producing it is a production WRITE, which the web lane does not take. The `REVOKED` line of the stable's blueprint apply was not re-read. Stays owed to the owner or to the next real profile correction.
