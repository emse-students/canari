import { createLastAnswerCache } from '$lib/localCopies/lastAnswerCache';

/**
 * THE TEXT OF A TRANSCRIBED VOICE NOTE, kept ON THIS DEVICE ONLY: one sealed slot of the account's
 * local copies (device key), newest first, the oldest leaving past {@link TRANSCRIPT_LIMIT}. It is
 * never sent to a server and never written in clear; a sign-out or a change of account empties it
 * (charter principle 1, your messages are yours: [principes](docs/principes.md)).
 *
 * A TRANSCRIPT IS PART OF ITS MESSAGE and must not outlive it: it is keyed by the message
 * (`conversationId` and `messageId`, kept in the value too) so that {@link ./transcriptErasure}
 * can ask the message store, after every write, whether the note is still there.
 */
const TRANSCRIPT_SLOT = 'copy:voice-transcripts';

/** Transcripts kept. A long one is a few KB: 200 stay far below what the sealed store already holds. */
const TRANSCRIPT_LIMIT = 200;

/** The message a voice note belongs to. */
export interface NoteId {
  conversationId: string;
  messageId: string;
}

/** What is kept for one note. */
export interface StoredTranscript extends NoteId {
  text: string;
}

/** The slot key of a note. */
export function transcriptKey(note: NoteId): string {
  return `${note.conversationId}/${note.messageId}`;
}

/** Narrows a stored value to the shape this build draws; anything else is deleted unread. */
function parseTranscript(value: unknown): StoredTranscript | null {
  if (typeof value !== 'object' || value === null) return null;
  const { text, conversationId, messageId } = value as Record<string, unknown>;
  if (typeof text !== 'string' || text.length === 0) return null;
  if (typeof conversationId !== 'string' || typeof messageId !== 'string') return null;
  if (!conversationId || !messageId) return null;
  return { text, conversationId, messageId };
}

const cache = createLastAnswerCache<StoredTranscript>({
  slot: TRANSCRIPT_SLOT,
  max: TRANSCRIPT_LIMIT,
  parse: parseTranscript,
});

/** What the erasure needs of the store: a seam a test replaces. */
export interface TranscriptStore {
  all(): Promise<StoredTranscript[]>;
  forget(note: NoteId): void;
}

/** The stored transcript of a note, or `null`. */
export async function recallTranscript(note: NoteId): Promise<string | null> {
  return (await cache.recall(transcriptKey(note)))?.text ?? null;
}

/** Keeps the transcript of a note on this device. */
export function rememberTranscript(note: NoteId, text: string): Promise<void> {
  return cache.remember(transcriptKey(note), { ...note, text });
}

/** The production store of the erasure. */
export const transcriptStore: TranscriptStore = {
  all: async () => (await cache.all()).map(([, value]) => value),
  forget: (note) => cache.forget(transcriptKey(note)),
};
