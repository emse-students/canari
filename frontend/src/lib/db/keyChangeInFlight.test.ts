import {
  beginKeyChange,
  keyChangeRunning,
  resetKeyChangesForTest,
  whenKeyChangesSettled,
  withKeyChangeToken,
} from './keyChangeInFlight';
import { flushMacrotask } from '../../test/flush';

describe('keyChangeInFlight - a takeover waits for the changes running now', () => {
  beforeEach(() => resetKeyChangesForTest());

  it('resolves at once when nothing runs', async () => {
    await expect(whenKeyChangesSettled()).resolves.toBeUndefined();
  });

  it('waits for every token active at the call, and for those only', async () => {
    const endFirst = beginKeyChange('first');
    const endNested = beginKeyChange('nested');
    let done = false;
    void whenKeyChangesSettled().then(() => (done = true));
    // A change that starts AFTER the wait began never extends it.
    const endLater = beginKeyChange('later');

    endFirst();
    await flushMacrotask();
    expect(done).toBe(false);
    endNested();
    await flushMacrotask();
    expect(done).toBe(true);
    expect(keyChangeRunning()).toBe(true);
    endLater();
    expect(keyChangeRunning()).toBe(false);
  });

  it('a release is idempotent', async () => {
    const end = beginKeyChange('once');
    end();
    end();
    expect(keyChangeRunning()).toBe(false);
  });

  it('withKeyChangeToken releases on a throw', async () => {
    await expect(
      withKeyChangeToken('boom', async () => {
        expect(keyChangeRunning()).toBe(true);
        throw new Error('x');
      })
    ).rejects.toThrow('x');
    expect(keyChangeRunning()).toBe(false);
  });
});

describe('the demotion handler waits for key changes before it reloads (wiring)', () => {
  it('reads whenKeyChangesSettled between the bulk-ingest wait and the reload', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const src = readFileSync(
      fileURLToPath(new URL('../composables/useChatSession.svelte.ts', import.meta.url)),
      'utf8'
    );
    const from = src.indexOf('setTabLeaderDemotedHandler((cause) => {');
    expect(from).toBeGreaterThan(-1);
    const handler = src.slice(from, src.indexOf("return 'reloads';", from));
    expect(handler).toContain('void whenKeyChangesSettled().then(reload);');
    expect(handler).not.toContain('if (settled === null) reload();');
  });
});
