/**
 * The in-app log: the app's own console lines, redacted, kept on the device in a size-bounded ring,
 * and handed over only when the member asks for it (Settings > About, {@link ./appLogExport}).
 *
 * WHY. A store build logs no JavaScript anywhere: wry forwards `console.*` to logcat only when
 * `BuildConfig.DEBUG`, WKWebView keeps it to Safari's inspector, and the old `attachConsole()` call
 * listened in the opposite direction. So the `[SELECT]`, `[QUEUE]` and `[GRAINE]` lines of a heavy
 * phone could not be read at all (docs/wiki/frontend/mobile.md#the-in-app-log).
 *
 * WHAT ENTERS. `log`, `info`, `warn` and `error` from the one console wrapper
 * (`installConsoleIdTruncation`), each line passed through {@link redactLogLine} first - the raw
 * line is never stored. `debug` does not enter: it is `Log.d` at every function entry, the volume
 * that would push the lines a reading needs out of the ring, and none of the lines asked for is
 * debug. Workers have their own console and do not enter either.
 *
 * HOW IT IS STORED, AND WHAT IT COSTS. Lines are batched in memory and written to IndexedDB
 * (`CanariDBLog`, the same database on web and in the Tauri WebView) as ONE new record per flush:
 * nothing already written is ever rewritten, so a flush writes what it adds and no more - unlike the
 * MLS state, which is rewritten whole. A flush happens when the batch reaches
 * {@link FLUSH_CHARS} or {@link FLUSH_LINES}, when the app leaves the screen, before an export,
 * on every ERROR line (a WARN rides along in the batch), and at a named milestone
 * ({@link flushAppLogAtMilestone}); never on a timer. The last two exist because a process or
 * WebContent kill loses the unwritten batch, which is exactly the lines that explain it: a call
 * whose app died during setup left NO line from four minutes before the death. They are bounded by
 * EVENTS, never by line volume: L, I and W lines never ask for a write, an error storm coalesces
 * into one write in flight plus one queued, and the call lifecycle names about five milestones per
 * call. After the write, the oldest records are deleted until the total is under
 * {@link MAX_PERSISTED_CHARS} AND the count is under {@link MAX_PERSISTED_RECORDS}: the ring is
 * bounded by SIZE and by RECORDS, so many small event writes cannot grow the (key, size) walk every
 * write does.
 *
 * A WRITE CUT SHORT BY LEAVING THE SCREEN IS NOT A STORAGE FAILURE. WebKit aborts the IndexedDB
 * transactions in flight when it suspends a backgrounded WebView (it must not hold the SQLite lock
 * while suspended), so on iOS the leave-screen flush loses that race (read on the iPhone 12,
 * 1.2.9-alpha.3). Off screen is KNOWN here, from the same signal that asked for the flush: such a
 * failure keeps its lines, drops the connection, and writes them when the app is back on screen.
 * A failure ON screen does NOT end persistence either (1.10.3-alpha.3, iPhone 12: the ring stopped at
 * 07:57:56 and nothing reached disk for the 12 minutes until the app was killed, because the first
 * failed write on screen ended the writer for the rest of the session and its own accusing line sat
 * in the memory batch it could never write). The state reads `failed` in the export, the lines are
 * KEPT (re-queued, under the memory bound), the failure is said ONCE, and the next write the app asks
 * for anyway (a batch of {@link FLUSH_LINES} new lines, an ERROR, a milestone, leaving the screen,
 * an export) tries again: the first one that lands returns the state to `ok` and says so. No timer,
 * no loop. Only a runtime with no IndexedDB, or a wipe, ends it for good.
 *
 * A WRITER THAT STOPPED LEAVES A DURABLE TRACE: `canari_applog_write_failed` (`localStorage`, mobile
 * shells, like the marker below) holds when the first failed write of a streak happened and is cleared
 * once a write lands. Still set at the next boot, the session ended with its writer stopped, and
 * that boot says so ({@link reportPreviousWriterStall}).
 *
 * AN UNCLEAN END IS REPORTED AT THE NEXT BOOT. A durable marker (`canari_applog_on_screen`, in
 * `localStorage`: a synchronous write that needs no flush and no open database) is set while the
 * app is on screen, set to `leaving:<epoch ms>` at the leave-screen edge, and cleared once the leave-screen
 * write has settled. A marker still `1` at boot means the previous session ended ON screen (a W
 * line); one still `leaving:<when>` means its leave-screen write never settled - killed while
 * leaving, or suspended mid-write and reclaimed in the background, which the marker cannot tell
 * apart, so it is an I line that accuses nothing. A jetsam after the write settled finds the marker
 * cleared and is never reported. It is kept on the mobile shells only, the ones that speak the
 * `canari:foreground` contract: two browser tabs share `localStorage` (a second tab would read the
 * first one's marker as a crash), and a desktop window close or quit may fire neither
 * `visibilitychange` nor `pagehide`. The report is ONE line naming the last line that reached
 * disk, which bounds when the session died.
 *
 * A LOSS AT A RECORD SEAM IS REPORTED, NOT INFERRED. Every line gets a sequence number (per session,
 * from 1) when it is captured, and every record carries its session, its first and last number and
 * the numbers the memory bound dropped from its FRONT (`droppedFront`). {@link countSeamGaps}
 * compares each record with the highest number any earlier record of the SAME session reached (another
 * tab's records interleave and are read apart) and counts what is missing between them, minus what
 * the memory bound already explains: the export header's `gapLines` is the UNEXPLAINED loss only, and
 * `overlapLines` counts numbers stored twice. A failed write that is re-queued keeps its numbers, so it
 * leaves no gap. The count is `null` ("not measured") when the records could not be read.
 *
 * A BROWSER TAB TAGS ITS LINES (`[tab ab12]`, {@link tabLogTag}): tabs share this database, so a
 * leader's and a follower's lines interleave in one export and must say whose they are.
 *
 * IT NEVER LOGS THROUGH THE CONSOLE FROM INSIDE A CAPTURE (that would recurse); its own failures
 * are written as lines of the log itself and printed through the console outside the capture.
 */
