# Some achievements are SECRET, as on Steam (owner, 2026-12-15)

> Superseded on 2026-12-16 by [the catalogue of 35](../2026-12-16/minesweeper-achievements-catalogue-of-35.md); kept for its history.

1. **Locked.** Until earned, a secret achievement shows as "Succès secret · Continue à jouer pour le découvrir",
   with a lock icon, no name and no description, on the player's own list and on their public profile.
2. **Earned.** Once earned it shows normally, marked "secret".
3. **Which.** Kamikaze, À un doigt, Plus vite que l'ombre and Insomniaque.
4. **No leak.** The API returns to a client that has not earned one only the COUNT of the locked secrets
   (`lockedSecrets`), never a name or a criterion; the secret ones' texts live on the SERVER only and are sent once
   earned ([decision](minesweeper-achievements-secret-text-lives-on-the-server.md)).
5. **Visual reference** (the owner's approved artifact): cards with a 64 px rounded icon tile and a stroke icon;
   the four families as sections (Pour rire, Paliers de temps, Constance et curiosité, Exploits rares); tier chips
   bronze, argent, or. Built with Canari's own tokens and `@lucide/svelte` icons, not the artifact's hex values.

**Charter.** Principle 3: discovery by play, not by a checklist that nags.
