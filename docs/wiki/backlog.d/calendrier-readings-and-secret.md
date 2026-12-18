## Calendrier: the readings the first version could not take, and the secret choice

target: 1.12.0

Shipped in the Calendrier PR ([timetable](../timetable.md)); what is left:

- **Reading owed - on the dev estate with a real EMSE link (lead's own test account, never a real person's
  link in the repo):** the four help steps against the real portal, and the quirks of the real file (zone
  names that are not IANA, the fields it fills, its size).
- **Reading owed - on a phone:** the day view swipe, the bottom sheet and the settings screen.
- **Decision:** keep reusing `LYDIA_KEY_ENCRYPTION_SECRET`, or create a dedicated
  `TIMETABLE_KEY_ENCRYPTION_SECRET` on both estates (an owner gesture). Reuse couples the rotations.
- Non-IANA time-zone names beyond the Windows map fall back to Europe/Paris and are counted, not read.