import { isPageHiddenError } from '$lib/mobile/pageHidden';
import { isAppInForeground, onAppScreenChange } from './appForeground';
import { isMobileTauriRuntime } from './appVersion';
import { holdWhileLeaving } from './backgroundFlush';
import {
  appendSpill,
  discardSpill,
  isSpillAvailable,
  readSpill,
  type SpillRecord,
} from './appLogSpill';
import { renderLogPayload } from './Log';
import { IdbConnection } from '$lib/db/idbConnection';
import { redactLogLine, type RedactedLine } from './appLogRedact';
import { tabLogTag } from './tabIdentity';
import { yieldToMainThread } from './scheduling/yieldToMainThread';

/** The console methods that enter the log. `debug` is deliberately absent (see the module doc). */
export type CapturedLevel = 'log' | 'info' | 'warn' | 'error';

/** The ring's bound on disk, in UTF-16 code units (a redacted line is ASCII, so ~bytes). */
export const MAX_PERSISTED_CHARS = 2 * 1024 * 1024;
/** A batch is written once it holds this much text... */
export const FLUSH_CHARS = 32 * 1024;
/** ...or this many lines, whichever comes first. */
export const FLUSH_LINES = 200;
/**
 * What the memory may hold when nothing can be written (no IndexedDB, or a failed write): the
 * oldest pending lines go first, and the export says how many.
 */
export const MAX_PENDING_CHARS = 256 * 1024;
/**
 * The ring's bound in RECORDS, beside the size bound: event-driven writes are small, and a storm
 * of them would otherwise leave tens of thousands of records for every write to walk and sort.
 * 64 full batches fit the size bound, so this is only reached by small ones.
 */
export const MAX_PERSISTED_RECORDS = 512;

const DB_NAME = 'CanariDBLog';
const STORE = 'chunks';
const BY_CHARS = 'byChars';
/** The durable "the app is on screen" marker. Present = set; see the module doc. */
const ON_SCREEN_KEY = 'canari_applog_on_screen';
/** Set while a write that failed on screen has not been followed by one that landed: `<epoch ms>`. */
const WRITE_FAILED_KEY = 'canari_applog_write_failed';

const LEVEL_LETTER: Record<CapturedLevel, string> = { log: 'L', info: 'I', warn: 'W', error: 'E' };

/** One persisted batch. The key is IndexedDB's auto-increment, so two tabs never collide. */
interface Chunk {
  chars: number;
  text: string;
  /** The writing session (one page load); absent from a record an older build stored. */
  session?: string;
  /** The sequence numbers of the first and last line, and how many lines the record holds. */
  firstSeq?: number;
  lastSeq?: number;
  /** Numbers the memory bound dropped from the front of this record's lines: already counted as dropped. */
  droppedFront?: number;
  /** IndexedDB's key of the record, attached on read; the durable identity of a seam. */
  key?: number;
}

/** One hole between two records of a session: the record after it and what no drop explains. */
export interface SeamGap {
  /** The key of the record AFTER the hole; absent in a test that gives none. */
  key: number | undefined;
  unexplained: number;
}

/** What the seams of a ring say: the unexplained holes, and the numbers stored twice. */
export interface SeamReport {
  gaps: SeamGap[];
  missing: number;
  overlap: number;
}

/**
 * Compares each record with the HIGHEST number an earlier record of its session reached (a high-water
 * mark, so a record that overlaps one before it cannot hide a hole after it). The numbers between
 * the mark and the record's first number are the gap; the part of it the record says the memory
 * bound dropped (`droppedFront`) is explained and not counted. A number at or below the mark is
 * stored twice. A record without numbers (an older build's) and the first of a session are never
 * compared. Pure, so the seam rule is tested without a database.
 */
export function countSeamGaps(
  chunks: ReadonlyArray<
    Pick<Chunk, 'session' | 'firstSeq' | 'lastSeq' | 'droppedFront'> & { key?: number }
  >
): SeamReport {
  const highBySession = new Map<string, number>();
  const gaps: SeamGap[] = [];
  let missing = 0;
  let overlap = 0;
  for (const { session, firstSeq, lastSeq, droppedFront, key } of chunks) {
    if (session === undefined || firstSeq === undefined || lastSeq === undefined) continue;
    const high = highBySession.get(session);
    if (high !== undefined) {
      if (firstSeq > high + 1) {
        const unexplained = Math.max(0, firstSeq - high - 1 - (droppedFront ?? 0));
        if (unexplained > 0) {
          missing += unexplained;
          gaps.push({ key, unexplained });
        }
      } else if (firstSeq <= high) {
        overlap += Math.min(high, lastSeq) - firstSeq + 1;
      }
    }
    highBySession.set(session, Math.max(high ?? lastSeq, lastSeq));
  }
  return { gaps, missing, overlap };
}

let pending: string[] = [];
/** The sequence number of each pending line, parallel to {@link pending}. */
let pendingSeqs: number[] = [];
/** Why nothing is being written, when nothing is. Shown in the export header. */
export type PersistenceState = 'ok' | 'unavailable' | 'failed' | 'discarded';

/** Numbers the memory bound dropped from the front of the pending lines since they were last taken. */
let pendingDroppedFront = 0;
let pendingChars = 0;
/** The last number handed to a line this session; a line's number is fixed when it is captured. */
let lastSeq = 0;
/** This page load's id: the key under which {@link countSeamGaps} reads its records as one run. */
const SESSION = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
let droppedLines = 0;
let redactedValues = 0;
let persistence: PersistenceState = 'ok';
let persistenceError = '';
let flushChain: Promise<void> = Promise.resolve();
let capturing = false;
let lifecycleInstalled = false;
/** The app has left the screen and not come back - set by {@link installAppLogFlushTriggers}. */
let offScreen = false;
/**
 * A write was cut short off screen: the batch thresholds stop asking for writes until the app is
 * back on screen, so a suspended WebView is not asked again for every line that arrives.
 */
let holdingForScreen = false;
/** An event-driven flush is queued and has not started: another request would only add a write. */
let eventFlushQueued = false;
/** The "write cut short" line was said for the current leave: reset when the app is back on screen. */
let cutShortSaid = false;
/** Writes that failed on screen since the last one that landed (0 when the writer is healthy). */
let failedWrites = 0;
/** Lines captured since the last failed write: a retry is asked for every FLUSH_LINES of them. */
let linesSinceFailure = 0;
/** No write can ever land in this runtime or document: nothing is attempted. */
const writerEnded = (): boolean => persistence === 'unavailable' || persistence === 'discarded';
/**
 * Counts the screen edges (each leave, each return), so a leave-screen write that settles after a
 * later edge does not clear the marker that edge set ({@link leaveScreen}).
 */
