import { globalSession } from '$lib/stores/globalChatSingleton.svelte';
import { toBase64 } from '$lib/utils/hex';
import { Log } from '$lib/utils/Log';
import type { VssCode } from '$lib/wasm/mls_wasm.js';
import type { ReportIdentity } from './content';
import { dispositifHex, judged, VssError } from './engine';

/** Whether an unlocked Canari session can sign for its member on this device. */
export function canSignAsMember(): boolean {
  return globalSession.isLoggedIn && Boolean(globalSession.userId);
}

/**
 * Signs, with this device's Canari key, that its member files the report `code` opens. The signature
 * goes INSIDE the sealed report: only the referents see it, and the server receives the same request as
 * for an anonymous one.
 *
 * @throws VssError `no-session` once the session is closed, even while its keys are still in memory: the
 *   screen then says that the report is anonymous.
 */
export async function signAsMember(schemeId: string, code: VssCode): Promise<ReportIdentity> {
  if (!canSignAsMember()) throw new VssError('no-session');
  const mls = globalSession.ensureMls();
  const account = globalSession.userId;
  const device = mls.getDeviceId();
  const message = judged(() => code.identity_bytes(dispositifHex(schemeId), account, device));
  const signature = await mls.signWithDeviceCredential(message);
  Log.d('VSS', 'report signed for its member');
  return { account, device, signature: toBase64(signature) };
}
