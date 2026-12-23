### Added - the platform admins manage every Lydia credential, and a token Lydia changes never needs a production edit again

Admin > Plateforme now holds the Provider pair and the Business key of every association's Lydia account
(Canari-enrolled, historical, bridge standby), each checked against Lydia before it is taken, shown
masked (last four characters, who, when, last check) and re-checked daily; an association whose key
Lydia refuses sees an alert telling it to contact the platform admins. The database is the source of the
Provider pair, moved from the environment at first start
([decision](docs/wiki/decisions/2026-12-23/lydia-credentials-in-platform-admin.md)).
