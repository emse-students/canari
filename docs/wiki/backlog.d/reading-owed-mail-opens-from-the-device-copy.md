## Reading owed - the mail tab opens from the device copy before the session answers

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

Built by `fix/mail-open-instant` ([mail client](../mail-client.md#the-tab-opens-at-once-from-the-device-copy-2026-12-09)). Readings: (1) web, reload on `/mail` with a remembered mailbox: the folder tree and the list appear at once with a small "Actualisation..." line, then are replaced by the server's answer, no sign-in form at any moment, and the console shows `[MAIL] timing: the device copy was drawn N ms into the warm-up` well before `session ready`. (2) Phone cold start on Mail: the same, no "Hors ligne" line when the network is fine. (3) A first open with no copy shows a turning spinner, not a form. Delete this entry once read.
