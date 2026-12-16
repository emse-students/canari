# The text of a secret achievement lives on the server only (owner decision of 2026-12-15, review of the first build)

1. **A secret achievement's name and criterion are never in the app bundle.** They live in one server file
   (`apps/social-service/src/minesweeper/minesweeper.achievements.texts.ts`), in French and in English.
2. **The API sends them only once the achievement is EARNED**, in the caller's language (`Accept-Language`, French
   unless the first tag is English): in the profile view and in the answer of the submit. A locked secret is only
   ever a COUNT (`lockedSecrets`), as before.
3. **A test keeps it so**: `frontend/src/lib/minesweeper/achievementsSecretText.test.ts` fails if a secret id or
   one of its texts ever appears in `frontend/messages` or in the client catalogue.

**Why.** The first build put `minesweeper_ach_shadow_*` and `minesweeper_ach_insomniac_*` in Paraglide and in the
client catalogue, so a secret was readable by anyone who opened the bundle: the lock was a drawing. Moving the text
to the data the server answers with is the simplest thing that makes the lock true (principle 7, simplicity: no
second mechanism, no encryption, the existing view and submit answer carry it).

**Reversible.** The text can move back to Paraglide the day the secrecy is not wanted: the client catalogue is a
record keyed by id, and the server table is data.

**Charter.** Principle 7, simplicity ([principes](../../../principes.md)).
