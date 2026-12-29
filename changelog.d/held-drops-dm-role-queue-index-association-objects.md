### Changed - three held drops: the group `role` column, a redundant queue index, and dead association objects

Held migrations chat-delivery `246` and `247` and social `264` drop `dm_group_members.role`, the prefix index of `queued_message`, `associations."categoryId"`, `association_categories` and `association_logo_url_rewrites`; no code names the legacy `association_push_mutes` table any more, ahead of its own drop ([backlog](docs/wiki/backlog.d/held-migrations-and-dead-schema.md)).
