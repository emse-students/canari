### Added - a platform admin can suspend an account, and the observatory is complete

A platform admin suspends an account in Canari only, for a written reason the person reads: every request, refresh, sign-in and socket upgrade is refused with a 403 the app answers with one screen, the sessions end, the devices keep their encrypted state, and a lift needs no re-enrolment. The person page's Moderation tab also gets "Fermer les sessions". `/admin/usage` shows the people active in the last 30 days and `/admin/status` a tile per service ([built](docs/wiki/services/account-suspension.md)).
