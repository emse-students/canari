## P2 - The raw-controls ratchet reaches zero and its file is deleted, the guard becoming absolute

target: 1.10.0

The last step of the controls drain ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)): once the eight zone entries
(`p2-controls-drain-*`) have shipped, `frontend/src/lib/styles/rawControlsRatchet.json` is empty. In
that pull request delete it, and turn `controlsGuard.test.ts` into an absolute guard: no
`<button>`, `<select>` or text `<input>` outside `components/ui/`, with no list to add to. Remove
the ratchet-writing test and the "ratchet" wording from `controls.md` and `controlsGuard.test.ts`,
and do the same for every family ratchet that reached zero by then (the back pattern, the empty state,
the layout, the legal shell). Done when `git ls-files '*Ratchet.json'` lists nothing for the UI.
