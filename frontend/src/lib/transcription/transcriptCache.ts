import { createLastAnswerCache } from '$lib/localCopies/lastAnswerCache';

/**
 * THE TEXT OF A TRANSCRIBED VOICE NOTE, kept ON THIS DEVICE ONLY: one sealed slot of the account's
 * local copies (device key), newest first, the oldest leaving past {@link TRANSCRIPT_LIMIT}. It is
 * never sent to a server and never written in clear; a sign-out or a change of account empties it
 * (charter principle 1, your messages are yours: [principes](docs/principes.md)).
 *
 * The key is the media id of the note, so the same note read twice is transcribed once.
 */
export const TRANSCRIPT_SLOT = 'copy:voice-transcripts';

/** Transcripts kept. A long one is a few KB: 200 stay far below what the sealed store already holds. */
export const TRANSCRIPT_LIMIT = 200;

/** Narrows a stored value to the text this build draws; anything else is deleted unread. */
export function parseTranscript(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

const cache = createLastAnswerCache<string>({
  slot: TRANSCRIPT_SLOT,
  max: TRANSCRIPT_LIMIT,
  parse: parseTranscript,
});

/** The stored transcript of a note, or `null`. */
export function recallTranscript(mediaId: string): Promise<string | null> {
  return cache.recall(mediaId);
}

/** Keeps the transcript of a note on this device. */
export function rememberTranscript(mediaId: string, text: string): Promise<void> {
  return cache.remember(mediaId, text);
}
