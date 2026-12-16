import { afterEach, describe, expect, it, vi } from 'vitest';
import { inPageDocument } from './pageScope';
import { aliasWindowToGlobal } from '$lib/mls-client/workerWindowAlias';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('inPageDocument', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is false in a worker scope whose window is only the alias of its global', () => {
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('document', undefined);
    aliasWindowToGlobal();
    expect(typeof window).toBe('object');
    expect(typeof document).toBe('undefined');
    expect(inPageDocument()).toBe(false);
  });

  it('is false with neither, and true with both', () => {
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('document', undefined);
    expect(inPageDocument()).toBe(false);
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', {});
    expect(inPageDocument()).toBe(true);
  });
});

/**
 * The detectors the worker's service graph reaches must ask {@link inPageDocument}: a bare
 * `typeof window` there is the gate-1 defect again. The dev tools only publish a debug handle on the
 * global (harmless on a worker), and `isSingleWebviewRuntime` asks a property of `window`.
 */
describe('no page detector in the MLS service graph asks typeof window', () => {
  const root = join(__dirname, '..');
  const files = [
    'services/BaseMlsService.ts',
    'services/WebMlsService.ts',
    'mls-client/initializeConnection.ts',
    'mls-client/tabLeader.ts',
    'mls-client/mlsStatePersisterLifecycle.ts',
    'utils/pageUnload.ts',
  ];

  it.each(files)('%s', (file) => {
    const src = readFileSync(join(root, file), 'utf8');
    const offenders = src
      .split('\n')
      .filter((l) => /typeof window/.test(l) && !/__TAURI_INTERNALS__/.test(l))
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
    expect(offenders).toEqual([]);
  });

  it('lists every file that has one (a new one must be added above or use the helper)', () => {
    const dir = join(root, 'mls-client');
    const withBare = readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && !f.includes('.test') && !f.includes('test-helper'))
      .filter((f) => /typeof window/.test(readFileSync(join(dir, f), 'utf8')))
      .sort();
    expect(withBare).toEqual([
      'bootBenchmark.ts',
      'catchupBenchmark.ts',
      'epochDevTools.ts',
      'tabLeader.ts', // isSingleWebviewRuntime
    ]);
  });
});

describe('the rest of services/ (gate 1)', () => {
  it('only notificationReport asks typeof window, and it only adds a listener on the global', () => {
    const dir = join(__dirname, '..', 'services');
    const withBare = readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && !f.includes('.test') && !f.includes('test-helper'))
      .filter((f) => /typeof window/.test(readFileSync(join(dir, f), 'utf8')))
      .sort();
    expect(withBare).toEqual(['notificationReport.ts']);
  });
});

describe('isPageLeaving in a worker scope (gate 1)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('answers "here" instead of throwing when window is only the alias of the global', async () => {
    vi.resetModules();
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('document', undefined);
    aliasWindowToGlobal();
    const { isPageLeaving } = await import('./pageUnload');
    expect(() => isPageLeaving()).not.toThrow();
    expect(isPageLeaving()).toBe(false);
  });
});
