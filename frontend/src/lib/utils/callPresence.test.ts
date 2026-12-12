import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch }));
vi.mock('$lib/mls-client/mlsDeliveryHttp', () => ({
  resolveMlsPublicUrls: () => ({ historyUrl: 'https://example.invalid' }),
}));
const showToast = vi.hoisted(() => vi.fn());
vi.mock('$lib/stores/toast.svelte', () => ({ showToast }));

import {
  publishCallPresence,
  resetSiblingCallWarning,
  warnIfSiblingDeviceInCall,
} from './callPresence';

const json = (body: unknown, ok = true, status = 200) => ({ ok, status, json: async () => body });

beforeEach(() => {
  vi.clearAllMocks();
  resetSiblingCallWarning();
});

describe('warnIfSiblingDeviceInCall', () => {
  it('warns once per sibling device, and not at all when none is in a call', async () => {
    apiFetch.mockResolvedValue(json({ active: true, deviceId: 'd2' }));
    expect(await warnIfSiblingDeviceInCall('d1')).toBe(true);
    expect(await warnIfSiblingDeviceInCall('d1')).toBe(true);
    expect(showToast).toHaveBeenCalledTimes(1);
    apiFetch.mockResolvedValue(json({ active: false }));
    expect(await warnIfSiblingDeviceInCall('d1')).toBe(false);
  });

  it('shows nothing on a refused status or a transport failure, and says so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    apiFetch.mockResolvedValue(json({}, false, 503));
    expect(await warnIfSiblingDeviceInCall('d1')).toBe(false);
    apiFetch.mockRejectedValue(new Error('offline'));
    expect(await warnIfSiblingDeviceInCall('d1')).toBe(false);
    expect(showToast).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('publishCallPresence', () => {
  it('accuses a refused write: a clear that never landed is what leaves a stale notice', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    apiFetch.mockResolvedValue(json({}, false, 500));
    await publishCallPresence({ deviceId: 'd1', active: false });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('HTTP 500'));
    warn.mockRestore();
  });
});
