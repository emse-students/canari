import { subscribeMessageWrites, type TouchedConversations } from '$lib/db/messageWrites';
import { transcriptStore, type NoteId, type TranscriptStore } from './transcriptCache';

/** What the erasure reads of a message row: whether it is a tombstone. */
export interface NoteRow {
  deleted?: boolean;
}

/** How the erasure reads the message store. `null` answers "no key in hand": nothing can be asked now. */
export type NoteSource = (
  conversationId: string,
  ids: readonly string[]
) => Promise<Map<string, NoteRow> | null>;

/**
 * Forgets the transcripts whose note is gone, among those a write touched (`'sweep'`: all of them).
 *
 * A note is gone when its row is absent from the store (the sender's or my own delete once applied,
 * a retention sweep, a conversation erased or left: all of them reach the store as `deleteMessage`,
 * `deleteOldMessages`, `deleteMessagesForConversation`, `deleteConversation` or `clear`) or is a
 * TOMBSTONE (`deleted`: the sender's "delete for everyone", a moderation removal). A read that fails
 * erases its candidates: the safe direction for a private text that can be made again.
 */
export async function reconcileTranscripts(
  touched: TouchedConversations | 'sweep',
  source: NoteSource,
  store: TranscriptStore = transcriptStore
): Promise<number> {
  const held = await store.all();
  const candidates = held.filter((note) => {
    if (touched === 'sweep' || touched === 'all') return true;
    return touched.some(
      (t) =>
        t.conversationId === note.conversationId &&
        (t.ids === 'all' || t.ids.includes(note.messageId))
    );
  });
  const byConversation = new Map<string, NoteId[]>();
  for (const note of candidates) {
    const list = byConversation.get(note.conversationId) ?? [];
    list.push(note);
    byConversation.set(note.conversationId, list);
  }
  let forgotten = 0;
  for (const [conversationId, notes] of byConversation) {
    let rows: Map<string, NoteRow> | null;
    try {
      rows = await source(
        conversationId,
        notes.map((n) => n.messageId)
      );
    } catch (err) {
      console.error('[transcription] could not ask the store about notes, erasing their text', {
        notes: notes.length,
        error: err instanceof Error ? err.name : 'unknown',
      });
      for (const note of notes) store.forget(note);
      forgotten += notes.length;
      continue;
    }
    if (rows === null) {
      console.debug('[transcription] no key in hand, transcripts not checked now');
      continue;
    }
    for (const note of notes) {
      const row = rows.get(note.messageId);
      if (!row || row.deleted) {
        console.debug('[transcription] the note is gone, erasing its text', {
          tombstone: !!row,
        });
        store.forget(note);
        forgotten++;
      }
    }
  }
  return forgotten;
}

/**
 * Keeps every stored transcript tied to its note: sweeps now (what was deleted while this was not
 * listening) and after every message write of this realm. Returns the unbind.
 */
export function bindTranscriptErasure(
  source: NoteSource,
  store: TranscriptStore = transcriptStore
): () => void {
  console.debug('[transcription] erasure bound');
  const run = (touched: TouchedConversations | 'sweep') => {
    reconcileTranscripts(touched, source, store).catch((err: unknown) => {
      console.error(
        '[transcription] the erasure failed',
        err instanceof Error ? err.name : 'unknown'
      );
    });
  };
  run('sweep');
  return subscribeMessageWrites((touched) => run(touched));
}
