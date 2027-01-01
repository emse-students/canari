### Changed - the legacy push-mute table and the group-member role column are dropped (held migrations)

Social `272` drops `association_push_mutes` and its mirror function, chat-delivery `250` drops `dm_group_members.role`; both wait for their approval line, and no image older than `1.12.5` may serve after them ([entry](docs/wiki/backlog.d/held-migrations-and-dead-schema.md)).
