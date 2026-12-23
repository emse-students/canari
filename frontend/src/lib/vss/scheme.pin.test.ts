/**
 * What a release does with a scheme that is no demonstration, with the core played by a stub: no wasm
 * is needed to see WHICH refusal the depositor gets (the chain's own judgement is `vss.test.ts`).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from './anonymousApi';
import { VssError } from './engine';
import { loadScheme } from './scheme';

const ID = '07070707-0707-0707-0707-070707070707';
const checkPin = vi.fn();
const pins = vi.hoisted(() => ({ SCHEME_PINS: {} as Record<string, unknown> }));

vi.mock('./pins', () => pins);
vi.mock('./anonymousApi', () => ({ readScheme: vi.fn() }));
vi.mock('./engine', async (original) => ({
  ...(await original<typeof import('./engine')>()),
  vssEngine: async () => ({
    VssReferents: {
      replay: () => ({
        is_demonstration: () => false,
        check_pin: checkPin,
        form: () => undefined,
        list: () => [],
        length: () => 1,
        name: () => 'Real',
        creator: () => 'admin',
      }),
    },
  }),
}));

beforeEach(() => {
  checkPin.mockReset();
  pins.SCHEME_PINS = {};
  vi.mocked(api.readScheme).mockResolvedValue({ id: ID, chain: ['AA=='], document: null });
});

describe('a scheme that is no demonstration', () => {
  it('is not open to an app that does not pin it, and says so, never "untrusted"', async () => {
    await expect(loadScheme(ID)).rejects.toEqual(new VssError('not-pinned'));
    expect(checkPin).not.toHaveBeenCalled();
  });

  it('opens once the release pins it, and checks the chain against that pin', async () => {
    pins.SCHEME_PINS = { [ID]: { genesis: 'a'.repeat(64), length: 1, hash: 'a'.repeat(64) } };
    const scheme = await loadScheme(ID);
    expect(scheme.demonstration).toBe(false);
    expect(checkPin).toHaveBeenCalledWith('a'.repeat(64), 1, 'a'.repeat(64));
  });
});
