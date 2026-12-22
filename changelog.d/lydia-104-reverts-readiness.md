### Fixed - Lydia's error 104 (unknown Business) now pauses an association's payments like error 5

A purchase refused with `Provider inconnu` left the association ready with its products on sale while every payment failed; it now reverts the readiness, withholds the products and tells the managers once ([decision](docs/wiki/decisions/2026-12-22/lydia-104-reverts-readiness.md)).
