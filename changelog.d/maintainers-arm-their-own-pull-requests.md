### Changed - an admin or maintainer's own pull request arms itself, with no label and no approval

The `Maintainer approval` status reads the author's repository role: admin and maintain are exempt, as Dependabot is, and the workflow
no longer names the owner's login or reads who pushed to a branch (never a fork; an unreadable role asks for an approval). A change to this workflow itself is still merged by hand
([decision](docs/wiki/decisions/2026-12-19/a-maintainer-arms-their-own-pull-request.md)).
