### Changed - one back arrow, and the plan to drain every UI ratchet to zero for 1.10.2

The page header draws a single back arrow at the top left with the title beside it, and a new guard
refuses any other way to go back; the settings, profile and space dashboard sub-pages use it. The owner's
UI-homogeneity programme is planned in fifteen backlog entries ([decision](docs/wiki/decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)).
The arrow is one component, `BackArrow`, also used by the search page, which drew its own copy.
