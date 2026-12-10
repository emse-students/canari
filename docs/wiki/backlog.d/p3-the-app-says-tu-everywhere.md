## P3 - the app says "tu" everywhere

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Canari's register is "tu", like the Mail screens, Sky, Le Cercle and MiConnect (lead decision,
2026-11-30, reversible; [mail-client-transport](../mail-client-transport.md#the-graphic-consistency-pass-2026-11-30-184)).
The Settings pages and the two dashboard summaries beside them are converted; about 550 older "vous"
strings remain (the profile page's own rows, the chat, the legal pages, the auth screens, the PIN
modal). Convert them with their tests, imperatives included ("Entrez" becomes "Entre"), and leave
the legal texts to a read by the owner if they are quoted anywhere.
