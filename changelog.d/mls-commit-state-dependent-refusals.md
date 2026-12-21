### Fixed - an invitation refused for a state that can change is re-planned, no longer dropped

When a kept invitation commit was finally refused because a Welcome target's seat or device was gone, or the admit was already answered, the invitation was settled as final and the member told. Those answers can change, so the invitation is now re-planned like a lost race, and only refusals about the commit itself are final ([entry](docs/wiki/protocols/mls-protocol.md)).
