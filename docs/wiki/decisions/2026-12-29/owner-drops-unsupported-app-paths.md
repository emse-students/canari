# Code that exists only for an app older than the floor is removed, whatever its written gate

Owner, 2026-12-29: *"Tu peux supprimer tout ce qui est vieux, quitte a laisser sur le cote tous ceux qui ont des version anciennes de l'app, qui ne sont plus supportees de toute facon ? Je veux qu'on avance vite et qu'on finisse tout."*

The floor `minClientVersion` reads `1.12.4` on both estates and both stores serve `1.12.4`, so `1.12.4` and later are the only
supported clients. Until then a shim left the code on a measured silence (`[LEGACY]` lines for a week), a date, or "no date yet".
Those gates were guarding people the owner now accepts to leave behind (a build below the floor meets the mandatory-update banner).

**The rule.** Four classes: (A) code for a client older than `1.12.4` is removed now, proved against `git show v1.12.4:<path>`;
(B) code a `1.12.4` client still uses stays and goes at floor `1.12.5`, right after the `1.12.5` stable; (C) legacy data at rest
is never removed on a floor, because charter principle 2 (the essential is never lost) wins - it goes on a read-only count of its
rows; (D) security and behaviour that is not a compatibility shim is left. The floor is raised to each stable as soon as both
stores serve it, without waiting. The result, and the lists, are in
[legacy-compatibility](../../legacy-compatibility.md#the-sweep-of-2026-12-29-nothing-written-for-an-app-older-than-1124-stays-owner-2026-12-29).
