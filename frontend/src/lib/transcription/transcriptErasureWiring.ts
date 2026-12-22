import { globalSession } from '$lib/stores/globalChatSingleton.svelte';
import { bindTranscriptErasure, type NoteRow, type NoteSource } from './transcriptErasure';

/** The message store of the account in hand, as the erasure reads it. */
const productionSource: NoteSource = async (conversationId, ids) => {
  const storage = globalSession.storage;
  const key = globalSession.deviceKeyB64;
  if (!storage || !key) return null;
  const { rows } = await storage.getMessagesByIds(conversationId, ids, key);
  return new Map<string, NoteRow>(
    [...rows].map(([id, row]) => [id, { deleted: row.isDeleted === true }])
  );
};

let unbind: (() => void) | null = null;

/** Binds the erasure once per page life; the first transcript block to mount asks for it. */
export function ensureTranscriptErasure(): void {
  if (unbind) return;
  unbind = bindTranscriptErasure(productionSource);
}
