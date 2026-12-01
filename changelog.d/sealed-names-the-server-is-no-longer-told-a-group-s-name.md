### Changed - the server is no longer told a group's name

Creating or renaming a group sends the name to its members only, in their MLS frames; the server's copy is no longer written, and its stale list no longer relabels a name a member chose. A group push placeholder is labelled by its id, never the sender's name ([sealed-names](docs/wiki/protocols/sealed-names.md#step-3-part-2---built-2026-12-01-this-build-never-tells-the-server-a-groups-name)).
