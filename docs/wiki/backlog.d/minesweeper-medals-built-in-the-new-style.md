## P2 - Build the Minesweeper medals: the strip of five, the shelf, the sheet and the 37 drawings

target: 1.12.1

The owner's decisions on the medals mock-up are in [the decision page](../decisions/2026-12-17/minesweeper-medals-mockup.md); this
entry is the BUILD, nothing of it exists yet. Today the profile shows the achievements block as one replaceable component
(`ProfileMinesweeperAchievements`), which is what the build replaces.

**Build.** (1) The profile strip of FIVE medals chosen by the person, the rarest they hold by default, each maskable: a stored
choice and mask list the server answers to others. (2) The shelf as a grid on the person's own view, with progress greyed on that
view only. (3) A medal's sheet carrying its rarity (the share of players holding it, computed on the server, never per request over
the whole table). (4) A navy ring for single-level medals, a violet ring for the secrets. (5) The 37 drawings of the catalogue redone
in the new style (28 public, 9 secret; the secrets' art stays on the server), King George III in Hamilton for "You'll be back".

The sheet carries no italic reference line (the owner dropped it, [decision](../decisions/2026-12-17/minesweeper-medals-mockup.md)).

**Done when** another member's view shows earned medals only, a masked medal is absent from it, the person's own shelf greys what
is still to earn, and the catalogue test pins the 37 drawings.
