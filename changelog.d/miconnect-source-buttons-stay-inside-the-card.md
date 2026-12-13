### Fixed - MiConnect's sign-in buttons no longer run past the card edge

The identification page's source buttons were pushed 48 px right of the title and clipped by the viewport on a phone: the source list kept PatternFly's side padding and let its longest label size the group. The brand CSS now bounds it, and long labels wrap ([authentik](docs/wiki/infrastructure/authentik.md#login-page-branding)).
