## Calendrier: the one reading the first version could not take

target: 1.12.3

Shipped in the Calendrier PR ([timetable](../timetable.md)); the phone readings and the quirks that a fictional file can show
were taken on dev on 2026-12-24 ([readings](../timetable.md#readings-taken-on-dev-2026-12-24)). What is left:

- **Reading owed - on the dev estate with a real EMSE link (lead's own test account, never a real person's
  link in the repo):** the four help steps against the real portal, and the quirks of the real file (the zone
  names it really writes, the fields it fills, its size against the 1 MiB relay cap).
- Non-IANA time-zone names beyond the Windows map fall back to Europe/Paris and are counted, not read.
