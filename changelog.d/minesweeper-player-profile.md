### Added - a real Minesweeper player profile, with new totals, reachable from the ranking

`/games/player/[id]` shows the face, the name, the ranking badge, the record with its gain, the ranks, new totals over the ranked
wins (mines found, cells cleared, flags set, play time, gambles won, wins without a flag, fastest pace) and the achievements;
the Stats tab draws the same screen, and a name in the ranking opens it. Another member never sees the games lost, the games played or the
rate ([decision](docs/wiki/decisions/2026-12-17/minesweeper-player-profile.md)).

A new achievement, "You'll be back": pass a rival who had passed you (caught up silently from history; [decision](docs/wiki/decisions/2026-12-17/minesweeper-player-profile.md)).

The achievements now take the current state: the older wins' replays are read once by a background queue and every player is
brought up to date (Super 8 included), the rank events "I'll be back", "Il ne peut en rester qu'un" and "Je suis le roi du monde"
are caught up from history and from the standing now, and a training finished before its medal existed is declared when the games
page opens. The achievements of defeats are shown to others, never the numbers ([decision](docs/wiki/decisions/2026-12-17/minesweeper-player-profile.md)).
