## P2 - Reading owed - Minesweeper achievements: the end-of-game banner and the profile section

target: 1.11.0
reading-bucket: I
reading-when: next-alpha
reading-fixtures: emulator or the Mi 9T with the alpha installed, signed in on dev with a test account that can play a ranked game
reading-procedure: win a ranked game; PASS = a small banner on the win overlay names what was unlocked (a first win in a promo with 2 ranked players, a win under 10 minutes, or a win without a flag are the quickest) and nothing else announces it (no notification, no red dot); open the own profile: the section "Succès" lists it by family, a tier shows ONE card with its chip, and the locked secrets read "Succès secret" and "Continue à jouer pour le découvrir" with a lock and no name; open the same player's profile from a second account: same cards; a moderation score removal or ban makes the matching card disappear; the cards read in the minesweeper's raised-tile look in light and dark.

**Built** (the pull request stacked on the server one, [minesweeper](../frontend/modules/minesweeper.md#achievements-owner-2026-12-15)): the client names ids the server sends, draws the banner and the profile section; the rest of the batch (lost-game and unranked achievements) is [minesweeper-achievements-unranked-path](minesweeper-achievements-unranked-path.md). Unit tests cover the grouping, the banner, the section and the secret placeholder; whether the look matches the mock-ups, on a real screen, is what this reading settles.
