### Added - « Ordinateur de passage » at a web sign-in: the device ends with its session

A web sign-in can now be marked as a passing computer: the device reads and writes as usual, but its
session's end (sign-out, revocation, or twelve hours after the sign-in) retires it from every group,
and the browser erases that account, and only that one. One-off browser visits no longer leave orphan devices
([visitor-sign-in](docs/wiki/visitor-sign-in.md)).
