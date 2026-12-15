### Changed - the posts and channels screens draw their buttons and fields with the shared components

The feed, the post card, comments, polls and the share sheets no longer hand-build a button or a text field: they use `ui/Button` and `ui/Input`, and the raw-controls ratchet drops by 98 ([entry](docs/wiki/backlog.d/ui-raw-controls-drain-to-zero.md)).

### Fixed - the "long video, lower quality" notice is no longer styled as an error

The informational warning shown when a picked video will be encoded at a lower resolution used the red error toast; it now uses the info style, while a refused video stays an error.
