import { openSealedBytes, sealBytes } from '$lib/encryption';

/**
 * ONE SEALED `localStorage` ENTRY: a JSON payload under the device key (AES-256-GCM, fresh IV, base64),
 * the shape the remembered mailbox password (`mail/sealedMailPassword.ts`) and the sealed drafts
 * (`sealedDraftStore.ts`) share. The payload carries its own account and slot, which the CALLER checks
 * when it opens: a ciphertext copied under another key does not open as that key's.
 */

/** The stored shape. */
export interface SealedEntry {
  v: 1;
  iv: string;
  ct: string;
}

/** Bytes as base64. */
export function toB64(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** Base64 as bytes. */
export function fromB64(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** The entry stored under `key`: `'absent'`, `'foreign'` (not this shape), or the entry. */
export function readSealedEntry(store: Storage, key: string): SealedEntry | 'absent' | 'foreign' {
  const raw = store.getItem(key);
  if (raw === null) return 'absent';
  try {
    const parsed = JSON.parse(raw) as Partial<SealedEntry>;
    if (parsed.v === 1 && typeof parsed.iv === 'string' && typeof parsed.ct === 'string') {
      return parsed as SealedEntry;
    }
  } catch {
    // Reported by the caller with the other shape refusal.
  }
  return 'foreign';
}

/** Seals `payload` under `deviceKeyB64`. */
export async function sealJson(payload: unknown, deviceKeyB64: string): Promise<SealedEntry> {
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const { iv, cipherText } = await sealBytes(plaintext, deviceKeyB64);
  return { v: 1, iv: toB64(iv), ct: toB64(cipherText) };
}

/** The payload `entry` holds under `deviceKeyB64`, or `null` when the key does not open it. */
export async function openSealedJson(
  entry: SealedEntry,
  deviceKeyB64: string
): Promise<unknown | null> {
  const plain = await openSealedBytes(fromB64(entry.ct), fromB64(entry.iv), deviceKeyB64);
  if (!plain) return null;
  try {
    return JSON.parse(new TextDecoder().decode(plain)) as unknown;
  } catch {
    // A plaintext that is not ours: the same answer as a tag that does not verify.
    return null;
  }
}
