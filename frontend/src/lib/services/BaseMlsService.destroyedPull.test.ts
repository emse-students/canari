/**
 * A PULL ASKED OF A DESTROYED CLIENT NAMES ITS ASKER. The line accuses a caller that holds a client
 * let go of; without frames the caller stayed unfound across the web readings of 2026-12-04.
 */
import { describe, expect, it, vi } from 'vitest';
import { BaseMlsService } from './BaseMlsService';

abstract class Harness extends BaseMlsService {
  protected override pausePlatformSocket(): void {}
}

describe('fetchPendingMessages on a destroyed client', () => {
  it('pulls nothing and says who asked', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const svc = new (Harness as unknown as new (platform: 'web' | 'tauri') => BaseMlsService)(
      'web'
    );
    Object.assign(svc, { userId: 'user-a', deviceId: 'dev-a' });
    svc.destroy();
    async function theAskerOfThePull() {
      await svc.fetchPendingMessages();
    }
    await theAskerOfThePull();
    const line = String(error.mock.calls[0]?.[0]);
    expect(line).toContain('on a DESTROYED MLS client');
    expect(line).toContain('Asked by');
    expect(line).toContain('theAskerOfThePull');
  });
});
