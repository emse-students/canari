### Added - Minesweeper achievements, judged by the server

A verified ranked win now earns achievements (time tiers, "Gamble !", "Démineur pacifiste", "Sans faute", "Centurion", "Premier de la promo", and the secret "Plus vite que l'ombre" and "Insomniaque"), stored with an idempotent award, revoked with a removed score, hidden for a banned player and exposed by two read routes that return only what is earned and a count of locked secrets ([minesweeper](docs/wiki/frontend/modules/minesweeper.md#achievements-owner-2026-12-15)).
