### Fixed - a sealed community state write made in a follower tab reaches the leader tab

A rename, role label or creation made in a second tab was skipped as "not the leader" and left no sealed record; it is now handed to the leader over the existing tab commit delegation ([writers](docs/wiki/protocols/sealed-names-slice-e1-writers.md)).
