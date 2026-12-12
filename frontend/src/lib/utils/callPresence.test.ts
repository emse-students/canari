import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch }));
vi.mock('$lib/mls-client/mlsDeliveryHttp', () => ({
  resolveMlsPublicUrls: () => ({ historyUrl: 'https://example.invalid' }),
}));
const showToast = vi.hoisted(() => vi.fn());
vi.mock('$lib/stores/toast.svelte', () => ({ showToast }));

import {
  CALL_PRESENCE_HEARTBEAT_MS,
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

describe('the presence heartbeat', () => {
  const claim = { deviceId: 'd1', active: true, callId: 'c1', groupId: 'g1' };
  const bodies = () => apiFetch.mock.calls.map(([, init]) => JSON.parse(init.body));

  beforeEach(() => {
    vi.useFakeTimers();
    apiFetch.mockResolvedValue(json({ ok: true }));
  });
  afterEach(() => vi.useRealTimers());

  it('renews an active presence on every beat, so a live call outlives the server lease', async () => {
    await publishCallPresence(claim);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(CALL_PRESENCE_HEARTBEAT_MS * 3);
    expect(apiFetch).toHaveBeenCalledTimes(4);
    expect(bodies().every((b) => b.active && b.callId === 'c1')).toBe(true);
    await publishCallPresence({ deviceId: 'd1', active: false });
  });

  it('stops beating once the call clears it, and never beats a clear', async () => {
    await publishCallPresence(claim);
    await publishCallPresence({ deviceId: 'd1', active: false });
    apiFetch.mockClear();
    await vi.advanceTimersByTimeAsync(CALL_PRESENCE_HEARTBEAT_MS * 5);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('keeps one heartbeat when a newer claim replaces the old one', async () => {
    await publishCallPresence(claim);
    await publishCallPresence({ ...claim, callId: 'c2' });
    apiFetch.mockClear();
    await vi.advanceTimersByTimeAsync(CALL_PRESENCE_HEARTBEAT_MS);
    expect(bodies()).toHaveLength(1);
    expect(bodies()[0].callId).toBe('c2');
    await publishCallPresence({ deviceId: 'd1', active: false });
  });

  it('survives a failed beat and tries again on the next', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await publishCallPresence(claim);
    apiFetch.mockRejectedValueOnce(new Error('offline'));
    await vi.advanceTimersByTimeAsync(CALL_PRESENCE_HEARTBEAT_MS * 2);
    expect(apiFetch).toHaveBeenCalledTimes(3);
    await publishCallPresence({ deviceId: 'd1', active: false });
  });
});
