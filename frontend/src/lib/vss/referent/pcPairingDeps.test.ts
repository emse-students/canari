/**
 * The real wiring of the PC pairing: the browser core decides on the frozen anchor, the mailbox client is the
 * one the page uses, the chain comes from the served scheme, and the wait ends on abort.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as wasm from '$lib/wasm/mls_wasm.js';

const fixture = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL('../../../../mls-core/tests/fixtures/vss-pairing-anchor.json', import.meta.url)
    ),
    'utf8'
  )
) as {
  dispositif: string;
  account: string;
  pc: string;
  secret: string;
  entries: string[];
  messages: string[];
  head: { length: number; hash: string };
};

const readScheme = vi.hoisted(() => vi.fn());
vi.mock('$lib/mls-client/mlsWasmLoader', () => ({ loadMlsWasmModule: async () => wasm }));
vi.mock('../anonymousApi', () => ({ readScheme }));
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => '' }));

const { realPcPairingDeps, abortableSleep } = await import('./pcPairingDeps');
const mailbox = await import('./pairingMailbox');

beforeAll(() => {
  const bytes = readFileSync(
    fileURLToPath(new URL('../../wasm/mls_wasm_bg.wasm', import.meta.url))
  );
  wasm.initSync({ module: bytes });
});

const fromHex = (text: string) =>
  Uint8Array.from(text.match(/../g) ?? [], (byte) => parseInt(byte, 16));
const fromB64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

describe('the real PC pairing deps', () => {
  it('chooses the frozen anchor through the browser core and reads the chain from the scheme', async () => {
    readScheme.mockResolvedValue({ chain: fixture.entries });
    const space = {
      withDevice: async (use: (d: { id(): string }) => unknown) => use({ id: () => fixture.pc }),
    };
    const deps = await realPcPairingDeps(
      space as never,
      { id: 'scheme-uuid', hex: fixture.dispositif, account: fixture.account },
      () => {},
      async () => {}
    );
    expect(await deps.entries()).toEqual(fixture.entries);
    const anchor = await deps.choose(
      fromHex(fixture.secret),
      fixture.entries,
      fixture.messages.map(fromB64)
    );
    expect(anchor).toEqual(fixture.head);
    await expect(
      deps.choose(fromHex(fixture.secret), fixture.entries, [new Uint8Array(64)])
    ).rejects.toMatchObject({ code: 'refused' });
    // the mailbox is the page's own client
    expect(deps.claim).toBe(mailbox.claimPairing);
    expect(deps.ack).toBe(mailbox.ackPairing);
    expect(deps.read).toBe(mailbox.readPairing);
  });

  it('ends a wait on abort, and does not wait at all when already aborted', async () => {
    const controller = new AbortController();
    const waiting = abortableSleep(60_000, controller.signal);
    controller.abort();
    await waiting;
    await abortableSleep(60_000, controller.signal);
  });
});
