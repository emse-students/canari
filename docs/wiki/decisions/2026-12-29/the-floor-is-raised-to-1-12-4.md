# The client floor `minClientVersion` is raised to `1.12.4` on both estates

Owner, 2026-12-29, asked whether to raise the floor once both stores serve `1.12.4`: *"Oui, releve a 1.12.4"*.
Both stores served `1.12.4` that day (Google Play production, code `101200499`; the App Store version, released
2026-12-28), so [the floor rule](../../legacy-compatibility.md#the-floor-rule-raised-when-both-stores-serve-the-latest-update-owner-2026-10-24)
applies. The lead raised it on production and on dev and read `"1.12.4"` back from `GET /api/version` on both.

What it unblocks is the table [Entries `1.12.4` retires](../../legacy-compatibility.md#entries-1124-retires-the-floor-raise-of-both-estates-2026-12-29),
the `push` constant of `GET /api/version` and the native server-wording arms
([push payloads](../../protocols/content-free-push-2026-12.md#15-no-full-push-exists-any-more-owner-2026-12-27)), and the flips of
`COMMUNITY_INVITE_NAME_WRITER_ENABLED` and `SEALED_STATE_EVENT_ENABLED`. A person on a build below `1.12.4`
meets the mandatory-update banner. Charter principle 8 (durability): a shim has a date, and the date came.
