// @vitest-environment happy-dom
const mocks = vi.hoisted(() => ({ openExternal: vi.fn(), target: { kind: 'external', url: '' } }));
vi.mock('$lib/utils/openExternal', () => ({ openExternal: mocks.openExternal }));
vi.mock('$lib/utils/appVersion', () => ({ resolveUpdateTarget: async () => mocks.target }));

import { openLatestAppUpdate } from './openLatestAppUpdate';

describe('openLatestAppUpdate', () => {
  beforeEach(() => mocks.openExternal.mockClear());

  it('opens the resolved target url externally', async () => {
    mocks.target = { kind: 'external', url: 'https://example.test/update' };
    await openLatestAppUpdate('1.9.2');
    expect(mocks.openExternal).toHaveBeenCalledWith('https://example.test/update');
  });

  it('opens nothing when the target is a reload', async () => {
    mocks.target = { kind: 'reload', url: '' };
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    await openLatestAppUpdate(null);
    expect(reload).toHaveBeenCalled();
    expect(mocks.openExternal).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
