# What a lost game counts as play time (owner, 2026-12-16: "whichever can be justified")

The server never hears a loss END. A win counts its verified duration. A lost or abandoned game counts the span from
its first dig to the first dig of the player's NEXT ranked game, never more than two hours (the cap on
the TIME a loss counts); the LAST game, with no next one, counts that cap once it is judged lost. A player plays one game
at a time, so that span is the most the game can have lasted and the sum over all games can never exceed the wall
clock: starting games to farm time gains nothing.

**When a game is lost (corrected 2026-12-16 after review).** A game is judged lost only once FINAL: a LATER game of the
player began, or `ACCEPTED_WIN_MS` (six hours, the ONE constant the submit DTO, the move packing and this judge share)
has passed since its first dig. It was two hours, the challenge's window, while a win is accepted up to six: a game
running at 2 h 10 counted as a loss, earned a badge for it, and the win at 5 h took it back. A badge is never awarded and
then revoked for a game still running; the two-hour cap stays, but only on the play time a loss counts.

**Loss farming is accepted.** A player can start challenges and report each first dig, never playing: the 100 / 1000
lost games, the runs of 10 and 20 and "Mine de rien" then cost two requests a game. Accepted because the prize is a
badge about defeat (no rank, no reward, the play time stays capped by the wall clock), the rows are in the table a
moderator already reads, and bounding it would need a clock or a rate the charter's principle 7 does not pay for.

Accepted weakness: a player who leaves a game open for an hour then plays on counts that hour. The badge is the only
thing at stake (1 h / 10 h / 50 h / 100 h), and the alternative (counting nothing for a loss) would punish exactly the
players the "defeat" family is for.

**Charter.** Principle 7 (simplicity: one explainable sentence), [principes](../../../principes.md).
