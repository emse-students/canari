### Changed - every agenda read names its recurring-event mode

The search, the post-link picker and the `/calendar/export` sheet no longer lean on the server's default (one row per series): each asks for sessions explicitly, and `occurrences` is now required by the two client reads, so the server default can change at the next floor ([legacy-compatibility](docs/wiki/legacy-compatibility.md)).
