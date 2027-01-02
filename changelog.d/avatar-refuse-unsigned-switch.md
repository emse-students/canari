### Security - refusing avatar requests without a token is built, behind a switch

`AVATAR_REFUSE_UNSIGNED` (a GitHub environment variable, off by default) refuses an avatar asked without a token and keeps avatars out of shared caches; nothing changes until it is set to `1` ([the avatar token](docs/wiki/sessions.md#the-avatar-token)).
