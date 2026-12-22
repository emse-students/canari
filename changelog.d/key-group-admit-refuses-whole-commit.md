### Fixed - a key group's gate refuses a commit that admits someone no longer entitled

A key group's gate used to accept such a commit and drop the admit, which left a leaf no seat holds in every member's tree (a grant racing a kick). It now refuses the whole commit with `admit_refused`, as a conversation does, and the admitting client stops cleanly ([protocol](docs/wiki/protocols/mls-protocol.md#an-add-enrols-its-people-with-the-accepted-commit-2026-10-25)). One dev reading (a grant racing a kick) is still owed.
