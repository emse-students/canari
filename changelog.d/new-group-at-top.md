### Fixed - a group you just created, or were admitted to, sits at the top of the list

A group holding only its creation notice used to sort below every active conversation; it now counts its creation or admission as activity, then orders by its messages (a plain notice still never lifts it). See [the decision](docs/wiki/decisions/2026-12-10/a-new-group-sits-at-the-top.md).

### Fixed - a system line is never a message search hit, and a hit's excerpt is one line

The channel search skips notices (the Discussions index already did, #4702), and the message-hit row clamps its excerpt to one line with the date spaced under it. See [the decision](docs/wiki/decisions/2026-12-10/a-new-group-sits-at-the-top.md).