let screenEdges = 0;
/** The marker could not be read or written: said once, not at every screen edge. */
let markerFailureSaid = false;

/** Turns one console call's arguments into the text of a line. */
function renderArgs(args: readonly unknown[]): string {
  return args.map((a) => (typeof a === 'string' ? a : renderLogPayload(a))).join(' ');
}

/** Two digits, or three for milliseconds. */
function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

/** A local date-and-time stamp to the millisecond. The export header carries the UTC offset. */
function stamp(now: Date): string {
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`
  );
}

/** Appends one finished line to the batch, keeping the batch inside its memory bound. */
function push(line: string, seq: number, askFlush = true, handOff = true): void {
  pending.push(line);
  pendingSeqs.push(seq);
  pendingChars += line.length + 1;
  while (pendingChars > MAX_PENDING_CHARS && pending.length > 1) {
    const oldest = pending.shift() ?? '';
    pendingSeqs.shift();
    pendingDroppedFront++;
    pendingChars -= oldest.length + 1;
    droppedLines++;
  }
  // Off screen, every line is handed over AS IT IS CAPTURED, before any write can take it from the
  // batch: the leave sequence (LIFECYCLE, MLS hand-off, share targets) logs AFTER the screen edge,
  // some of it after an await, so an edge-only hand-off saved the lines before the leave and lost
  // the leave's own (iPhone 12, 1.11.0-alpha.3). No timer, no listener order: the line is handed
  // over by the call that captured it.
  if (handOff && offScreen && !handOffFailed) handOffToNative();
  if (!askFlush || holdingForScreen || writerEnded()) return;
  if (persistence === 'failed') {
    // A stopped writer is asked again once per FLUSH_LINES new lines, never at every line.
    if (++linesSinceFailure < FLUSH_LINES) return;
    linesSinceFailure = 0;
    void flushAppLog();
    return;
  }
  if (pendingChars >= FLUSH_CHARS || pending.length >= FLUSH_LINES) void flushAppLog();
}

/**
 * Asks for a write now, for an event that matters (an ERROR line, a milestone). Coalesced:
 * while one such request waits behind a running write, further requests add nothing, because the
 * write that runs takes everything pending when it starts. So the write rate follows the write
 * speed, never the line rate.
 */
function requestEventFlush(): void {
  // While a failure streak is open a retry comes from the FLUSH_LINES cadence only ({@link push}):
  // the logger's own "no longer written" error, and every unrelated ERROR line, would otherwise
  // force one more write against a store that refuses them (quota), at the rate of the errors.
  if (persistence === 'failed') return;
  if (writerEnded() || holdingForScreen || eventFlushQueued || pending.length === 0) return;
  eventFlushQueued = true;
  void flushAppLog();
}

/**
 * Writes the batch at a point whose lines the next minutes may need - a call starting, answering,
 * its first offer, its first connection, its end - because the process can die before any other
 * trigger fires. `reason` names the milestone: it is written as a line of its own, so a log that
 * stops is read against the last milestone it reached. Never throws.
 */
export function flushAppLogAtMilestone(reason: string): Promise<void> {
  captureConsoleLine('info', [`[APPLOG] milestone: ${reason}`]);
  requestEventFlush();
  return flushChain;
}

/**
 * Records one console call. Called by the console wrapper AFTER it printed, for the levels in
 * {@link CapturedLevel} only. Never throws: a log that can break the caller is worse than none.
 */
export function captureConsoleLine(level: CapturedLevel, args: readonly unknown[]): void {
  if (capturing) return;
  capturing = true;
  try {
    const { line, redactions } = redactLogLine(renderArgs(args));
    redactedValues += redactions;
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- read once, never stored
    push(`${stamp(new Date())} ${LEVEL_LETTER[level]} ${tabLogTag()}${line}`, ++lastSeq);
    if (level === 'error') requestEventFlush();
  } catch {
    droppedLines++;
  } finally {
    capturing = false;
  }
}

/**
 * The log database's connection - reopened when the system closes it (a WebView suspended for
 * hours), and closed on any `versionchange`: another tab upgrading, or the device wipe deleting it.
 * A DELETE is another tab's device wipe: this document then stops writing for the rest of its life,
 * exactly as {@link discardAppLog} does in the wiping tab, and the connection ENDS - a flush after it
 * would re-create the database the wipe's survey looks for.
 */
const logDb = new IdbConnection({
  name: DB_NAME,
  version: 1,
  upgrade: (db) => {
    const store = db.createObjectStore(STORE, { autoIncrement: true });
    // Lets a flush read every record's SIZE and key without reading the text.
    store.createIndex(BY_CHARS, 'chars');
  },
  onVersionChange: (event) => {
    if (event.newVersion !== null) return 'close';
    persistence = 'discarded';
    pending = [];
    pendingSeqs = [];
    pendingDroppedFront = 0;
    pendingChars = 0;
    return 'end';
  },
});

/** Adds one chunk and deletes the oldest ones until the ring is back under its bound. */
function writeChunk(tx: IDBTransaction, chunk: Chunk): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const store = tx.objectStore(STORE);
    let evicted = 0;
    store.add(chunk);
    // Read back (key, size) of every record - the one just added included, a transaction sees its
    // own writes - through the index, so no text is read to decide what to drop.
    const sizes: Array<[number, number]> = [];
    const cursor = store.index(BY_CHARS).openKeyCursor();
    cursor.onsuccess = () => {
      const c = cursor.result;
      if (c) {
        sizes.push([c.primaryKey as number, c.key as number]);
        c.continue();
        return;
      }
      sizes.sort((a, b) => a[0] - b[0]);
      let total = sizes.reduce((sum, [, chars]) => sum + chars, 0);
      // The newest chunk is never evicted, even alone over the bound: it is what was just asked for.
      for (
        let i = 0;
        i < sizes.length - 1 &&
        (total > MAX_PERSISTED_CHARS || sizes.length - i > MAX_PERSISTED_RECORDS);
        i++
      ) {
        store.delete(sizes[i][0]);
        total -= sizes[i][1];
        evicted++;
      }
    };
    tx.oncomplete = () => resolve(evicted);
    tx.onerror = () => reject(tx.error ?? new Error('log write failed'));
    tx.onabort = () => reject(tx.error ?? new Error('log write aborted'));
  });
}

/** Closes the log database's connection, if one is open, so the next write opens a fresh one. */
function dropConnection(): void {
  void logDb.close();
}

/**
 * Writes the pending batch as one record. Serialised: a flush asked for while one runs waits for
 * it, so two batches never race for the same eviction. Resolves once everything pending at the
 * call is on disk, or once persistence has stopped.
 */
export function flushAppLog(): Promise<void> {
  flushChain = flushChain.then(async () => {
    eventFlushQueued = false;
    if (writerEnded() || pending.length === 0) return;
    const lines = pending;
    const seqs = pendingSeqs;
    const droppedFront = pendingDroppedFront;
    const chars = pendingChars;
    const offScreenAtStart = offScreen;
    pending = [];
    pendingSeqs = [];
    pendingDroppedFront = 0;
    pendingChars = 0;
    try {
      const tx = await logDb.transaction(STORE, 'readwrite');
      await writeChunk(tx, {
        chars,
        text: lines.join('\n'),
        session: SESSION,
        firstSeq: seqs[0],
        lastSeq: seqs[seqs.length - 1],
        droppedFront,
      });
      if ((persistence as PersistenceState) === 'failed') noteWriterResumed();
    } catch (error) {
      // The wipe closed the connection under this write: the lines were asked to go, so they go,
      // and the state stays `discarded` rather than reading as a storage failure.
      // (The cast: the narrowing above does not see `discardAppLog` running during the await.)
      if ((persistence as PersistenceState) === 'discarded') return;
      const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      // Whatever broke, this connection is not reused: a suspended WebView may have lost it.
      dropConnection();
      // The lines go back in front of whatever arrived meanwhile, under the same memory bound.
      const arrived = pending;
      const arrivedSeqs = pendingSeqs;
      pending = [];
      pendingSeqs = [];
      // What the taken batch had lost from its front stays its front; what the ARRIVED lines lost lies
      // in the middle of the re-queued record, which no seam can see (it is in `droppedLines`).
      pendingDroppedFront = droppedFront;
      pendingChars = 0;
      if (offScreenAtStart || offScreen) {
        // Cut short by the suspension (module doc). WebKit delivers that abort on RESUME, so the
        // app may already be back: holding then would stop every batch write until the next
        // background. Held only while still off screen; otherwise written again at once.
        const stillOff = offScreen;
        holdingForScreen = stillOff;
        requeue(lines, seqs, arrived, arrivedSeqs);
        // Once per leave: pagehide and the screen change both leave, and each write is cut short.
        if (!cutShortSaid) {
          cutShortSaid = true;
          console.info(
            `[APPLOG] a write was cut short as the app left the screen (${reason}) - ${lines.length} lines kept, ${stillOff ? 'for the return' : 'written again now'}`
          );
        }
        if (!stillOff) void flushAppLog();
        return;
      }
      // Marked FIRST; the re-queue below asks for no flush (a retry is the next trigger's business).
      const firstOfStreak = persistence !== 'failed';
      persistence = typeof indexedDB === 'undefined' ? 'unavailable' : 'failed';
      persistenceError = reason;
      failedWrites++;
      requeue(lines, seqs, arrived, arrivedSeqs);
      linesSinceFailure = 0;
      if (persistence === 'failed' && firstOfStreak) writeWriterFailedMarker();
      // Once per streak, outside any capture (this runs after an await), so it enters the log like
      // any line - and reaches disk with the batch once a write lands again.
      if (firstOfStreak) {
        console.error(
          `[APPLOG] the in-app log is no longer written to disk (${persistence}): ${persistenceError}${persistence === 'failed' ? ' - the next write tries again' : ''}`
        );
      }
    }
  });
  return flushChain;
}

/** Puts a failed write's lines back in front of the ones that arrived meanwhile, numbers kept. */
function requeue(
  lines: readonly string[],
  seqs: readonly number[],
  arrived: readonly string[],
  arrivedSeqs: readonly number[]
): void {
  const all = [...lines, ...arrived];
  const allSeqs = [...seqs, ...arrivedSeqs];
  // No per-line hand-off here: the lines are re-queued in one go and handed over ONCE below (a
  // per-line call would post one invoke per not-yet-handed line and debug-log "nothing new" per line).
  for (let i = 0; i < all.length; i++) push(all[i], allSeqs[i], false, false);
  if (offScreen && !handOffFailed) handOffToNative();
}

/** A write landed after a streak of failed ones:
 the state is `ok` again, said once, marker cleared. */
function noteWriterResumed(): void {
  const failed = failedWrites;
  persistence = 'ok';
  persistenceError = '';
  failedWrites = 0;
  linesSinceFailure = 0;
  clearWriterFailedMarker();
  console.info(
    `[APPLOG] the in-app log is written to disk again after ${failed} failed write(s); ${droppedLines} lines dropped from memory this session`
  );
}

/** Sets the writer-stopped marker to now; a streak keeps its FIRST time. Never throws. */
function writeWriterFailedMarker(): void {
  if (!isMobileTauriRuntime()) return;
  try {
    if (localStorage.getItem(WRITE_FAILED_KEY) === null) {
      localStorage.setItem(WRITE_FAILED_KEY, String(Date.now()));
    }
  } catch (error) {
    sayMarkerFailure(error);
  }
}

/** Clears the writer-stopped marker. Never throws. */
function clearWriterFailedMarker(): void {
  if (!isMobileTauriRuntime()) return;
  try {
    localStorage.removeItem(WRITE_FAILED_KEY);
  } catch (error) {
    sayMarkerFailure(error);
  }
}

/** Everything in the log, oldest first, and what is known about its gaps. */
export interface AppLogSnapshot {
  text: string;
  lines: number;
  droppedLines: number;
  /**
   * Lines missing between two stored records of one session that the memory bound does not explain
   * ({@link countSeamGaps}); `null` when the records were not read (no storage, discarded, a failed read).
   */
  gapLines: number | null;
  /** Numbers stored by more than one record of one session; `null` when not measured. */
  overlapLines: number | null;
  redactedValues: number;
  persistence: PersistenceState;
  persistenceError: string;
}

/** How many stored lines the read-side redaction handles between two yields to the main thread. */
export const READ_BATCH_LINES = 250;

/** The stamp and level letter {@link captureConsoleLine} puts before every redacted line. */
const STORED_PREFIX_RE = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} [LIWE] )(.*)$/;

/**
 * Passes one STORED line through {@link redactLogLine} again, its stamp and level left as they are.
 * A line an older build wrote under weaker rules (`text="bisous"` before #1839) is redacted by
 * today's; a line this build wrote comes back unchanged, the redaction being idempotent.
 */
function redactStoredLine(stored: string): RedactedLine {
  const match = STORED_PREFIX_RE.exec(stored);
  if (!match) return redactLogLine(stored);
  const { line, redactions } = redactLogLine(match[2]);
  return { line: `${match[1]}${line}`, redactions };
}

/** Every stored record, in key order, each carrying its key. */
async function readChunks(): Promise<Chunk[]> {
  const tx = await logDb.transaction(STORE, 'readonly');
  const store = tx.objectStore(STORE);
  const [values, keys] = await Promise.all([
    new Promise<Chunk[]>((resolve, reject) => {
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result as Chunk[]);
      request.onerror = () => reject(request.error ?? new Error('log read failed'));
    }),
    new Promise<IDBValidKey[]>((resolve, reject) => {
      const request = store.getAllKeys();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('log read failed'));
    }),
  ]);
  return values.map((chunk, i) => ({ ...chunk, key: keys[i] as number }));
}

/** The durable memory of the seams already said (by record key), so an export never repeats one. */
const GAPS_SAID_KEY = 'canari_applog_gaps_said';
const GAPS_SAID_MAX = 64;

function readGapsSaid(): number[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(GAPS_SAID_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((k): k is number => typeof k === 'number') : [];
  } catch {
    return [];
  }
}

/** Says each unexplained seam once, ever: a W line per NEW gap, never one per export. */
function warnNewSeams(report: SeamReport): void {
  const said = readGapsSaid();
  const fresh = report.gaps.filter((g) => g.key === undefined || !said.includes(g.key));
  if (fresh.length === 0) return;
  const lines = fresh.reduce((sum, g) => sum + g.unexplained, 0);
  console.warn(
    `[APPLOG] ${lines} lines are missing between stored records of one session, in ${fresh.length} seam(s) the memory bound does not explain`
  );
  try {
    const keys = fresh.flatMap((g) => (g.key === undefined ? [] : [g.key]));
    localStorage.setItem(GAPS_SAID_KEY, JSON.stringify([...said, ...keys].slice(-GAPS_SAID_MAX)));
  } catch {
    // Said again at the next export: noisier, never wrong.
  }
}

/**
 * Reads the whole log: flushes the batch, then reads every record in key order - and redacts every
 * line AGAIN on the way out. Redaction at write time protects only what is written from then on;
 * the ring keeps up to {@link MAX_PERSISTED_CHARS} of lines older builds wrote, and this is the one
 * reader of it, so nothing leaves the device without passing today's rules.
 */
export async function readAppLog(): Promise<AppLogSnapshot> {
  await flushAppLog();
  const parts: string[] = [];
  let seams: SeamReport | null = null;
  // A ring that stopped being WRITTEN still holds what was written before: an export after a failed
  // write carried only the memory tail (19 KB) while 191 KB sat on disk (iPhone, 1.2.9-alpha.3).
  if (persistence === 'ok') {
    const chunks = await readChunks();
    seams = countSeamGaps(chunks);
    for (const chunk of chunks) parts.push(chunk.text);
  } else if (persistence === 'failed') {
    try {
      const chunks = await readChunks();
      seams = countSeamGaps(chunks);
      for (const chunk of chunks) parts.push(chunk.text);
    } catch (error) {
      // The storage that refused the write refuses the read too: the memory tail is all there is.
      // Printed after the awaits above, so outside any capture.
      console.error('[APPLOG] the stored log could not be read after a failed write', error);
    }
  }
  if (pending.length > 0) parts.push(pending.join('\n'));
  const stored = parts.join('\n');
  const storedLines = stored === '' ? [] : stored.split('\n');
  let reRedacted = 0;
  let linesChanged = 0;
  const out: string[] = [];
  // A full ring is ~5000 lines: one synchronous pass would hold the main thread for 1-3 s on a
  // phone. It yields every READ_BATCH_LINES lines - by COUNT, never by a clock.
  for (let i = 0; i < storedLines.length; i++) {
    if (i > 0 && i % READ_BATCH_LINES === 0) await yieldToMainThread();
    const { line, redactions } = redactStoredLine(storedLines[i]);
    reRedacted += redactions;
    if (redactions > 0) linesChanged++;
    out.push(line);
  }
  const text = out.join('\n');
  if (reRedacted > 0) {
    // Only lines an older build stored can change here: the redaction is idempotent, so a line
    // this build wrote counts 0. Printed after the awaits above, so outside any capture.
    console.info(
      `[APPLOG] ${reRedacted} values redacted at read, in ${linesChanged} lines an older build stored`
    );
  }
  if (seams) warnNewSeams(seams);
  return {
    text,
    lines: text === '' ? 0 : text.split('\n').length,
    droppedLines,
    gapLines: seams ? seams.missing : null,
    overlapLines: seams ? seams.overlap : null,
    redactedValues: redactedValues + reRedacted,
    persistence,
    persistenceError,
  };
}

/**
 * Empties the log and stops writing it for the rest of this process. The device wipe calls it
 * before deleting every `CanariDB*` database: an open connection would BLOCK that delete, and a
 * flush after it would re-create the database the survey is about to look for. A write still
 * running is aborted, so the delete that follows is not `blocked` by it.
 */
export function discardAppLog(): void {
  persistence = 'discarded';
  pending = [];
  pendingSeqs = [];
  pendingDroppedFront = 0;
  pendingChars = 0;
  void logDb.close({ discard: true });
}

/** Says once that the marker is unusable; its absence would silence the unclean-end report. */
function sayMarkerFailure(error: unknown): void {
  if (markerFailureSaid) return;
  markerFailureSaid = true;
  const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  console.warn(
    `[APPLOG] the on-screen marker cannot be kept (${reason}) - an unclean end goes unreported`
  );
}

/**
 * What the marker says of the session that wrote it: on screen, or leaving it since `leftAt` (epoch
 * ms; null when the value cannot be read as one) with its leave-screen write not settled yet. No
 * marker at all: the write settled, or nothing was ever set.
 */
type MarkerState = { kind: 'on-screen' } | { kind: 'leaving'; leftAt: number | null } | null;

/** The stored value for on screen: `'1'`, what every earlier build wrote too. */
const MARKER_ON_SCREEN = '1';
/** The stored prefix of a leave: `leaving:<epoch ms>`. */
const MARKER_LEAVING_PREFIX = 'leaving:';

/** Sets the marker to on screen, to leaving (now), or clears it. Never throws. */
function writeOnScreenMarker(state: 'on-screen' | 'leaving' | null): void {
  try {
    if (state === 'on-screen') localStorage.setItem(ON_SCREEN_KEY, MARKER_ON_SCREEN);
    else if (state === 'leaving') {
      localStorage.setItem(ON_SCREEN_KEY, `${MARKER_LEAVING_PREFIX}${Date.now()}`);
    } else localStorage.removeItem(ON_SCREEN_KEY);
  } catch (error) {
    sayMarkerFailure(error);
  }
}

/** What the previous session left in the marker. A storage that cannot be read reports null. */
function readOnScreenMarker(): MarkerState {
  try {
    const value = localStorage.getItem(ON_SCREEN_KEY);
    if (value === null) return null;
    if (!value.startsWith(MARKER_LEAVING_PREFIX)) return { kind: 'on-screen' };
    const leftAt = Number(value.slice(MARKER_LEAVING_PREFIX.length));
    return { kind: 'leaving', leftAt: Number.isFinite(leftAt) && leftAt > 0 ? leftAt : null };
  } catch (error) {
    sayMarkerFailure(error);
    return null;
  }
}

/** The stamp of the last line that reached disk, or `unknown` when none can be read. */
async function lastWrittenStamp(): Promise<string> {
  try {
    const tx = await logDb.transaction(STORE, 'readonly');
    const chunk = await new Promise<Chunk | undefined>((resolve, reject) => {
      const cursor = tx.objectStore(STORE).openCursor(null, 'prev');
      cursor.onsuccess = () => resolve(cursor.result?.value as Chunk | undefined);
      cursor.onerror = () => reject(cursor.error ?? new Error('log read failed'));
    });
    const lastLine = chunk ? chunk.text.slice(chunk.text.lastIndexOf('\n') + 1) : '';
    return STORED_PREFIX_RE.exec(lastLine)?.[1].trim().slice(0, 23) ?? 'unknown';
  } catch (error) {
    console.warn('[APPLOG] the last written line could not be read', error);
    return 'unknown';
  }
}

/**
 * At boot, once: the previous session's writer stopped (a write failed on screen) and no write
 * landed after it, so every line from that time on is NOT in the ring. Says when it stopped and
 * the last line that did reach disk; clears the marker so it is said once.
 */
async function reportPreviousWriterStall(): Promise<void> {
  let since: number | null = null;
  try {
    const value = localStorage.getItem(WRITE_FAILED_KEY);
    if (value === null) return;
    const parsed = Number(value);
    since = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    localStorage.removeItem(WRITE_FAILED_KEY);
  } catch (error) {
    sayMarkerFailure(error);
    return;
  }
  const last = await lastWrittenStamp();
  const at = since === null ? 'unknown' : stamp(new Date(since));
  console.warn(
    `[APPLOG] the previous session's log writer stopped at ${at} and never resumed: its lines after the last written one (${last}) are not in this log`
  );
}

