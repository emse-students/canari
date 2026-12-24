/** One Redis-stream history row as returned by the delivery service. */
export type HistoryStreamRow = {
  id?: string;
  sender_id: string;
  /**
   * The DEVICE that wrote the frame, which is the only thing that can tell a replay its own rows
   * from the ones it must read.
   *
   * `history:{groupId}` is one stream per group and necessarily holds this device's own frames -
   * the other members read it. MLS refuses them by construction (`CannotDecryptOwnMessage`), and
   * `sender_id` cannot filter them out because the SAME user's other device wrote frames that are
   * both decryptable and wanted. Recorded by the server at `XADD`, from the request body, which is
   * the last point where it is known.
   *
   * The server writes it on every row (the stream holds none older than the retention window, and
   * the oldest row without it dates from before 2026-08-15). Typed optional only so a test fixture
   * need not name a device; an absent value is never ours by `isFrameFromThisDevice`.
   */
  sender_device_id?: string;
  content: string;
  timestamp: string;
  /**
   * `'1'` when the frame must not notify - a mutation (reaction, edit, deletion, read receipt)
   * rather than a message. Recorded by the server at write time because the payload is ciphertext
   * and nothing downstream can classify it afterwards.
   *
   * Absent on entries written before the stream carried mutations at all, where a frame being in
   * the stream already implied it was visible.
   */
  silent?: string;
};

/**
 * One history page, plus the stream head the server saw when it read it.
 *
 * `head` is the upper bound a walk must carry for the rest of its pages (`until`), and it is ONE of
 * the two ends that keep the archive replay and the live delivery queue from ever handing MLS the
 * same frame. The archive holds every frame, including those still queued for delivery, so a walk
 * bounded by "the tail whenever I reach it" necessarily covers rows appended while it was running -
 * exactly the ones the queue is about to deliver. Pinned at the start, nothing above it is fetched,
 * decrypted or ledgered at all.
 *
 * The other end is the mailbox barrier, and the ORDER between them is load-bearing: the head is
 * pinned FIRST and the mailbox emptied after (`replayConversationHistory`). Emptying first left the
 * frames sent in between in both sets - the window every `Duplicate delivery ... already read by
 * the archive replay` line came through (WP-DUPDELIVERY-1).
 *
 * Undefined when the group's stream is empty, or when the server predates the bound - see
 * `docs/wiki/legacy-compatibility.md`.
 */
export type HistoryPage = {
  rows: HistoryStreamRow[];
  head?: string;
};
