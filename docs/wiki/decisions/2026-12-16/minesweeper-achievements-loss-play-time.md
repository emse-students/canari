# What a lost game counts as play time (owner, 2026-12-16: "whichever can be justified")

The server never hears a loss END. A win counts its verified duration. A lost or abandoned game counts the span from
its first dig to the first dig of the player's NEXT ranked game, never more than two hours (the challenge's own
window); the LAST game, with no next one, counts the cap once its window has passed (until then it is neither lost nor
won). A player plays one game at a time, so that span is the most the game can have lasted and the sum over all games
can never exceed the wall clock: starting games to farm time gains nothing. A game is judged lost only once FINAL.

Accepted weakness: a player who leaves a game open for an hour then plays on counts that hour. The badge is the only
thing at stake (1 h / 10 h / 50 h / 100 h), and the alternative (counting nothing for a loss) would punish exactly the
players the "defeat" family is for.

**Charter.** Principle 7 (simplicity: one explainable sentence), [principes](../../../principes.md).