/** What the system recorded of the previous process's death, as `canariProcessExit` answers it (Android). */
export interface PreviousProcessVerdict {
  /** A defect of its own, or a death at foreground/visible importance: the only deaths worth accusing. */
  inFront: boolean;
  reason: string;
  importance: string;
}

/**
 * Takes the native verdict on the previous process's death, ONCE per process (the native side hands
 * it to the first page only), asked now and settled when the shell answers. `null` where there is none to take: iOS, an older Android, a build
 * without the bridge, or a page reloaded in a live process. Never throws.
 */
async function takePreviousProcessVerdict(): Promise<
  PreviousProcessVerdict | null | 'page-hidden'
> {
  try {
    const bridge = (window as Window & { canariProcessExit?: { take(): Promise<string> | string } })
      .canariProcessExit;
    // A Promise since 2026-12-27 (the bridge is on the message port); the ask is POSTED at the call,
    // so it is still taken at every boot, before this session writes anything.
    const raw = await bridge?.take();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PreviousProcessVerdict>;
    if (
      typeof parsed.inFront !== 'boolean' ||
      typeof parsed.reason !== 'string' ||
      typeof parsed.importance !== 'string'
    ) {
      return null;
    }
    return { inFront: parsed.inFront, reason: parsed.reason, importance: parsed.importance };
  } catch (error) {
    if (isPageHiddenError(error)) {
      // The page is going away before the shell answered: neither a verdict nor a failure. The shell
      // keeps the verdict until a page acknowledges it, so the next document reports it.
      console.debug(
        "[APPLOG] the page was hidden before the previous process's verdict arrived: left to the next document"
      );
      return 'page-hidden';
    }
    console.warn(`[APPLOG] the previous process's verdict could not be read: ${String(error)}`);
    return null;
  }
}

