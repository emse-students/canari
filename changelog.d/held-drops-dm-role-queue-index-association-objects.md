### Changed - held drops: a redundant queue index and dead association objects; the group `role` mapping goes

Held migrations chat-delivery `247` and social `264` drop the prefix index of `queued_message`, `associations."categoryId"`, `association_categories` and `association_logo_url_rewrites`; the group-member entity no longer maps `dm_group_members.role` (its drop follows a release later); no code names the legacy `association_push_mutes` table any more, ahead of its own drop ([backlog](docs/wiki/backlog.d/held-migrations-and-dead-schema.md)).
