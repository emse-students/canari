/**
 * A PULL ASKED OF A DESTROYED CLIENT NAMES ITS ASKER. The line accuses a caller that holds a client
 * let go of; without frames the caller stayed unfound across the web readings of 2026-12-04.
 * The mailbox barrier is not such a caller: on a destroyed client it asks for no pull.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseMlsService } from './BaseMlsService';

abstract class Harness extends BaseMlsService {
  protected override pausePlatformSocket(): void {}
}

function destroyedClient() {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const svc = new (Harness as unknown as new (platform: 'web' | 'tauri') => BaseMlsService)('web');
  Object.assign(svc, { userId: 'user-a', deviceId: 'dev-a', messageCallback: () => {} });
  svc.destroy();
  return { svc, error };
}

afterEach(() => vi.restoreAllMocks());

describe('a destroyed client', () => {
  it('pulls nothing and says who asked', async () => {
    const { svc, error } = destroyedClient();
    async function theAskerOfThePull() {
      await svc.fetchPendingMessages();
    }
    await theAskerOfThePull();
    const line = String(error.mock.calls[0]?.[0]);
    expect(line).toContain('on a DESTROYED MLS client');
    expect(line).toContain('Asked by');
    expect(line).toContain('theAskerOfThePull');
  });

  it('resolves a mailbox barrier without asking for a pull', async () => {
    const { svc, error } = destroyedClient();
    const pull = vi.spyOn(svc, 'fetchPendingMessages');
    await svc.waitForMessageQueueIdle('outbox flush', null);
    expect(pull).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});