/** Tells the shell this page has handled the previous process's verdict, so no later page is handed it. */
function acknowledgePreviousProcessVerdict(): void {
  try {
    (
      window as Window & { canariProcessExit?: { acknowledge?(): void } }
    ).canariProcessExit?.acknowledge?.();
  } catch (error) {
    console.warn(
      `[APPLOG] the previous process's verdict could not be acknowledged: ${String(error)}`
    );
  }
}

/**
 * At boot, once: a marker still set means the previous session ended on screen, or that its last
 * leave-screen write never settled (see the module doc). One line, written with the next batch.
 *
 * ON SCREEN IS A W: nothing normal ends a session in front. A WRITE THAT NEVER SETTLED IS AN I, on
 * every platform, because the marker cannot tell its two causes apart and only one is a fault: a
 * process killed while it was writing, or a WebView the system suspended mid-write and later
 * reclaimed in the background - WebKit settles such a write only on resume, and a backgrounded iOS
 * app that is jetsammed never resumes; Android's cached-app freezer can do the same. Reclaiming a
 * backgrounded app is normal and must never be reported as a fault, so the line accuses nothing: it
 * marks where the log may have lost its last lines, and when the app left the screen.
 */
async function reportPreviousSessionEnd(
  state: Exclude<MarkerState, null>,
  exit: PreviousProcessVerdict | null
): Promise<void> {
  const last = await lastWrittenStamp();
  if (state.kind === 'on-screen' && exit !== null && !exit.inFront) {
    // THE MARKER SAYS WHERE THE PAGE LAST WAS; THE SYSTEM SAYS WHERE THE PROCESS DIED. A cached or
    // service process was not on screen: the page is frozen the moment the app leaves, before the
    // leave edge could mark it (production 2026-12-19: 78 such lines, none a crash).
    console.info(
      `[APPLOG] the previous session's process ended in the background (reason=${exit.reason} importance=${exit.importance}) - not on screen, nothing crashed; last written line at ${last}`
    );
    return;
  }
  if (state.kind === 'on-screen') {
    console.warn(
      `[APPLOG] the previous session ended while on screen (killed or crashed) - last written line at ${last}`
    );
    return;
  }
  const left = state.leftAt === null ? 'unknown' : stamp(new Date(state.leftAt));
  console.info(
    `[APPLOG] the previous session's leave-screen write never settled (killed while leaving, or suspended and reclaimed in background) - left the screen at ${left}, last written line at ${last}`
  );
}

