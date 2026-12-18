/**
 * Loads the app's own drawing code under Bun: characterArt.ts imports the `$lib` alias, Paraglide and
 * the logger, which are replaced here by inert stand-ins since only the drawing is wanted.
 */
import { join, resolve } from 'node:path';

export const root = resolve(import.meta.dir, '..', '..');

Bun.plugin({
  name: 'canaquiz-sheets',
  setup(build) {
    build.module('$lib/utils/Log', () => ({
      exports: { Log: { d() {}, i() {}, w: (...a) => console.warn(...a), e: (...a) => console.error(...a) } },
      loader: 'object',
    }));
    build.module('$lib/paraglide/messages', () => ({
      exports: { m: new Proxy({}, { get: (_t, k) => () => String(k) }) },
      loader: 'object',
    }));
  },
});
export const { characterSvg } = await import(join(root, 'frontend/src/lib/canaquiz/characterArt.ts'));
export const { CHARACTER_SIZES, DEFAULT_CHARACTER } = await import(
  join(root, 'frontend/src/lib/canaquiz/character.ts')
);
