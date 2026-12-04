### Fixed - the pull an answered call asks for ends at its listing, not at every conversation's drain

Answering on the call ring already showed the screen at once and joined on the call's own group; the one pull that wait may still ask (`pullForGroup`) resolved only when the WHOLE mailbox had drained, so a group behind the server still waited for every other conversation's catch-up. It now resolves when the listing lands, and the group's own drain wakes the wait ([calls](docs/wiki/frontend/modules/calls.md#the-pull-the-wait-asks-ends-at-its-listing-186-2026-12-03)).