/** The highest sequence number already handed to the native process this session. */
let spilledThroughSeq = 0;

/**
 * Hands the lines not yet handed over to the native process, synchronously at the call (the invoke
 * is posted before this returns). The lines STAY pending: the IndexedDB write still runs, and at the
 * next boot {@link foldSpillIntoRing} stores only what that write did not. Never rejects; `null` when
 * there is nothing to hand over.
 */
function handOffToNative(): Promise<void> | null {
  if (!isSpillAvailable() || writerEnded()) return null;
  // No re-entry guard: a line captured while this runs is dropped by captureConsoleLine itself.
  const from = pendingSeqs.findIndex((n) => n > spilledThroughSeq);
  if (from < 0) {
    console.debug('[APPLOG] hand-off: nothing new to hand to the native process');
    return null;
  }
  const seqs = pendingSeqs.slice(from);
  const record: SpillRecord = {
    session: SESSION,
    firstSeq: seqs[0],
    lastSeq: seqs[seqs.length - 1],
    text: pending.slice(from).join('\n'),
  };
  // A run with holes carries its numbers, so the fold's trim is exact (see foldSpillIntoRing).
  if (seqs.length !== record.lastSeq - record.firstSeq + 1) record.seqs = seqs;
  spilledThroughSeq = record.lastSeq;
  const stretch = screenEdges;
  return appendSpill(record).then(
    () => undefined,
    (error: unknown) => {
      // Not handed: rewind to just before THIS record, never above a lower rewind another failed
      // record made meanwhile (overlapping invokes), so its lines are offered again at the next edge.
      spilledThroughSeq = Math.min(spilledThroughSeq, record.firstSeq - 1);
      // Said ONCE per off-screen stretch, and it ends the per-line hand-off until the next screen
      // edge: this line is itself captured (after an await), and re-offering it would post a bigger
      // record to a native side that just refused, looping at IPC speed.
      if (stretch !== screenEdges) {
        // A failure from an OLDER stretch must not mute (or speak for) the current one: not captured
        // (debug), its lines are re-offered by the rewind above.
        console.debug(
          `[APPLOG] a hand-off of an earlier off-screen stretch failed after the screen changed: ${String(error)}`
        );
        return;
      }
      if (handOffFailed) return;
      handOffFailed = true;
      console.error(
        `[APPLOG] the leave-screen hand-off to the native process failed (no per-line hand-off until the next screen edge): ${String(error)}`
      );
    }
  );
}

