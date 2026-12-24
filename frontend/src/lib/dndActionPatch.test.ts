import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';

/**
 * `patches/svelte-dnd-action@0.9.82.patch` MUST LAND ON A PARSEABLE FILE.
 *
 * The installer applies a hunk at its stated line number when the context drifted, so a patch whose
 * header numbers are off by ~20 lines (it was generated against another build) landed
 * `var pendingTouchClickIsNative` INSIDE the `DEFAULT_DROP_TARGET_STYLE$1 = {...}` literal on every
 * fresh install, and `vite build` stopped on a parse error (seen 2026-12-22). This parses the installed
 * bundles and checks the patched variable is declared at the top level.
 */
const DIST = 'node_modules/svelte-dnd-action/dist/';
const PATCH = 'patches/svelte-dnd-action@0.9.82.patch';

describe('svelte-dnd-action patch', () => {
  const installed = existsSync(DIST + 'index.mjs');

  it.skipIf(!installed).each(['index.mjs', 'index.js'])(
    '%s parses and carries the patch at top level',
    (name) => {
      const src = readFileSync(DIST + name, 'utf8');
      const out = ts.transpileModule(src, {
        reportDiagnostics: true,
        compilerOptions: { target: ts.ScriptTarget.ES2022 },
      });
      expect(out.diagnostics?.map((d) => d.messageText)).toEqual([]);

      const sf = ts.createSourceFile(name, src, ts.ScriptTarget.ES2022, true);
      const decl = sf.statements
        .flatMap((s) => (ts.isVariableStatement(s) ? [...s.declarationList.declarations] : []))
        .find((d) => d.name.getText() === 'pendingTouchClickIsNative');
      // index.js is an IIFE bundle: its variable lives one level down, so search the whole tree there.
      let found = Boolean(decl);
      if (!found) {
        const visit = (n: ts.Node) => {
          if (ts.isVariableDeclaration(n) && n.name.getText() === 'pendingTouchClickIsNative') {
            const parent = n.parent.parent.parent;
            if (ts.isBlock(parent) || ts.isSourceFile(parent)) found = true;
          }
          ts.forEachChild(n, visit);
        };
        visit(sf);
      }
      expect(found).toBe(true);
    }
  );

  it('keeps LF line endings and in-range hunk headers in the patch file', () => {
    const patch = readFileSync(PATCH, 'utf8');
    expect(patch).not.toContain('\r');
    expect(patch).toMatch(/@@ -15\d\d,6 \+15\d\d,8 @@/);
  });
});
