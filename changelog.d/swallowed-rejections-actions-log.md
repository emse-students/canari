### Fixed - a failed group read is no longer taken for "group not found"

`getGroupMeta` answered `null` for a dropped connection as well as for a missing group, so a welcome request was refused as "not found" on a network blip. It now answers `null` only when the server says the group does not exist and throws (typed) otherwise; every reader logs it. Five swallowed rejections in the chat actions also leave a line now ([backlog](docs/wiki/backlog.d/browser-storage-and-frontend-hygiene.md)).