/** A hand-off failed in this off-screen stretch: the per-line hand-off stops until the next edge. */
let handOffFailed = false;

/**
 * At boot, before anything else is written: folds the native process's spill into the ring. A
 * record's lines are stored unless the ring already holds them (the IndexedDB write of the same
 * lines landed after the resume): per session, only the sequence numbers above the highest stored
 * one are added, so nothing is written twice and the order stays the order of capture. The records
 * are discarded natively only once stored; a failure leaves them for the next boot. Never throws.
 */
async function foldSpillIntoRing(): Promise<void> {
  if (!isSpillAvailable() || writerEnded()) return;
  try {
    const { records, raw, total, bad } = await readSpill();
    if (total === 0) return;
    const covered = new Map<string, number>();
    for (const chunk of await readChunks()) {
      if (chunk.session === undefined || chunk.lastSeq === undefined) continue;
      covered.set(chunk.session, Math.max(covered.get(chunk.session) ?? 0, chunk.lastSeq));
    }
    let recovered = 0;
    let stored = 0;
    // Per session in sequence order, sessions in file order: a failed record re-offered later in the
    // file (A fails, B lands, C carries A..B+1) would otherwise be trimmed by B's coverage and lose A.
    const sessionRank = new Map<string, number>();
    for (const r of records)
      if (!sessionRank.has(r.session)) sessionRank.set(r.session, sessionRank.size);
    const ordered = records
      .map((record, index) => ({ record, index }))
      .sort(
        (a, b) =>
          (sessionRank.get(a.record.session) ?? 0) - (sessionRank.get(b.record.session) ?? 0) ||
          a.record.firstSeq - b.record.firstSeq ||
          b.record.lastSeq - a.record.lastSeq ||
          a.index - b.index
      )
      .map((x) => x.record);
    for (const record of ordered) {
      const have = covered.get(record.session) ?? 0;
      if (record.lastSeq <= have) continue;
      let { firstSeq, text } = record;
      const lines = text.split('\n');
      const seqs = record.seqs;
      if (firstSeq <= have && seqs !== undefined && seqs.length === lines.length) {
        // A run with holes: keep exactly the lines whose number is not yet stored.
        const keep = seqs.map((n, i) => (n > have ? i : -1)).filter((i) => i >= 0);
        if (keep.length === 0) {
          // lastSeq says the record holds something new, its own numbers say it does not: corrupt.
          console.warn(
            `[APPLOG] a native hand-off record is inconsistent (numbers ${seqs[0]}..${seqs[seqs.length - 1]}, claimed ${record.firstSeq}..${record.lastSeq}, stored through ${have}) - skipped`
          );
          continue;
        }
        firstSeq = seqs[keep[0]];
        text = keep.map((i) => lines[i]).join('\n');
      } else if (firstSeq <= have && lines.length === record.lastSeq - firstSeq + 1) {
        // The overlap is a prefix of a contiguous run: keep the rest.
        lines.splice(0, have - firstSeq + 1);
        firstSeq = have + 1;
        text = lines.join('\n');
      }
      const tx = await logDb.transaction(STORE, 'readwrite');
      await writeChunk(tx, {
        chars: text.length,
        text,
        session: record.session,
        firstSeq,
        lastSeq: record.lastSeq,
        droppedFront: 0,
      });
      covered.set(record.session, record.lastSeq);
      recovered += text.split('\n').length;
      stored++;
    }
    await discardSpill(raw);
    console.info(
      `[APPLOG] native hand-off folded into the log: ${recovered} lines in ${stored} of ${total} record(s)${bad > 0 ? `, ${bad} unreadable` : ''}`
    );
  } catch (error) {
    // The wipe discarded the log under this fold: its lines were asked to go, nothing failed.
    if (writerEnded()) {
      console.debug('[APPLOG] the native hand-off fold stopped: the log was discarded');
      return;
    }
    // The records stay native and are tried again at the next boot.
    dropConnection();
    console.warn(`[APPLOG] the native hand-off could not be folded into the log: ${String(error)}`);
  }
}

