#!/usr/bin/env bun
/**
 * Fails the build when paraglide compiled an INCOMPLETE message set.
 *
 * paraglide-js only WARNS when an inlang plugin cannot be imported ("PluginImportError") and then
 * compiles whatever it could read, so the failure surfaced much later as a rollup
 * `MISSING_EXPORT "common_delete_button"` (release run of v1.10.1-alpha.7: the plugins were fetched from
 * a CDN, the fetch failed). A fallback is a signal, never a path: every key of the base-locale file must
 * have its compiled module, or the compile stops HERE, at the cause.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Keys of the base-locale message file that have no compiled module in `outdir`. */
export function missingMessageModules(messagesFile, outdir) {
  console.log(`[assert-paraglide-complete] checking ${messagesFile} against ${outdir}`);
  const keys = Object.keys(JSON.parse(readFileSync(messagesFile, 'utf8'))).filter(
    (k) => k !== '$schema'
  );
  // message-modules writes one file per key; locale-modules (the test compile) one file per locale.
  const localeFile = join(outdir, 'messages', 'fr.js');
  // One pass over the locale file: an exact set of exported names, so a key that is the suffix of
  // another (`x_done` inside `y_x_done`) cannot pass for compiled.
  const exported = existsSync(localeFile)
    ? new Set(
        Array.from(
          readFileSync(localeFile, 'utf8').matchAll(/^export const (\w+) =/gm),
          (m) => m[1]
        )
      )
    : null;
  return keys.filter((k) =>
    exported === null ? !existsSync(join(outdir, 'messages', `${k}.js`)) : !exported.has(k)
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(fileURLToPath(import.meta.url), '..', '..');
  const outdir = process.argv[2] ? resolve(process.argv[2]) : join(root, 'src/lib/paraglide');
  const missing = missingMessageModules(join(root, 'messages/fr.json'), outdir);
  if (missing.length > 0) {
    console.error(
      `[assert-paraglide-complete] ${missing.length} message(s) were not compiled (first: ${missing[0]}). ` +
        'An inlang plugin most likely failed to load: read the paraglide PluginImportError above.'
    );
    process.exit(1);
  }
  console.log('[assert-paraglide-complete] every message compiled');
}
