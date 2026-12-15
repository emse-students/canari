### Fixed - five swallowed rejections in the chat actions now leave a line

A failed add-lock release, a failed device-membership cleanup and a failed queue-idle wait no longer vanish, and a welcome request whose group meta read FAILED is reported as a failure instead of being logged as "not found" ([backlog](docs/wiki/backlog.d/browser-storage-and-frontend-hygiene.md)).
