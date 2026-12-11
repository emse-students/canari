// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { IMlsService } from '$lib/mls-client';

/**
 * A member admitted while a group call rings is rung from the server's `call_ring` frame, not from
 * the MLS invite (sealed before its leaf). The ring is raised through `handleCallSignal` so every
 * gate (calls off, call permission, block, busy, ended call) stays in ONE place; what this entry
 * owns is the shape of the invite it stands for and the dedupe of a call already held.
 */
vi.mock('./pageGatewaySocket', () => ({
  reportPageRingingCall: vi.fn(),
  reportPageGatewaySocket: vi.fn(),
  nextPageRingHolder: (kind: string) => `${kind}-1`,
}));
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => false }));
vi.mock('$lib/features', () => ({ CALLS_ENABLED: true, CALLS_VIDEO_ENABLED: true }));
vi.mock('../workers/encryption.worker?worker', () => ({ default: class {} }));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({ appendLog: vi.fn() }));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: vi.fn() }));
vi.mock('$lib/utils/callPresence', () => ({ publishCallPresence: vi.fn(async () => {}) }));
vi.mock('$lib/stores/auth', () => ({ getToken: () => 'token' }));

const { CallService } = await import('./CallService');
const fakeMls = { getDeviceId: () => 'device-1' } as unknown as IMlsService;

const ring = {
  groupId: 'group-1',
  callId: 'call-1',
  callerId: 'caller',
  hasVideo: true,
  ringTimeoutMs: 42_000,
};

describe('ringFromServer', () => {
  it('raises the ring as the group invite it stands for, with the window the server left', async () => {
    const service = new CallService(fakeMls);
    const signal = vi.spyOn(service, 'handleCallSignal').mockResolvedValue();

    await service.ringFromServer(ring, 'me', 'device-1');

    expect(signal).toHaveBeenCalledTimes(1);
    expect(signal).toHaveBeenCalledWith(
      'caller',
      'group-1',
      { callId: 'call-1', offerSdp: 'START', hasVideo: true, ringTimeoutMs: 42_000 },
      'me',
      'device-1',
      true
    );
  });

  it('does not ring a call this device already holds (the invite or the frame twice)', async () => {
    const service = new CallService(fakeMls);
    const signal = vi.spyOn(service, 'handleCallSignal').mockResolvedValue();
    service.currentCallId = 'call-1';

    await service.ringFromServer(ring, 'me', 'device-1');

    expect(signal).not.toHaveBeenCalled();
  });
});
