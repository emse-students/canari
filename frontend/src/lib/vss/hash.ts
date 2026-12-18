import { toHex } from '$lib/utils/hex';

/** SHA-256, as the API and the signed chain write hashes. */
export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}
