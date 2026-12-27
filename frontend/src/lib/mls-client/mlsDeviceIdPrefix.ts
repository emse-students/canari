import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/**
 * The prefix `BaseMlsService.resolveDeviceId` stores an enrolled device id under, per user.
 *
 * A LEAF module on purpose: the server (`lib/server/wasmPreload.ts`, read by `hooks.server.ts`) needs
 * this constant, and must not reach the browser storage code of `wasmPrefetch.ts` for it - that
 * chain pulled `@tauri-apps` into the SSR bundle (2026-12-27). `ssrNoTauriImport.test.ts` holds it.
 */
export const MLS_DEVICE_ID_PREFIX = ACCOUNT_KEY.deviceId('');
