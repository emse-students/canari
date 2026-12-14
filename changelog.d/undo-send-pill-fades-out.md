### Fixed - the "Envoye · Annuler" pill, and every notice, now fades out instead of vanishing

The pill's exit transition was local to a nested block and was skipped when its stay ended, so it vanished at once; it is now global, and an "Annuler" tapped during the fade no longer acts ([decision](docs/wiki/decisions/2026-12-10/every-notice-is-a-small-pill-and-a-sent-mail-can-be-taken-back.md)).
