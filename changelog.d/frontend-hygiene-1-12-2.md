### Fixed - three refusal bodies that could not be read now say so in the log

A conversation-creation 409 and a device-deletion 409 whose JSON body was unreadable fell silent into a generic error; they now log why the code is missing. The Kit 3 resume fetch of `version.json` is accepted as designed ([backlog entry](docs/wiki/backlog.d/browser-storage-and-frontend-hygiene.md)).
