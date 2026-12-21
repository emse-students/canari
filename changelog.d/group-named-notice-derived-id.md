### Fixed - the notice of a silent group-name statement has an id every device derives

A group-name statement that changes the name shown drew its notice under a random id on each device, each replay and each bundle, so one statement could stack several bubbles. The id is now derived from the group, the sender, the name and the instant, so all of them write one row; a notice with no id and none derivable is refused instead of given a random one ([legacy-compatibility](docs/wiki/frontend/modules/chat-envelope-and-events.md)).
