import { describe, expect, it } from 'vitest';
import { STAND_IN_ENTRY, WORKER_STAND_INS, workerStandIns } from '../../../workerStandIns.js';
import path from 'node:path';

const authPage = path
  .join(import.meta.dirname, '../stores/auth.ts')
  .split(path.sep)
  .join('/');

/** Runs the plugin's two hooks as a bundle of `input` would, with every import resolving to `authPage`. */
async function resolveAuthIn(input: unknown): Promise<unknown> {
  const plugin = workerStandIns() as unknown as {
    options(o: { input: unknown }): null;
    resolveId: (this: unknown, s: string, i: string, o: object) => Promise<unknown>;
  };
  plugin.options({ input });
  const ctx = { resolve: async () => ({ id: authPage }) };
  return plugin.resolveId.call(ctx, '$lib/stores/auth', 'some/importer.ts', {});
}

describe('the worker stand-ins are linked into the browser-wide MLS worker ONLY', () => {
  it('lists the stores/auth stand-in', () => {
    expect(WORKER_STAND_INS.map(([page]) => page)).toContain('stores/auth');
  });

  it('swaps a page module in the MLS worker bundle, whatever the input form', async () => {
    for (const input of [
      STAND_IN_ENTRY,
      [`/abs/frontend/${STAND_IN_ENTRY}`],
      { mlsHost: 'F:\\x\\frontend\\src\\lib\\workers\\mlsHost.sharedworker.ts' },
    ]) {
      expect(String(await resolveAuthIn(input))).toMatch(/workers\/standIns\/auth\.ts$/);
    }
  });

  it('does nothing in any other worker pass, so a dedicated worker reaching the page still fails', async () => {
    for (const input of [
      'src/lib/workers/mlsCrypto.worker.ts',
      ['src/lib/workers/encryption.worker.ts'],
      { x: 'src/lib/workers/rnnoise.worklet.ts' },
      undefined,
    ]) {
      expect(await resolveAuthIn(input)).toBeNull();
    }
  });
});
