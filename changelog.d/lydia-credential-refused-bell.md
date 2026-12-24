### Added - the platform admins are told by bell when Lydia refuses a stored credential

A daily or manual check that turns a Provider token or a Business key from accepted to refused writes ONE bell row to every global admin, opening Admin > Plateforme > Paiements > Identifiants; a check that finds it refused again tells nobody, a recovery then a new refusal tells again. The env Provider pair read at boot now logs which case it is in (held, legacy seed, payments off) ([decision](docs/wiki/decisions/2026-12-23/lydia-credentials-in-platform-admin.md)).
