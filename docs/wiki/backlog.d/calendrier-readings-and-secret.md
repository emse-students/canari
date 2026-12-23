## Calendrier: the readings the first version could not take

target: 1.12.3

Shipped in the Calendrier PR ([timetable](../timetable.md)); what is left:

- **Reading owed - on the dev estate with a real EMSE link (lead's own test account, never a real person's
  link in the repo):** the four help steps against the real portal, and the quirks of the real file (zone
  names that are not IANA, the fields it fills, its size against the 1 MiB relay cap).
- **Reading owed - on a phone:** the day view swipe, the bottom sheet, the settings screen, and that a
  large file parses without a visible stall on the bench phone (the parse runs in a Web Worker, bounded
  by its work budget; read that the worker starts in the Tauri webviews).
- Non-IANA time-zone names beyond the Windows map fall back to Europe/Paris and are counted, not read.
