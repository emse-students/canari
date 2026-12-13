### Changed - the media of a released post follow the admin "idle file" duration

An object moved onto the idle window by `POST /media/internal/retention-class` is now stamped with the idle window in force at the move, like an upload, instead of silently keeping 90 days ([retention-settings](docs/wiki/retention-settings.md)).