/**
 * The app leaves the screen: writes the batch, and clears the marker ONLY ONCE THAT WRITE HAS
 * SETTLED. Clearing it first - synchronously, while the write was still on its way - meant a process
 * killed in between lost the lines AND the report that they were lost: a session's last minutes
 * vanished with no line at the next boot (owner's Android log, 2026-11-25). Until the write settles
 * the marker says `leaving:<when>`, so the next boot says the log may have lost its last lines
 * ({@link reportPreviousSessionEnd}).
 *
 * ON iOS THE LINES ARE FIRST HANDED TO THE NATIVE PROCESS ({@link handOffToNative}): the IndexedDB
 * write is the WebContent process's and freezes with it (iPhone 12, 1.10.3-alpha.7: a background task
 * around it did not land it), so the page cannot rely on that commit. The write still runs, held by
 * {@link holdWhileLeaving}; a write cut short anyway also settles it: its lines are kept for the
 * return and that loss is said at the time ({@link flushAppLog}), and a jetsam of a backgrounded app
 * is normal (see
 * the module doc). Back on screen before the write settled, the marker stays as the screen edge set it.
 */
function leaveScreen(keepMarker: boolean): void {
  offScreen = true;
  handOffFailed = false;
  const edge = ++screenEdges;
  if (keepMarker) writeOnScreenMarker('leaving');
  // On iOS the write is HELD OPEN by a background task (begun before it, ended when it settles, no
  // timer): iOS suspends the WebView seconds after the screen is left, and a write started without
  // the hold was cut off before it committed (iPhone 12, 2026-12-15: 12 minutes of lines lost).
  // The hand-off to the native process is started HERE, synchronously, while the page still runs:
  // the IndexedDB write below is the WebContent process's and freezes with it, the native append is
  // the one iOS lets finish (module doc, {@link handOffToNative}).
  // Both are started together, NOT chained: a hand-off reply that never comes back (a frozen IPC)
  // must not delay the IndexedDB write. The boot fold deduplicates whichever of the two landed.
  void handOffToNative();
  const written = holdWhileLeaving('applog', () => flushAppLog());
  // Cleared by THIS edge's write only: a return and a second leave meanwhile own the marker now.
  // A hold that throws (it should not: it catches its own work) leaves the marker as `leaving`, which
  // is the truth - the write is not known to have settled - and is said, never an unhandled rejection.
  void written.then(
    () => {
      if (keepMarker && edge === screenEdges) writeOnScreenMarker(null);
    },
    (error: unknown) => {
      console.error(`[APPLOG] the leave-screen write threw: ${String(error)}`);
    }
  );
}

/**
 * Flushes when the app leaves the screen (backgrounded, tab hidden, page unloading): the moment
 * after which the process may be killed without another word. Records that it is off screen, which
 * is what classifies a write the suspension cuts short, and writes what such a write kept once the
 * app is back. Also keeps the on-screen marker and, in the Tauri runtime, reports a previous
 * session that left it set. Idempotent.
 */
export function installAppLogFlushTriggers(): void {
  if (lifecycleInstalled || typeof window === 'undefined') return;
  lifecycleInstalled = true;
  // Read BEFORE this session sets its own marker.
  const keepMarker = isMobileTauriRuntime();
  const previous = keepMarker ? readOnScreenMarker() : null;
  // Taken at EVERY boot, marker or not: the native side hands it to the process's first page only.
  const exit = keepMarker ? takePreviousProcessVerdict() : Promise.resolve(null);
  // (peeked, not consumed: acknowledged below once reported)
  // The spill is folded FIRST, through the write chain, so the previous session's report names the
  // true last line and no write of this session lands before the lines that are older than it.
  const folded =
    keepMarker && isSpillAvailable()
      ? (flushChain = flushChain.then(() => foldSpillIntoRing()))
      : Promise.resolve();
  void exit.then(async (verdict) => {
    // A hidden page neither reports nor accuses, and does not acknowledge: the next document does.
    if (verdict === 'page-hidden') return;
    try {
      if (previous) {
        await folded;
        await reportPreviousSessionEnd(previous, verdict);
      }
    } finally {
      acknowledgePreviousProcessVerdict();
    }
  });
  if (keepMarker) void reportPreviousWriterStall();
  if (keepMarker && isAppInForeground()) writeOnScreenMarker('on-screen');
  onAppScreenChange((onScreen) => {
    if (!onScreen) {
      leaveScreen(keepMarker);
      return;
    }
    offScreen = false;
    handOffFailed = false;
    cutShortSaid = false;
    screenEdges++;
    if (keepMarker) writeOnScreenMarker('on-screen');
    // Back on screen: what a cut-short write kept is written now.
    if (holdingForScreen) {
      holdingForScreen = false;
      void flushAppLog();
    }
  });
  window.addEventListener('pagehide', () => leaveScreen(keepMarker));
}
