// @vitest-environment happy-dom
/**
 * `appVersion.ts` MUST NOT REACH `appVersionCheck.svelte.ts` THROUGH STATIC IMPORTS. That store
 * hydrates from the cached `/api/version` blob AT IMPORT and reads this file's mode lists and
 * defaults; when this file's closure contained it (via `openExternal` -> `checkLinkSafety` ->
 * `apiFetch` -> `auth`), the bundle evaluated the store first, those constants were undefined, and
 * `loadCachedServerInfo` swallowed the TypeError on every reload with a cached blob. Vitest's module
 * runner resolves the cycle in a friendlier order and cannot reproduce it, so the guard is the
 * shape: the static closure, read as TEXT (the reasoning of `mailModeHint.importCycle.test.ts`).
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { staticClosure } from '../../test/importClosure';

vi.mock('$lib/paraglide/messages', () => ({
  m: new Proxy({}, { get: (_t, key) => () => String(key) }),
}));

const lib = resolve(dirname(fileURLToPath(import.meta.url)), '..');

describe('the static import closure of appVersion.ts', () => {
  it('never contains the store that hydrates from it at import', () => {
    const closure = staticClosure(join(lib, 'utils/appVersion.ts'), lib);
    expect(closure).toContain('utils/appVersion.ts');
    expect(closure).not.toContain('stores/appVersionCheck.svelte.ts');
  });
});

describe('a cached server-info blob that cannot be read', () => {
  beforeEach(() => {
    vi.resetModules();
    sessionStorage.clear();
  });

  it('is logged, never swallowed', async () => {
    sessionStorage.setItem('canari:last_server_version_info', '{not json');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await import('$lib/stores/appVersionCheck.svelte');
    expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
      '[VERSION] the cached server info is unreadable and ignored'
    );
    warn.mockRestore();
  });
});
