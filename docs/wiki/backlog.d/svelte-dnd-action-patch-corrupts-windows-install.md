## P3 - the svelte-dnd-action patch lands mid object literal in the installed dist/index.mjs

target: 1.12.3

### P3 - `patches/svelte-dnd-action@0.9.82.patch` corrupts `node_modules/svelte-dnd-action/dist/index.mjs` on a Windows install, and `vite build` stops on a parse error

**Seen 2026-12-22** on two Windows checkouts after `bun install --frozen-lockfile` (the main checkout and a worktree): the line `// Canari patch: see src/pointerAction.js.` and `var pendingTouchClickIsNative = false;` sit INSIDE the object literal `DEFAULT_DROP_TARGET_STYLE$1 = { outline: ... }` (about line 1501), the closing `};` follows them, and `vite build` (the `bun run demo` build included) fails with `PARSE_ERROR: Expected , or } but found var` in `dist/index.mjs`. The hunk header expects its context after `var scheduledForRemovalAfterDrop = [];` at line 1498; the installed 0.9.82 file has no such line there, so the hunk was applied at a wrong offset instead of being refused. The `dist/index.js` and `src/pointerAction.js` hunks were not inspected.

**Checked:** the patch file is LF (`od -c`) and `.gitattributes` forces `eol=lf`, so the line-ending suspicion is NOT confirmed by the patch side; the installed file's endings were not compared. The likelier cause is that the hunk context no longer matches the published tarball's `dist/index.mjs` (regenerated patch, or a different build of 0.9.82), which the installer's fuzzy apply hides.

**Fix:** regenerate the patch from a pristine install (`bun patch svelte-dnd-action`, edit `src/pointerAction.js` and the two `dist` files, `bun patch --commit`), then add a test that reads the installed `dist/index.mjs` and parses it (so a mis-applied hunk fails `make test-frontend`, not a demo build). Check whether CI's Linux install applies the same patch cleanly; if it does, the cause is Windows-only and belongs in [development](../development.md). *Size: an hour.*
