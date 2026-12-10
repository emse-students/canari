## P3 - Envoyer mon journal a l'equipe: read one log sent from a phone, as an admin

target: 1.10.1

Built: Settings > About button with confirmation, `POST /api/users/me/app-log`, admin list and download at `/admin/app-logs`, 30-day retention sweep ([app-log-submission](../app-log-submission.md)). Reading: on the bench phone, send a log, read it as an admin, and confirm no message text appears in it.
