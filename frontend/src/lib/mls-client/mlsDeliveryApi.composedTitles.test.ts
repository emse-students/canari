import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { MlsDeliveryApi, composedTitlesVersionForNative } from './mlsDeliveryApi';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * The device STATES the push-title capability on EVERY register-device body (server migration 243):
 * 1 from the Android native build only, 0 from web and iOS, so a reinstalled older build reads 0.
 */
async function registerBody(composedTitlesVersion: number): Promise<Record<string, unknown>> {
  const fetchFn = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ status: 'registered' }), {
      status: 201,
      headers: { 'content-type': 'application/json' },
    })
  );
  const client = new MlsDeliveryApi({
    environment: testServiceEnvironment(),
    historyUrl: 'https://example.test',
    getToken: async () => 'token',
    fetchImpl: fetchFn as unknown as typeof fetch,
  });
  client.userId = 'u1';
  client.deviceId = 'd1';
  await client.registerDeviceKeyPackage({
    keyPackageBase64: 'AAAA',
    notAfterSecs: 2_000_000_000,
    deviceOs: 'android',
    composedTitlesVersion,
  });
  return JSON.parse((fetchFn.mock.calls[0][1] as RequestInit).body as string);
}

describe('composedTitlesVersion on register-device', () => {
  it('is present on the body whatever its value, 0 included', async () => {
    expect((await registerBody(0)).composedTitlesVersion).toBe(0);
    expect((await registerBody(1)).composedTitlesVersion).toBe(1);
  });

  it('is 1 for Android and iOS native only', () => {
    expect(composedTitlesVersionForNative('android')).toBe(1);
    expect(composedTitlesVersionForNative('ios')).toBe(1);
    for (const os of ['web', 'windows', 'macos', 'linux', 'desktop', '']) {
      expect(composedTitlesVersionForNative(os)).toBe(0);
    }
  });

  it('both services pass it: the Tauri one by OS, the web one as 0', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const read = (p: string) => readFileSync(resolve(here, p), 'utf8');
    expect(read('../services/TauriMlsService.ts')).toContain(
      'composedTitlesVersion: composedTitlesVersionForNative(deviceOs)'
    );
    expect(read('../services/WebMlsService.ts')).toContain('composedTitlesVersion: 0,');
  });
});
