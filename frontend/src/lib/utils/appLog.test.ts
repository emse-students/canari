// @vitest-environment happy-dom
/**
 * The in-app log's ring: what it writes, when, how much, and what it does when it cannot write.
 *
 * The write-amplification case is a MEASUREMENT, not a wish: the app already rewrites a 15 MB MLS
 * state, so this writer must cost what it adds and nothing more. It counts every character handed
 * to IndexedDB and compares it with the characters logged.
 */
import {
  IDBDatabase as FakeDatabase,
  IDBFactory,
  IDBObjectStore as FakeObjectStore,
} from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The read pass yields by line count; counted here, resolved at once so no test waits on a frame.
const yieldSpy = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock('./scheduling/yieldToMainThread', () => ({ yieldToMainThread: yieldSpy }));

// The screen signal, driven by hand: `screen.change(false)` is the app leaving the screen.
const screen = vi.hoisted(() => ({ on: true, change: (_onScreen: boolean) => {} }));
vi.mock('./appForeground', () => ({
  isAppInForeground: () => screen.on,
  onAppScreenChange: (onChange: (onScreen: boolean) => void) => {
    screen.change = onChange;
    return () => {};
  },
}));

// Which shell this is, driven by hand: the unclean-end marker is kept on the mobile shells only.
const shell = vi.hoisted(() => ({ mobile: false }));
vi.mock('./appVersion', () => ({ isMobileTauriRuntime: () => shell.mobile }));

// The tab tag, driven by hand: '' (a Tauri WebView) unless a case names a browser tab. The ring's
// arithmetic below is written for untagged lines.
const tab = vi.hoisted(() => ({ tag: '' }));
vi.mock('./tabIdentity', () => ({ tabLogTag: () => tab.tag }));

// The iOS background-task hold around the leave-screen write, recorded in order (the real one is a
// native task begun and ended through two commands; its own order is tested in backgroundFlush.test).
// `runs` holds each hold's own promise: a test awaits THAT (the settle event), never a microtask tick.
// `throwAfterWork` makes the hold itself reject, as a native failure past its own catches would.
const hold = vi.hoisted(() => ({
  events: [] as string[],
  runs: [] as Promise<void>[],
  throwAfterWork: false,
}));
vi.mock('./backgroundFlush', () => ({
  holdWhileLeaving: (reason: string, work: () => Promise<unknown>): Promise<void> => {
    hold.events.push(`begin:${reason}`);
    const run = (async () => {
      try {
        await work();
      } finally {
        hold.events.push(`end:${reason}`);
      }
      if (hold.throwAfterWork) throw new Error('hold broke');
    })();
    hold.runs.push(run);
    return run;
  },
}));

// The native hand-off (iOS only), an in-memory stand-in for the Rust spill file: records are kept as
// JSON the way the file keeps them, and every call is noted in `hold.events` so its order against the
// background-task hold is asserted.
const spill = vi.hoisted(() => ({
  available: false,
  file: [] as string[],
  failRead: false,
  hang: false,
  fail: false,
  manual: false,
  settles: [] as Array<(ok: boolean) => void>,
  invokes: 0,
  discarded: 0,
}));
vi.mock('./appLogSpill', () => ({
  isSpillAvailable: () => spill.available,
  appendSpill: (record: unknown): Promise<void> => {
    hold.events.push('spill:append');
    spill.invokes++;
    if (spill.fail) return Promise.reject(new Error('native append refused'));
    if (spill.manual) {
      // Overlapping invokes, settled by hand and in any order by the test.
      return new Promise<void>((resolve, reject) => {
        spill.settles.push((ok) => (ok ? resolve() : reject(new Error('native append refused'))));
      });
    }
    spill.file.push(JSON.stringify(record));
    // A frozen IPC: the reply never comes back.
    if (spill.hang) return new Promise<void>(() => {});
    return Promise.resolve();
  },
  readSpill: async () => {
    if (spill.failRead) throw new Error('native read refused');
    const records = spill.file.map((l) => JSON.parse(l));
    return { records, raw: [...spill.file], total: records.length, bad: 0 };
  },
  discardSpill: (raw: string[]): Promise<void> => {
    spill.discarded += raw.length;
    for (const line of raw) {
      const i = spill.file.indexOf(line);
      if (i >= 0) spill.file.splice(i, 1);
    }
    return Promise.resolve();
  },
}));

/** Settles every hold started so far (the leave-screen writes), whatever their outcome. */
async function holdsSettled(): Promise<void> {
  await Promise.allSettled(hold.runs);
}

/** One macrotask: lets every write queued by an event run, without calling the writer ourselves. */
const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const ON_SCREEN_KEY = 'canari_applog_on_screen';

/**
 * The first write runs on a REAL transaction, kept open by requests of its own until the test aborts
 * it; every later one aborts at once.
 */
function stallFirstTransaction(reached: () => void, takeAbort: (abort: () => void) => void): void {
  const real = FakeDatabase.prototype.transaction;
  let first = true;
  vi.spyOn(FakeDatabase.prototype, 'transaction').mockImplementation(function (
    this: IDBDatabase,
    ...args: Parameters<IDBDatabase['transaction']>
  ) {
    if (!first) throw new DOMException('Transaction aborted', 'AbortError');
    first = false;
    const tx = real.apply(this, args);
    let stalling = true;
    // Said from a request's answer: the writer has placed its own requests by then.
    const keepOpen = () => {
      if (!stalling) return;
      tx.objectStore('chunks').count().onsuccess = () => {
        reached();
        keepOpen();
      };
    };
    keepOpen();
    takeAbort(() => {
      stalling = false;
      tx.abort();
    });
    return tx;
  });
}

type AppLog = typeof import('./appLog');

let appLog: AppLog;

/** A harmless line just under the per-line cap, so every stored line is the same ~400 characters. */
const LINE = `[FILL] ${'abc '.repeat(93)}`.trimEnd();
/** What one stored line adds to a chunk: the stamp and level (` L `), the line, its newline. */
const STORED = '2026-10-13 09:11:51.157 L '.length + LINE.length + 1;

/**
 * Logs `count` lines the way an app does - spread over time, the writer keeping up - rather than in
 * one synchronous burst, which the memory bound would (correctly) cut to its last 256 KB.
 */
async function logSpread(count: number, line: (i: number) => string): Promise<void> {
  const perBatch = Math.ceil(appLog.FLUSH_CHARS / STORED);
  for (let i = 0; i < count; i++) {
    appLog.captureConsoleLine('log', [line(i)]);
    if ((i + 1) % perBatch === 0) await appLog.flushAppLog();
  }
  await appLog.flushAppLog();
}

/** Every record in the log database, read directly. */
async function records(): Promise<Array<{ chars: number; text: string }>> {
  // Opening a database that does not exist yet would CREATE it, empty, under the writer's version.
  const names = (await indexedDB.databases()).map((d) => d.name);
  if (!names.includes('CanariDBLog')) return [];
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open('CanariDBLog');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  const all = await new Promise<Array<{ chars: number; text: string }>>((resolve) => {
    const r = db.transaction('chunks').objectStore('chunks').getAll();
    r.onsuccess = () => resolve(r.result);
  });
  db.close();
  return all;
}

beforeEach(async () => {
  spill.available = false;
  spill.file = [];
  spill.failRead = false;
  spill.hang = false;
  spill.fail = false;
  spill.manual = false;
  spill.settles = [];
  spill.invokes = 0;
  spill.discarded = 0;
  hold.events.length = 0;
  hold.runs.length = 0;
  vi.resetModules();
  globalThis.indexedDB = new IDBFactory();
  appLog = await import('./appLog');
});

afterEach(() => {
  appLog.discardAppLog();
  vi.restoreAllMocks();
});

describe('the batch', () => {
  it('writes nothing until it is asked to, then ONE record for the whole batch', async () => {
    appLog.captureConsoleLine('log', ['[QUEUE] one']);
    appLog.captureConsoleLine('info', ['[GRAINE] two']);
    await Promise.resolve();
    expect(await records()).toHaveLength(0);

    await appLog.flushAppLog();
    const stored = await records();
    expect(stored).toHaveLength(1);
    expect(stored[0].text).toMatch(/ L \[QUEUE\] one\n.* I \[GRAINE\] two$/);
  });

  it('flushes by itself once it holds FLUSH_LINES lines - by count, never by a clock', async () => {
    for (let i = 0; i < appLog.FLUSH_LINES; i++) appLog.captureConsoleLine('info', [`[N] ${i}`]);
    await appLog.flushAppLog();
    const stored = await records();
    expect(stored).toHaveLength(1);
    expect(stored[0].text.split('\n')).toHaveLength(appLog.FLUSH_LINES);
  });

  it('flushes by itself once it holds FLUSH_CHARS characters', async () => {
    const needed = Math.ceil(appLog.FLUSH_CHARS / STORED);
    for (let i = 0; i < needed; i++) appLog.captureConsoleLine('log', [LINE]);
    // No explicit flush: the batch must already be on its way.
    await vi.waitFor(async () => expect(await records()).toHaveLength(1));
  });

  it('stores the REDACTED line, never the raw one', async () => {
    appLog.captureConsoleLine('error', [
      '[LOGIN] failed for jean@emse.fr pin=1234',
      new Error('x'),
    ]);
    const { text, redactedValues } = await appLog.readAppLog();
    expect(text).not.toContain('jean@emse.fr');
    expect(text).not.toContain('1234');
    expect(text).toContain('[LOGIN] failed for [email] pin=[redacted] Error: x');
    expect(redactedValues).toBe(2);
  });

  it("keeps a DOMException's name and message - the page crash line (v1.3.0-alpha.2)", async () => {
    const crash = new DOMException('[object Object] could not be cloned.', 'DataCloneError');
    appLog.captureConsoleLine('error', [
      '[App] page crash on /bookings/spaces/[spaceId]/edit:',
      crash,
    ]);
    const { text } = await appLog.readAppLog();
    expect(text).toMatch(
      / E \[App\] page crash on \/bookings\/spaces\/\[spaceId\]\/edit: DataCloneError: \[object Object\] could not be cloned\.$/m
    );
  });

  it('renders an object argument as text, under the same redaction', async () => {
    appLog.captureConsoleLine('log', ['[WS] frame', { kind: 'msg', body: 'see you at 6' }]);
    const { text } = await appLog.readAppLog();
    expect(text).toContain('[WS] frame {"kind":"msg","body":"[12 chars]"}');
  });

  it('keeps the order across flushes, and what arrived during one', async () => {
    appLog.captureConsoleLine('log', ['[A] first']);
    const flushing = appLog.flushAppLog();
    appLog.captureConsoleLine('log', ['[A] second']);
    await flushing;
    appLog.captureConsoleLine('log', ['[A] third']);
    const { text } = await appLog.readAppLog();
    expect(text.split('\n').map((l) => l.replace(/^.* L /, ''))).toEqual([
      '[A] first',
      '[A] second',
      '[A] third',
    ]);
  });
});

describe('lines an OLDER build stored are redacted on the way out', () => {
  /** Writes one record the way a build before #1839 did: its lines redacted under weaker rules. */
  async function storeOldChunk(lines: string[]): Promise<void> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('CanariDBLog', 1);
      r.onupgradeneeded = () => {
        r.result
          .createObjectStore('chunks', { autoIncrement: true })
          .createIndex('byChars', 'chars');
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const text = lines.join('\n');
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('chunks', 'readwrite');
      tx.objectStore('chunks').add({ chars: text.length + 1, text });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }

  // Read on the Mi 9T export of v1.2.7-alpha.2: lines written by v1.2.7-alpha.1, before #1839.
  const OLD = [
    '2026-10-13 22:41:07.512 L [SEND] handleSendChat: contact="jolan" text="bisous" files=0',
    '2026-10-13 22:41:09.004 L [SEND] handleSendChat: contact="jolan" text="ok" files=0',
    '2026-10-13 22:41:10.300 I [DRAFT] text=hello',
    '2026-10-13 22:41:11.000 L [QUEUE] drained 3 kind=poll',
  ];

  it('comes out redacted by the rules of THIS build, stamp and level intact', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    await storeOldChunk(OLD);
    const { text, redactedValues } = await appLog.readAppLog();
    expect(info).toHaveBeenCalledWith(
      '[APPLOG] 5 values redacted at read, in 3 lines an older build stored'
    );
    expect(text).not.toContain('bisous');
    expect(text).not.toContain('jolan');
    expect(text).not.toContain('"ok"');
    expect(text).not.toContain('hello');
    expect(text.split('\n').slice(0, 4)).toEqual([
      '2026-10-13 22:41:07.512 L [SEND] handleSendChat: contact="[5 chars]" text="[6 chars]" files=0',
      '2026-10-13 22:41:09.004 L [SEND] handleSendChat: contact="[5 chars]" text="[2 chars]" files=0',
      '2026-10-13 22:41:10.300 I [DRAFT] text=[5 chars]',
      '2026-10-13 22:41:11.000 L [QUEUE] drained 3 kind=poll',
    ]);
    // Counted in the export header with the others.
    expect(redactedValues).toBe(5);
  });

  it('leaves a line THIS build stored unchanged, and counts it once', async () => {
    appLog.captureConsoleLine('log', [
      '[SEND] handleSendChat: contact="jolan" text="bisous" files=0',
    ]);
    await appLog.flushAppLog();
    const [record] = await records();
    const { text, redactedValues } = await appLog.readAppLog();
    expect(text).toBe(record.text);
    expect(redactedValues).toBe(2);
  });

  it('never claims an older build for lines THIS build stored, capped ones included', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    appLog.captureConsoleLine('log', [`[DUMP] ${'name: Jean Dupont, '.repeat(60)}`]);
    appLog.captureConsoleLine('log', ['[SEND] handleSendChat: contact="jolan" text="ok" files=0']);
    await appLog.flushAppLog();
    const [record] = await records();
    const { text } = await appLog.readAppLog();
    expect(text).toBe(record.text);
    expect(info).not.toHaveBeenCalled();
  });

  it('yields to the main thread every READ_BATCH_LINES lines, by count', async () => {
    const count = appLog.READ_BATCH_LINES * 3 + 1;
    await storeOldChunk(
      Array.from({ length: count }, (_, i) => `2026-10-13 22:41:07.512 L [DRAFT] ${i} text=hello`)
    );
    yieldSpy.mockClear();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const { text, lines } = await appLog.readAppLog();
    expect(yieldSpy).toHaveBeenCalledTimes(3);
    expect(lines).toBe(count);
    expect(text).not.toContain('hello');
  });
});

describe('the ring is bounded by SIZE', () => {
  it('drops the oldest records once the total passes MAX_PERSISTED_CHARS, never the newest', async () => {
    const count = Math.ceil((appLog.MAX_PERSISTED_CHARS * 1.5) / STORED);
    await logSpread(count, (i) => `[RING] ${i} ${LINE}`);

    const stored = await records();
    const total = stored.reduce((sum, r) => sum + r.chars, 0);
    expect(total).toBeLessThanOrEqual(appLog.MAX_PERSISTED_CHARS);
    expect(total).toBeGreaterThan(appLog.MAX_PERSISTED_CHARS - appLog.FLUSH_CHARS - STORED);
    expect(stored.at(-1)?.text).toContain(`[RING] ${count - 1} `);
    expect(stored[0].text).not.toContain('[RING] 0 ');
  });

  it('a ring AT its bound keeps persisting for the rest of the session, the oldest going out (iPhone 12, 1.10.3-alpha.3)', async () => {
    const fill = Math.ceil(appLog.MAX_PERSISTED_CHARS / STORED) + 50;
    await logSpread(fill, (i) => `[FULL] ${i} ${LINE}`);
    const before = (await records()).reduce((sum, r) => sum + r.chars, 0);
    expect(before).toBeGreaterThan(appLog.MAX_PERSISTED_CHARS - appLog.FLUSH_CHARS - STORED);

    // The app keeps running on a full ring: three more batches, each one must land.
    for (let round = 0; round < 3; round++) {
      appLog.captureConsoleLine('log', [`[AFTER] ${round}`]);
      await appLog.flushAppLog();
      const stored = await records();
      expect(stored.at(-1)?.text).toContain(`[AFTER] ${round}`);
      expect(stored.reduce((sum, r) => sum + r.chars, 0)).toBeLessThanOrEqual(
        appLog.MAX_PERSISTED_CHARS
      );
    }
    expect((await records())[0].text).not.toContain('[FULL] 0 ');
  });

  it('WRITES WHAT IT ADDS AND NOTHING MORE: one add per batch, no rewrite, amplification 1.0', async () => {
    const addSpy = vi.spyOn(FakeObjectStore.prototype, 'add');
    const putSpy = vi.spyOn(FakeObjectStore.prototype, 'put');

    // ~3 MB of lines: past the ring's bound, so eviction runs on most flushes.
    const count = Math.ceil((3 * 1024 * 1024) / STORED);
    await logSpread(count, () => LINE);

    const added = addSpy.mock.calls.map(([value]) => (value as { text: string }).text.length);
    const written = added.reduce((a, b) => a + b, 0);
    const logged = count * STORED;
    // Never an overwrite of a record already on disk...
    expect(putSpy).not.toHaveBeenCalled();
    // ...and every character handed to IndexedDB is a character logged (minus each batch's last
    // newline): the write amplification of the log itself is 1.0.
    expect(written).toBe(logged - added.length);
    // In batches of FLUSH_CHARS, not one write per line.
    expect(added.length).toBe(
      Math.ceil(logged / (Math.ceil(appLog.FLUSH_CHARS / STORED) * STORED))
    );
  });
});

describe('when nothing can be written', () => {
  it('says why, keeps a bounded tail in memory, and counts what it dropped', async () => {
    vi.resetModules();
    // @ts-expect-error -- a runtime with no IndexedDB at all
    delete globalThis.indexedDB;
    appLog = await import('./appLog');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    const count = Math.ceil((appLog.MAX_PENDING_CHARS * 2) / STORED);
    for (let i = 0; i < count; i++) appLog.captureConsoleLine('log', [LINE]);
    const snapshot = await appLog.readAppLog();

    expect(snapshot.persistence).toBe('unavailable');
    expect(snapshot.text.length).toBeLessThanOrEqual(appLog.MAX_PENDING_CHARS);
    expect(snapshot.droppedLines).toBeGreaterThan(0);
    // Said ONCE, not once per batch.
    expect(error).toHaveBeenCalledTimes(1);
    globalThis.indexedDB = new IDBFactory();
  });

  it('a write ON screen that fails is said once, the export still carries what was stored, and the lines are kept', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    appLog.captureConsoleLine('log', ['[A] stored earlier']);
    await appLog.flushAppLog();
    const transaction = vi
      .spyOn(FakeDatabase.prototype, 'transaction')
      .mockImplementationOnce(() => {
        throw new DOMException('quota', 'QuotaExceededError');
      });
    appLog.captureConsoleLine('log', ['[A] refused']);
    await appLog.flushAppLog();
    transaction.mockRestore();

    // The state reads `failed` until a write lands: read WITHOUT the export's own flush retrying.
    const realTransaction = FakeDatabase.prototype.transaction;
    const stalled = vi.spyOn(FakeDatabase.prototype, 'transaction').mockImplementation(function (
      this: IDBDatabase,
      ...args: Parameters<IDBDatabase['transaction']>
    ) {
      // Only the WRITE is refused: the export reads what is on disk.
      if (args[1] === 'readwrite') throw new DOMException('quota', 'QuotaExceededError');
      return realTransaction.apply(this, args);
    });
    const snapshot = await appLog.readAppLog();
    stalled.mockRestore();
    expect(snapshot.persistence).toBe('failed');
    // The 1.2.9-alpha.3 export held only the memory tail: the ring on disk must come out too.
    expect(snapshot.text).toMatch(/\[A\] stored earlier[\s\S]*\[A\] refused/);
    // Said ONCE for the whole streak, though a second write failed.
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('a failed write on screen does not end the session: the next write lands, in order, and says so (iPhone 12, 1.10.3-alpha.3)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    appLog.captureConsoleLine('log', ['[A] stored earlier']);
    await appLog.flushAppLog();
    vi.spyOn(FakeDatabase.prototype, 'transaction').mockImplementationOnce(() => {
      throw new DOMException('Transaction aborted', 'AbortError');
    });
    appLog.captureConsoleLine('log', ['[A] refused']);
    await appLog.flushAppLog();
    expect((await appLog.readAppLog()).persistence).toBe('ok');

    appLog.captureConsoleLine('log', ['[A] after the failure']);
    await appLog.flushAppLog();
    const text = (await records()).map((r) => r.text).join('\n');
    expect(text).toMatch(/\[A\] stored earlier[\s\S]*\[A\] refused[\s\S]*\[A\] after the failure/);
    expect(info).toHaveBeenCalledWith(
      expect.stringMatching(/the in-app log is written to disk again after 1 failed write/)
    );
  });

  it('during a failure streak an ERROR line forces no write - the logger itself included - only the cadence retries', async () => {
    // The REAL capture path: the console wrapper hands every line to the sink, the logger's own
    // accusing error line included. Nothing here mocks the capture away.
    const originals = {
      error: console.error,
      info: console.info,
      log: console.log,
      warn: console.warn,
      debug: console.debug,
    };
    const errorOut = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { installConsoleIdTruncation } = await import('./logTruncate');
    installConsoleIdTruncation(appLog.captureConsoleLine);
    try {
      const refuse = vi.spyOn(FakeDatabase.prototype, 'transaction').mockImplementation(() => {
        throw new DOMException('quota', 'QuotaExceededError');
      });
      console.error('[A] the first error asks for a write');
      // The write has settled once the logger's own accusing line (its last step) is out - an event,
      // never a tick count.
      await vi.waitFor(() =>
        expect(errorOut).toHaveBeenCalledWith(
          expect.anything(),
          expect.stringContaining('no longer written to disk')
        )
      );
      expect(refuse).toHaveBeenCalledTimes(1);

      // Any write that line (or the ERRORs below) asked for is queued AHEAD of the explicit flush,
      // so the count after it tells: the failed write + this one = 2, and one more per forced write.
      await appLog.flushAppLog();
      expect(refuse).toHaveBeenCalledTimes(2);
      refuse.mockClear();

      for (let i = 0; i < 5; i++) console.error(`[B] unrelated error ${i}`);
      await appLog.flushAppLog();
      expect(refuse).toHaveBeenCalledTimes(1);
      refuse.mockClear();

      // The cadence still retries: FLUSH_LINES lines since the failure ask for one attempt.
      for (let i = 0; i < appLog.FLUSH_LINES; i++) console.info(`[C] line ${i}`);
      await appLog.flushAppLog();
      expect(refuse).toHaveBeenCalledTimes(2);
    } finally {
      Object.assign(console, originals);
    }
  });

  it('a stopped writer is asked again every FLUSH_LINES lines, not at every line', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    appLog.captureConsoleLine('log', ['[A] first']);
    await appLog.flushAppLog();
    const refuse = vi.spyOn(FakeDatabase.prototype, 'transaction').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    appLog.captureConsoleLine('log', ['[A] refused']);
    await appLog.flushAppLog();
    expect(refuse).toHaveBeenCalledTimes(1);

    for (let i = 0; i < appLog.FLUSH_LINES - 1; i++) appLog.captureConsoleLine('log', [`[B] ${i}`]);
    await appLog.flushAppLog();
    // One attempt for the drain above, none for the 199 lines.
    expect(refuse).toHaveBeenCalledTimes(2);
    appLog.captureConsoleLine('log', ['[B] the 200th']);
    await Promise.resolve();
    await Promise.resolve();
    refuse.mockRestore();
    await appLog.flushAppLog();
    const text = (await records()).map((r) => r.text).join('\n');
    expect(text).toContain('[B] the 200th');
    expect(text).toContain('[B] 0');
  });

  it('a writer stopped when the session ended is reported at the next boot, once, from durable state', async () => {
    shell.mobile = true;
    localStorage.clear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[A] last line that lands']);
    await appLog.flushAppLog();
    vi.spyOn(FakeDatabase.prototype, 'transaction').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    appLog.captureConsoleLine('log', ['[A] lost']);
    await appLog.flushAppLog();
    expect(localStorage.getItem('canari_applog_write_failed')).toMatch(/^\d+$/);
    appLog.discardAppLog();
    vi.restoreAllMocks();
    vi.resetModules();
    appLog = await import('./appLog');

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(
          /^\[APPLOG\] the previous session's log writer stopped at \d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} and never resumed: .*last written one \(\d{4}-/
        )
      )
    );
    expect(localStorage.getItem('canari_applog_write_failed')).toBeNull();
    shell.mobile = false;
    localStorage.clear();
  });
});

describe('a write the WebView suspension cuts short (iPhone, 1.2.9-alpha.3)', () => {
  it('is not a storage failure: the lines are kept and written once the app is back on screen', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[A] before']);
    await appLog.flushAppLog();

    // WebKit aborts the transaction in flight as it suspends the backgrounded WebView.
    vi.spyOn(FakeDatabase.prototype, 'transaction').mockImplementationOnce(() => {
      throw new DOMException('Transaction aborted', 'AbortError');
    });
    appLog.captureConsoleLine('log', ['[LIFECYCLE] App in background']);
    screen.change(false);
    await appLog.flushAppLog();
    expect(error).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(expect.stringContaining('[APPLOG] a write was cut short'));

    // Off screen, the batch thresholds do not ask the suspended WebView again.
    const added = vi.spyOn(FakeObjectStore.prototype, 'add');
    for (let i = 0; i < appLog.FLUSH_LINES; i++) appLog.captureConsoleLine('log', [`[B] ${i}`]);
    await Promise.resolve();
    expect(added).not.toHaveBeenCalled();

    screen.change(true);
    await appLog.flushAppLog();
    const text = (await records()).map((r) => r.text).join('\n');
    expect(text).toMatch(/\[A\] before[\s\S]*App in background[\s\S]*\[B\] 199/);
    const snapshot = await appLog.readAppLog();
    expect(snapshot.persistence).toBe('ok');
  });

  it('the leave-screen write is held open: the hold begins before the write and ends only after it settled (iPhone 12, 2026-12-15)', async () => {
    hold.events.length = 0;
    hold.runs.length = 0;
    hold.runs.length = 0;
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[A] typed just before the home press']);
    const real = FakeObjectStore.prototype.add;
    vi.spyOn(FakeObjectStore.prototype, 'add').mockImplementation(function (
      this: unknown,
      ...args: unknown[]
    ) {
      hold.events.push('write');
      return (real as (...a: unknown[]) => unknown).apply(this, args) as never;
    } as never);

    screen.change(false);
    await holdsSettled();
    expect(hold.runs).toHaveLength(1);
    expect(hold.events).toEqual(['begin:applog', 'write', 'end:applog']);
    expect((await records()).map((r) => r.text).join('\n')).toContain(
      'typed just before the home press'
    );
  });

  it('a refused leave-screen write still ends the hold, and only AFTER the attempt: the lines stay owed', async () => {
    hold.events.length = 0;
    hold.runs.length = 0;
    hold.runs.length = 0;
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    const refuse = vi.spyOn(FakeDatabase.prototype, 'transaction').mockImplementation(() => {
      hold.events.push('attempt');
      throw new DOMException('quota', 'QuotaExceededError');
    });
    appLog.captureConsoleLine('log', ['[A] owed']);

    screen.change(false);
    await holdsSettled();
    // The hold ended once the attempt had failed - not before it (an un-awaited write), not never.
    expect(hold.events).toEqual(['begin:applog', 'attempt', 'end:applog']);
    // Off screen a refusal is the suspension cutting the write short, not a storage failure: nothing
    // accuses, and the line is still owed: it lands once the app is back and the store answers.
    expect(error).not.toHaveBeenCalled();
    refuse.mockRestore();
    screen.change(true);
    await appLog.flushAppLog();
    expect((await records()).map((r) => r.text).join('\n')).toContain('[A] owed');
  });

  it('a hold that itself rejects is said at error level, never left as an unhandled rejection', async () => {
    hold.events.length = 0;
    hold.runs.length = 0;
    hold.runs.length = 0;
    hold.throwAfterWork = true;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[A] owed']);
    try {
      screen.change(false);
      await holdsSettled();
      await nextTask();
    } finally {
      hold.throwAfterWork = false;
    }
    expect(error).toHaveBeenCalledWith(
      expect.stringMatching(/\[APPLOG\] the leave-screen write threw: .*hold broke/)
    );
  });

  it('pagehide and the screen change both leave: the "cut short" line is said once for that leave', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    vi.spyOn(FakeDatabase.prototype, 'transaction').mockImplementation(() => {
      throw new DOMException('Transaction aborted', 'AbortError');
    });
    appLog.captureConsoleLine('log', ['[A] owed']);

    window.dispatchEvent(new Event('pagehide'));
    screen.change(false);
    await holdsSettled();
    const cutShort = () =>
      info.mock.calls.filter((c) => String(c[0]).includes('a write was cut short'));
    expect(cutShort()).toHaveLength(1);

    // Back, then another leave: that is a new leave edge, said again.
    screen.change(true);
    screen.change(false);
    await holdsSettled();
    expect(cutShort()).toHaveLength(2);
  });

  it('an abort delivered on RESUME, after the app is back, is written again at once - no hold', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[A] before']);
    await appLog.flushAppLog();

    // WebKit: the write began off screen, the screen-on event ran, THEN the abort arrived.
    vi.spyOn(FakeDatabase.prototype, 'transaction').mockImplementationOnce(() => {
      screen.change(true);
      throw new DOMException('Transaction aborted', 'AbortError');
    });
    appLog.captureConsoleLine('log', ['[LIFECYCLE] App in background']);
    screen.change(false);
    await appLog.flushAppLog();
    await appLog.flushAppLog();
    expect(error).not.toHaveBeenCalled();
    expect((await records()).map((r) => r.text).join('\n')).toContain('App in background');

    // Not held: the batch thresholds write again on their own.
    const added = vi.spyOn(FakeObjectStore.prototype, 'add');
    for (let i = 0; i < appLog.FLUSH_LINES; i++) appLog.captureConsoleLine('log', [`[B] ${i}`]);
    await appLog.flushAppLog();
    expect(added).toHaveBeenCalled();
  });
});

describe('the device wipe', () => {
  it('empties the log, stops writing it, and lets the database be deleted', async () => {
    appLog.captureConsoleLine('log', ['[A] before']);
    await appLog.flushAppLog();
    appLog.discardAppLog();
    appLog.captureConsoleLine('log', ['[A] after']);
    await appLog.flushAppLog();

    const outcome = await new Promise<string>((resolve) => {
      const r = indexedDB.deleteDatabase('CanariDBLog');
      r.onsuccess = () => resolve('deleted');
      r.onblocked = () => resolve('blocked');
    });
    expect(outcome).toBe('deleted');
    const dbs = await indexedDB.databases();
    expect(dbs.map((d) => d.name)).not.toContain('CanariDBLog');
    expect((await appLog.readAppLog()).persistence).toBe('discarded');
  });

  it('aborts a write still running, so the delete that follows waits for nothing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    appLog.captureConsoleLine('log', ['[A] before']);
    await appLog.flushAppLog(); // the connection is open from here on
    let reached: () => void = () => {};
    const inFlight = new Promise<void>((resolve) => {
      reached = resolve;
    });
    // Never stopped by the test: only the discard can end this write.
    stallFirstTransaction(reached, () => {});
    appLog.captureConsoleLine('log', ['[A] during']);
    const write = appLog.flushAppLog();
    await inFlight;
    appLog.discardAppLog();
    await write;
    expect(error).not.toHaveBeenCalled();
    expect((await appLog.readAppLog()).persistence).toBe('discarded');
  });

  it('a write the wipe cut short stays discarded, never reported as a storage failure', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    appLog.captureConsoleLine('log', ['[A] before']);
    await appLog.flushAppLog(); // the connection is open from here on
    // The wipe lands while the next write is in flight: its connection is closed under it.
    vi.spyOn(FakeDatabase.prototype, 'transaction').mockImplementation(() => {
      appLog.discardAppLog();
      throw new DOMException('The database connection is closing.', 'InvalidStateError');
    });
    appLog.captureConsoleLine('log', ['[A] during']);
    await appLog.flushAppLog();

    const snapshot = await appLog.readAppLog();
    expect(snapshot.persistence).toBe('discarded');
    expect(snapshot.text).not.toContain('[A] during');
    expect(error).not.toHaveBeenCalled();
  });
});

describe('a crash must not take the lines that explain it (call killed during setup)', () => {
  it('an ERROR line is on disk at once, with the batch before it; L, I and W lines are not', async () => {
    appLog.captureConsoleLine('log', ['[A] quiet']);
    appLog.captureConsoleLine('info', ['[A] quiet too']);
    appLog.captureConsoleLine('warn', ['[A] a warning']);
    await Promise.resolve();
    expect(await records()).toHaveLength(0);

    appLog.captureConsoleLine('error', ['[A] something is wrong']);
    await appLog.flushAppLog();
    const text = (await records()).map((r) => r.text).join('\n');
    expect(text).toMatch(
      /quiet[\s\S]*quiet too[\s\S]* W \[A\] a warning[\s\S]* E \[A\] something is wrong/
    );
  });

  it('a storm of events cannot leave more than MAX_PERSISTED_RECORDS records, oldest first out', async () => {
    const total = appLog.MAX_PERSISTED_RECORDS + 40;
    for (let i = 0; i < total; i++) {
      appLog.captureConsoleLine('error', [`[STORM] ${i}`]);
      await appLog.flushAppLog();
    }
    const stored = await records();
    expect(stored.length).toBeLessThanOrEqual(appLog.MAX_PERSISTED_RECORDS);
    const text = stored.map((r) => r.text).join('\n');
    expect(text).not.toContain('[STORM] 0\n');
    expect(text).toContain(`[STORM] ${total - 1}`);
  }, 60_000);

  it('a storm of warnings coalesces: writes follow the write speed, never the line count', async () => {
    const added = vi.spyOn(FakeObjectStore.prototype, 'add');
    for (let i = 0; i < 100; i++) appLog.captureConsoleLine('error', [`[STORM] ${i}`]);
    await appLog.flushAppLog();
    // The first request starts a write that takes everything pending; none of the other 99 queued one.
    expect(added.mock.calls.length).toBe(1);
    const text = (await records()).map((r) => r.text).join('\n');
    expect(text).toContain('[STORM] 99');
  });

  it('a milestone writes the batch and names itself in the log', async () => {
    appLog.captureConsoleLine('log', ['[Call] ringing']);
    await appLog.flushAppLogAtMilestone('call start');
    const text = (await records()).map((r) => r.text).join('\n');
    expect(text).toMatch(/\[Call\] ringing\n.* I \[APPLOG\] milestone: call start$/);
  });

  it('asks for no write when nothing is pending, and none once persistence has stopped', async () => {
    const added = vi.spyOn(FakeObjectStore.prototype, 'add');
    appLog.discardAppLog();
    await appLog.flushAppLogAtMilestone('call end');
    expect(added).not.toHaveBeenCalled();
  });
});

describe('an unclean end is reported at the next boot', () => {
  const tauri = () => {
    shell.mobile = true;
  };

  beforeEach(() => {
    localStorage.clear();
    screen.on = true;
  });

  afterEach(() => {
    shell.mobile = false;
    localStorage.clear();
  });

  /** One process of the app: boots, logs, and is killed (the module state is thrown away). */
  async function nextProcess(): Promise<void> {
    appLog.discardAppLog();
    vi.resetModules();
    appLog = await import('./appLog');
  }

  it('a session killed ON screen is reported once, with the last written line', async () => {
    tauri();
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[Call] before the death']);
    await appLog.flushAppLog();
    await nextProcess();

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /^\[APPLOG\] the previous session ended while on screen \(killed or crashed\) - last written line at \d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}$/
      )
    );
  });

  it('a session whose process the system ended in the BACKGROUND is not accused, and says why', async () => {
    tauri();
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[Call] before the reclaim']);
    await appLog.flushAppLog();
    await nextProcess();

    (window as unknown as { canariProcessExit: { take(): string } }).canariProcessExit = {
      take: () => '{"inFront":false,"reason":"low-memory","importance":"cached"}',
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    await vi.waitFor(() =>
      expect(info).toHaveBeenCalledWith(
        expect.stringContaining('ended in the background (reason=low-memory importance=cached)')
      )
    );
    expect(warn).not.toHaveBeenCalled();
    delete (window as unknown as { canariProcessExit?: unknown }).canariProcessExit;
  });

  it('the verdict may arrive later, as a Promise from the message port, and still decides the line', async () => {
    tauri();
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[Call] before the reclaim']);
    await appLog.flushAppLog();
    await nextProcess();

    // The shell answers LATER, settled by hand once the boot is under way (no timer).
    let answer: (verdict: string) => void = () => {};
    (window as unknown as { canariProcessExit: { take(): Promise<string> } }).canariProcessExit = {
      take: () => new Promise<string>((resolve) => (answer = resolve)),
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    await appLog.flushAppLog();
    expect(info).not.toHaveBeenCalledWith(expect.stringContaining('ended'));
    answer('{"inFront":false,"reason":"low-memory","importance":"cached"}');
    await vi.waitFor(() =>
      expect(info).toHaveBeenCalledWith(expect.stringContaining('ended in the background'))
    );
    expect(warn).not.toHaveBeenCalled();
    delete (window as unknown as { canariProcessExit?: unknown }).canariProcessExit;
  });

  it('a page hidden before the verdict arrived neither reports nor accuses nor acknowledges; the next document gets the verdict', async () => {
    tauri();
    appLog.installAppLogFlushTriggers();
    await appLog.flushAppLog();
    await nextProcess();

    // The shell model: a verdict kept until a page acknowledges it.
    let acknowledged = false;
    const acknowledge = vi.fn(() => void (acknowledged = true));
    const hidden = Object.assign(new Error('x'), { pageHidden: true });
    type Bridge = { take(): Promise<string>; acknowledge(): void };
    const win = window as unknown as { canariProcessExit?: Bridge };
    win.canariProcessExit = { take: () => Promise.reject(hidden), acknowledge };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    await vi.waitFor(() =>
      expect(debug).toHaveBeenCalledWith(expect.stringContaining('left to the next document'))
    );
    await appLog.flushAppLog();
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalledWith(expect.stringContaining('ended'));
    expect(acknowledge).not.toHaveBeenCalled();
    expect(acknowledged).toBe(false);

    // The next document: the shell still has it, it is reported and then acknowledged.
    win.canariProcessExit = {
      take: async () => '{"inFront":false,"reason":"low-memory","importance":"cached"}',
      acknowledge,
    };
    await nextProcess();
    appLog.installAppLogFlushTriggers();
    await vi.waitFor(() =>
      expect(info).toHaveBeenCalledWith(expect.stringContaining('ended in the background'))
    );
    await vi.waitFor(() => expect(acknowledge).toHaveBeenCalledTimes(1));
    delete win.canariProcessExit;
  });

  it('a verdict that was reported is acknowledged once, after the report', async () => {
    tauri();
    appLog.installAppLogFlushTriggers();
    await appLog.flushAppLog();
    await nextProcess();
    const order: string[] = [];
    (
      window as unknown as { canariProcessExit: { take(): Promise<string>; acknowledge(): void } }
    ).canariProcessExit = {
      take: async () => '{"inFront":false,"reason":"low-memory","importance":"cached"}',
      acknowledge: () => void order.push('acknowledge'),
    };
    vi.spyOn(console, 'info').mockImplementation((m: string) => {
      if (String(m).includes('ended in the background')) order.push('report');
    });
    appLog.installAppLogFlushTriggers();
    await vi.waitFor(() => expect(order).toEqual(['report', 'acknowledge']));
    delete (window as unknown as { canariProcessExit?: unknown }).canariProcessExit;
  });

  it('a request the port rejects is said and the session still accuses', async () => {
    tauri();
    appLog.installAppLogFlushTriggers();
    await appLog.flushAppLog();
    await nextProcess();

    (window as unknown as { canariProcessExit: { take(): Promise<string> } }).canariProcessExit = {
      take: () => Promise.reject(new Error('the bridge port is absent')),
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('ended while on screen'))
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('verdict could not be read'));
    delete (window as unknown as { canariProcessExit?: unknown }).canariProcessExit;
  });

  it('a death in FRONT, or no verdict at all, still accuses', async () => {
    tauri();
    appLog.installAppLogFlushTriggers();
    await appLog.flushAppLog();
    await nextProcess();

    (window as unknown as { canariProcessExit: { take(): string } }).canariProcessExit = {
      take: () => '{"inFront":true,"reason":"native-crash","importance":"foreground"}',
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('ended while on screen'))
    );
    delete (window as unknown as { canariProcessExit?: unknown }).canariProcessExit;
  });

  it('a session that left the screen first is NOT reported - a background jetsam is normal', async () => {
    tauri();
    appLog.installAppLogFlushTriggers();
    screen.change(false);
    await nextProcess();

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    await appLog.flushAppLog();
    expect(warn).not.toHaveBeenCalled();
  });

  it('the marker is cleared at the leave-screen edge even when that flush is cut short', async () => {
    tauri();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    expect(localStorage.getItem(ON_SCREEN_KEY)).not.toBeNull();
    appLog.captureConsoleLine('log', ['[A] before']);
    await appLog.flushAppLog(); // the connection is open from here on
    vi.spyOn(FakeDatabase.prototype, 'transaction').mockImplementationOnce(() => {
      throw new DOMException('Transaction aborted', 'AbortError');
    });
    appLog.captureConsoleLine('log', ['[A] pending']);
    screen.change(false);
    await appLog.flushAppLog();
    expect(localStorage.getItem(ON_SCREEN_KEY)).toBeNull();
    screen.change(true);
    expect(localStorage.getItem(ON_SCREEN_KEY)).not.toBeNull();
  });

  it('the marker outlives the leave-screen write until it lands - cleared only then (owner log, 2026-11-25)', async () => {
    tauri();
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[A] the last minutes']);
    screen.change(false);
    // Synchronously after the edge, the write is still on its way: the marker says so.
    expect(localStorage.getItem(ON_SCREEN_KEY)).toMatch(/^leaving:\d+$/);
    await appLog.flushAppLog();
    expect(localStorage.getItem(ON_SCREEN_KEY)).toBeNull();
    expect((await records()).map((r) => r.text).join(' ')).toContain('[A] the last minutes');
  });

  it('a session killed DURING the leave-screen write is reported at the next boot - neutrally, at INFO', async () => {
    tauri();
    appLog.installAppLogFlushTriggers();
    // The database never answers: the process is killed before the leave-screen write lands.
    const open = vi
      .spyOn(indexedDB, 'open')
      .mockImplementation(() => ({}) as unknown as IDBOpenDBRequest);
    appLog.captureConsoleLine('log', ['[A] lost with the kill']);
    screen.change(false);
    await Promise.resolve();
    expect(localStorage.getItem(ON_SCREEN_KEY)).toMatch(/^leaving:\d+$/);
    open.mockRestore();
    await nextProcess();

    // A kill and a suspended WebView reclaimed in the background leave the same marker: the line
    // accuses neither, and a normal reclaim is never a warning.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    await vi.waitFor(() => expect(info).toHaveBeenCalledTimes(1));
    expect(info).toHaveBeenCalledWith(
      expect.stringMatching(
        /^\[APPLOG\] the previous session's leave-screen write never settled \(killed while leaving, or suspended and reclaimed in background\) - left the screen at \d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}, last written line at /
      )
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it('a return to the screen during the leave-screen write keeps the marker the return set', async () => {
    tauri();
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[A] pending']);
    screen.change(false);
    screen.change(true);
    await appLog.flushAppLog();
    expect(localStorage.getItem(ON_SCREEN_KEY)).toBe('1');
  });

  it('two leave edges in a row (pagehide, then the screen signal) clear the marker once both settle', async () => {
    tauri();
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[A] first']);
    window.dispatchEvent(new Event('pagehide'));
    appLog.captureConsoleLine('log', ['[A] second']);
    screen.change(false);
    expect(localStorage.getItem(ON_SCREEN_KEY)).toMatch(/^leaving:\d+$/);
    await appLog.flushAppLog();
    expect(localStorage.getItem(ON_SCREEN_KEY)).toBeNull();
    const text = (await records()).map((r) => r.text).join(' ');
    expect(text).toContain('[A] first');
    expect(text).toContain('[A] second');
  });

  it('a boot while the app is off screen sets no marker', async () => {
    tauri();
    screen.on = false;
    appLog.installAppLogFlushTriggers();
    expect(localStorage.getItem(ON_SCREEN_KEY)).toBeNull();
  });

  it('is kept on the mobile shells only - a second browser tab or a desktop quit is not a crash', async () => {
    appLog.installAppLogFlushTriggers();
    await nextProcess();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    await appLog.flushAppLog();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('a browser tab', () => {
  it('tags every line with its id, since tabs share the log and their lines interleave', async () => {
    tab.tag = '[tab ab12] ';
    try {
      appLog.captureConsoleLine('log', ['[TAB] Leader promoted']);
      await appLog.flushAppLog();
      const text = (await records()).map((r) => r.text).join('\n');
      expect(text).toMatch(/ L \[tab ab12\] \[TAB\] Leader promoted/);
    } finally {
      tab.tag = '';
    }
  });
});

describe('a loss at a record seam is reported, not inferred', () => {
  const GAPS_SAID_KEY = 'canari_applog_gaps_said';

  /** Opens the log database directly, as a second tab or a lost write would see it. */
  async function rawDb(): Promise<IDBDatabase> {
    return new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('CanariDBLog');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }

  /** Deletes the record under `key` straight from the database, as a lost write would. */
  async function removeRecord(key: number): Promise<void> {
    const db = await rawDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction('chunks', 'readwrite');
      tx.objectStore('chunks').delete(key);
      tx.oncomplete = () => resolve();
    });
    db.close();
  }

  /** Adds a record by hand, as another tab (another session) would. */
  async function addRecord(record: Record<string, unknown>): Promise<void> {
    const db = await rawDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction('chunks', 'readwrite');
      tx.objectStore('chunks').add(record);
      tx.oncomplete = () => resolve();
    });
    db.close();
  }

  const rec = (
    session: string | undefined,
    firstSeq?: number,
    lastSeq?: number,
    droppedFront?: number
  ) => ({ session, firstSeq, lastSeq, droppedFront });

  it('countSeamGaps counts a hole between two records of one session, and nothing else', () => {
    expect(appLog.countSeamGaps([rec('a', 1, 3), rec('a', 4, 9)]).missing).toBe(0);
    expect(appLog.countSeamGaps([rec('a', 1, 3), rec('a', 5, 9)]).missing).toBe(1);
    // Another tab's record in between is another run; an older build's record has no numbers.
    expect(
      appLog.countSeamGaps([rec('a', 1, 3), rec('b', 1, 40), rec(undefined), rec('a', 4, 6)])
        .missing
    ).toBe(0);
    // The first record of a session never counts, whatever its number.
    expect(appLog.countSeamGaps([rec('a', 12, 15)]).missing).toBe(0);
  });

  it('uses a HIGH-WATER mark: an overlapping record cannot invent a hole after it', () => {
    const report = appLog.countSeamGaps([rec('a', 1, 10), rec('a', 5, 7), rec('a', 11, 12)]);
    expect(report.missing).toBe(0);
    expect(report.overlap).toBe(3);
  });

  it('subtracts what the memory bound dropped from the front of a record', () => {
    const report = appLog.countSeamGaps([rec('a', 1, 3), rec('a', 9, 12, 3)]);
    expect(report.missing).toBe(2);
    expect(report.gaps).toHaveLength(1);
    expect(report.overlap).toBe(0);
    expect(appLog.countSeamGaps([rec('a', 1, 3), rec('a', 9, 12, 99)]).missing).toBe(0);
  });

  it('a record removed from the middle is reported once, with the lines it held', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const batch of ['one', 'two', 'three']) {
      appLog.captureConsoleLine('log', [`[SEAM] ${batch} a`]);
      appLog.captureConsoleLine('log', [`[SEAM] ${batch} b`]);
      await appLog.flushAppLog();
    }
    expect((await appLog.readAppLog()).gapLines).toBe(0);

    await removeRecord(2);
    expect((await appLog.readAppLog()).gapLines).toBe(2);
    const said = () => warn.mock.calls.filter((c) => String(c[0]).includes('missing between'));
    expect(said()).toHaveLength(1);
    // A second export reports the same figure and says nothing new: durable state, by record key.
    expect((await appLog.readAppLog()).gapLines).toBe(2);
    expect(said()).toHaveLength(1);
    expect(localStorage.getItem(GAPS_SAID_KEY)).not.toBeNull();
    localStorage.removeItem(GAPS_SAID_KEY);
  });

  it('a failed write whose lines are re-queued leaves no gap', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[SEAM] before']);
    await appLog.flushAppLog();
    vi.spyOn(FakeDatabase.prototype, 'transaction').mockImplementationOnce(() => {
      throw new DOMException('Transaction aborted', 'AbortError');
    });
    appLog.captureConsoleLine('log', ['[SEAM] cut short']);
    screen.change(false);
    await appLog.flushAppLog();
    appLog.captureConsoleLine('log', ['[SEAM] meanwhile']);
    screen.change(true);
    await appLog.flushAppLog();

    const snapshot = await appLog.readAppLog();
    expect(snapshot.text).toMatch(/before[\s\S]*cut short[\s\S]*meanwhile/);
    expect(snapshot.gapLines).toBe(0);
  });

  it('a memory-bound drop is dropped, not an unexplained seam', async () => {
    appLog.captureConsoleLine('log', ['[SEAM] stored']);
    await appLog.flushAppLog();
    // One synchronous burst past the memory bound: the oldest pending lines are dropped.
    for (let i = 0; i < 1500; i++) appLog.captureConsoleLine('log', [LINE]);
    await appLog.flushAppLog();
    const snapshot = await appLog.readAppLog();
    expect(snapshot.droppedLines).toBeGreaterThan(0);
    expect(snapshot.gapLines).toBe(0);
  });

  it('ring eviction of the oldest records leaves no gap between the survivors', async () => {
    for (let i = 0; i < appLog.MAX_PERSISTED_RECORDS + 40; i++) {
      appLog.captureConsoleLine('log', [`[SEAM] ${i}`]);
      await appLog.flushAppLog();
    }
    const snapshot = await appLog.readAppLog();
    expect((await records()).length).toBeLessThanOrEqual(appLog.MAX_PERSISTED_RECORDS);
    expect(snapshot.gapLines).toBe(0);
  }, 60_000);

  it('two sessions interleaved in the database are read apart', async () => {
    appLog.captureConsoleLine('log', ['[SEAM] mine one']);
    await appLog.flushAppLog();
    await addRecord({ chars: 1, text: 'x', session: 'other', firstSeq: 1, lastSeq: 40 });
    appLog.captureConsoleLine('log', ['[SEAM] mine two']);
    await appLog.flushAppLog();
    await addRecord({ chars: 1, text: 'y', session: 'other', firstSeq: 41, lastSeq: 45 });
    const snapshot = await appLog.readAppLog();
    expect(snapshot.gapLines).toBe(0);
    expect(snapshot.overlapLines).toBe(0);
  });

  it('is "not measured" (null) when the records were not read', async () => {
    appLog.captureConsoleLine('log', ['[SEAM] a']);
    await appLog.flushAppLog();
    appLog.discardAppLog();
    const discarded = await appLog.readAppLog();
    expect(discarded.gapLines).toBeNull();
    expect(discarded.overlapLines).toBeNull();
  });
});

describe('a session of many Home trips loses and doubles no line (provoking test, 2026-12-11)', () => {
  /**
   * Stands in for the device reading "use the app a few minutes with several Home trips, export the
   * log, read its header": 36 trips, a third of them cut by the suspension while the write is in
   * flight, every other of those with the abort delivered on RESUME. Driven by the trip number, never
   * by a clock or a random source, so a failure replays.
   */
  it('stores every line once, in order, and the seam counts the export header prints read 0 and 0', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    const written: string[] = [];
    const say = (text: string) => {
      written.push(text);
      appLog.captureConsoleLine('log', [text]);
    };

    for (let trip = 0; trip < 36; trip++) {
      say(`[TRIP] ${trip} on screen a`);
      say(`[TRIP] ${trip} on screen b`);
      await appLog.flushAppLog();
      if (trip % 3 === 0) {
        // The suspension aborts the write that the leave-screen flush starts.
        const lateAbort = trip % 6 === 0;
        vi.spyOn(FakeDatabase.prototype, 'transaction').mockImplementationOnce(() => {
          if (lateAbort) screen.change(true);
          throw new DOMException('Transaction aborted', 'AbortError');
        });
      }
      say(`[TRIP] ${trip} App in background`);
      screen.change(false);
      await appLog.flushAppLog();
      say(`[TRIP] ${trip} while away`);
      screen.change(true);
      await appLog.flushAppLog();
    }
    await appLog.flushAppLog();

    const snapshot = await appLog.readAppLog();
    expect(snapshot.persistence).toBe('ok');
    expect(snapshot.droppedLines).toBe(0);
    expect(snapshot.text.split('\n').map((l) => l.replace(/^.* L /, ''))).toEqual(written);
    expect(snapshot.gapLines).toBe(0);
    expect(snapshot.overlapLines).toBe(0);
    expect(error).not.toHaveBeenCalled();
  }, 60_000);
});

describe('the leave-screen hand-off to the native process (iPhone 12, 1.10.3-alpha.7)', () => {
  const lineOf = (text: string): string => text.replace(/^.* [LIWE] /, '');

  beforeEach(() => {
    localStorage.clear();
    screen.on = true;
    spill.available = true;
  });

  afterEach(() => {
    shell.mobile = false;
    localStorage.clear();
  });

  it('hands the pending lines over SYNCHRONOUSLY at the leave, before the hold begins and before any write', async () => {
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[API] tab one']);
    appLog.captureConsoleLine('log', ['[API] tab two']);
    screen.change(false);
    // No await since the leave: the page may be frozen right after this tick.
    expect(spill.file).toHaveLength(1);
    expect(hold.events.slice(0, 2)).toEqual(['spill:append', 'begin:applog']);
    const record = JSON.parse(spill.file[0]);
    expect(record.lastSeq - record.firstSeq).toBe(record.text.split('\n').length - 1);
    // A contiguous run carries no per-line numbers.
    expect(record).not.toHaveProperty('seqs');
    expect(record.text.split('\n').map(lineOf)).toEqual(['[API] tab one', '[API] tab two']);
    await holdsSettled();
  });

  it('hands over the lines the leave sequence logs AFTER the screen edge, sync and after an await (1.11.0-alpha.3)', async () => {
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[API] before the leave']);
    screen.change(false);
    // The session's leave sequence runs after the edge listener.
    appLog.captureConsoleLine('log', ['[LIFECYCLE] App in background - connection paused.']);
    await Promise.resolve();
    appLog.captureConsoleLine('log', ['[MLS] state handed off to the background engines']);
    const handed = spill.file
      .flatMap((l) => (JSON.parse(l).text as string).split('\n'))
      .map(lineOf);
    expect(handed).toEqual([
      '[API] before the leave',
      '[LIFECYCLE] App in background - connection paused.',
      '[MLS] state handed off to the background engines',
    ]);
    await holdsSettled();
  });

  it('makes no native call for a line captured while on screen (only the leave edge hands over)', async () => {
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[API] on screen']);
    appLog.captureConsoleLine('log', ['[API] on screen too']);
    expect(spill.invokes).toBe(0);
    await holdsSettled();
  });

  it('says a refused hand-off ONCE and stops handing per line until the next edge (no feedback loop)', async () => {
    spill.fail = true;
    // The console wrapper captures this line after an await: the loop the guard must not allow.
    const error = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      appLog.captureConsoleLine('error', args);
    });
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[API] before']);
    screen.change(false);
    await holdsSettled();
    await Promise.resolve();
    await Promise.resolve();
    // The failure line is itself captured: it must not be offered again.
    appLog.captureConsoleLine('log', ['[LIFECYCLE] later line']);
    appLog.captureConsoleLine('log', ['[LIFECYCLE] later line 2']);
    await Promise.resolve();
    const said = error.mock.calls.filter((c) =>
      String(c[0]).includes('hand-off to the native process failed')
    );
    expect(said).toHaveLength(1);
    expect(spill.invokes).toBe(1);
    // The next edge offers everything not handed again, once.
    screen.change(true);
    screen.change(false);
    expect(spill.invokes).toBe(2);
    await holdsSettled();
  });

  it('overlapping hand-offs that fail in either order leave every unhanded line to be re-offered', async () => {
    for (const order of [
      [0, 1],
      [1, 0],
    ]) {
      spill.manual = true;
      spill.settles = [];
      spill.invokes = 0;
      spill.file = [];
      // The leave write is cut short, so the lines stay pending and a re-offer is observable.
      const cut = vi.spyOn(FakeDatabase.prototype, 'transaction').mockImplementation(() => {
        throw new DOMException('Transaction aborted', 'AbortError');
      });
      const err = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(console, 'info').mockImplementation(() => {});
      err.mockClear();
      appLog.installAppLogFlushTriggers();
      screen.change(true);
      appLog.captureConsoleLine('log', ['[API] a ' + order.join('')]);
      screen.change(false); // record A
      appLog.captureConsoleLine('log', ['[LIFECYCLE] b ' + order.join('')]); // record B
      expect(spill.settles).toHaveLength(2);
      for (const k of order) spill.settles[k](false);
      await holdsSettled();
      await Promise.resolve();
      await Promise.resolve();
      // Two refused records of one stretch: said once.
      expect(
        err.mock.calls.filter((c) => String(c[0]).includes('hand-off to the native process failed'))
      ).toHaveLength(1);
      spill.manual = false;
      spill.file = [];
      cut.mockRestore();
      screen.change(true);
      screen.change(false);
      const texts = spill.file
        .flatMap((l) => (JSON.parse(l).text as string).split('\n'))
        .map(lineOf);
      expect(texts).toContain('[API] a ' + order.join(''));
      expect(texts).toContain('[LIFECYCLE] b ' + order.join(''));
    }
  });

  it('never makes the IndexedDB write wait for the hand-off reply (a frozen IPC must not delay it)', async () => {
    spill.hang = true;
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[API] frozen ipc']);
    screen.change(false);
    // Chained behind the never-answered hand-off, the hold would never settle and this would time out.
    await holdsSettled();
    expect(spill.file).toHaveLength(1);
  });

  it('hands over nothing on a runtime without the native side (Android, web, desktop)', async () => {
    spill.available = false;
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[API] a']);
    screen.change(false);
    await holdsSettled();
    expect(spill.file).toHaveLength(0);
  });

  it('never hands the same line twice: the next leave carries only the lines since', async () => {
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[API] one']);
    screen.change(false);
    await holdsSettled();
    screen.change(true);
    screen.change(false);
    expect(spill.file).toHaveLength(1);
    await holdsSettled();
    appLog.captureConsoleLine('log', ['[API] two']);
    screen.change(false);
    await holdsSettled();
    expect(spill.file).toHaveLength(2);
    const [a, b] = spill.file.map((l) => JSON.parse(l));
    expect(a.text.split('\n').map(lineOf)).toContain('[API] one');
    expect(b.text.split('\n').map(lineOf)).not.toContain('[API] one');
    expect(b.text).toContain('[API] two');
    expect(b.firstSeq).toBe(a.lastSeq + 1);
  });

  /** Boots a new process (the module state is thrown away) and installs the triggers. */
  async function boot(): Promise<void> {
    appLog.discardAppLog();
    vi.resetModules();
    appLog = await import('./appLog');
    shell.mobile = true;
    appLog.installAppLogFlushTriggers();
  }

  const rec = (session: string, first: number, last: number) => ({
    session,
    firstSeq: first,
    lastSeq: last,
    text: Array.from(
      { length: last - first + 1 },
      (_, i) => `2026-12-15 10:00:0${i} L [API] ${session} #${first + i}`
    ).join('\n'),
  });

  it('a run with a hole (a memory-bound drop inside a re-queued batch) is handed over with its exact line numbers', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    spill.available = false;
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[API] taken one']);
    appLog.captureConsoleLine('log', ['[API] taken two']);
    // The leave write takes the batch, then is cut short LATER (WebKit delivers the abort on resume).
    let abort: () => void = () => {};
    let reached: () => void = () => {};
    const inFlight = new Promise<void>((resolve) => {
      reached = resolve;
    });
    stallFirstTransaction(reached, (stop) => (abort = stop));
    screen.change(false);
    await inFlight; // the write has opened its transaction and is waiting on it
    // While it is in flight, more than the memory bound arrives: its own front is dropped.
    const big = 'x'.repeat(380);
    for (let i = 0; i < Math.ceil(appLog.MAX_PENDING_CHARS / 380) + 50; i++) {
      appLog.captureConsoleLine('log', [`[B] ${i} ${big}`]);
    }
    abort();
    await holdsSettled();
    await appLog.flushAppLog();
    // The re-queued batch now holds [taken one, taken two, ...arrived tail]: a hole between them.
    spill.available = true;
    appLog.captureConsoleLine('log', ['[LIFECYCLE] after the requeue']);
    expect(spill.file).toHaveLength(1);
    const record = JSON.parse(spill.file[0]);
    const lines = record.text.split('\n');
    expect(record.seqs).toHaveLength(lines.length);
    expect(record.seqs[0]).toBe(record.firstSeq);
    expect(record.seqs[record.seqs.length - 1]).toBe(record.lastSeq);
    expect(record.lastSeq - record.firstSeq + 1).toBeGreaterThan(lines.length);
    expect(lineOf(lines[0])).toBe('[API] taken one');
    expect(lineOf(lines[lines.length - 1])).toBe('[LIFECYCLE] after the requeue');
    // Numbers strictly increase, and the hole sits right after the taken lines.
    expect(record.seqs[2] - record.seqs[1]).toBeGreaterThan(1);
  });

  it('a record with holes is trimmed by line number at the fold: no line stored twice, none lost', async () => {
    const holed = { ...rec('old', 2, 6), seqs: [2, 3, 5, 6] };
    holed.text = [2, 3, 5, 6].map((n) => `2026-12-15 10:00:00 L [API] old #${n}`).join('\n');
    spill.file.push(JSON.stringify(rec('old', 1, 3)), JSON.stringify(holed));
    await boot();
    const { text } = await appLog.readAppLog();
    for (const n of [1, 2, 3, 5, 6]) {
      expect(text.match(new RegExp(`old #${n}$`, 'gm')) ?? []).toHaveLength(1);
    }
    expect(text).not.toContain('old #4');
  });

  it('an inconsistent record (its numbers all stored, its claimed range not) is skipped and said, never written empty', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bad = { ...rec('old', 2, 9), seqs: [2, 3] };
    bad.text = [2, 3].map((n) => `2026-12-15 10:00:00 L [API] old #${n}`).join('\n');
    spill.file.push(JSON.stringify(rec('old', 1, 3)), JSON.stringify(bad));
    await boot();
    const { text } = await appLog.readAppLog();
    expect(text.match(/old #2$/gm) ?? []).toHaveLength(1);
    expect(warn.mock.calls.some((c) => String(c[0]).includes('record is inconsistent'))).toBe(true);
  });

  it('a cut-short write off screen re-queues N lines with at most ONE hand-off and no per-line debug', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    spill.available = false;
    appLog.installAppLogFlushTriggers();
    for (let i = 0; i < 20; i++) appLog.captureConsoleLine('log', [`[API] line ${i}`]);
    let abort: () => void = () => {};
    let reached: () => void = () => {};
    const inFlight = new Promise<void>((resolve) => {
      reached = resolve;
    });
    stallFirstTransaction(reached, (stop) => (abort = stop));
    screen.change(false);
    await inFlight;
    spill.available = true;
    debug.mockClear();
    spill.invokes = 0;
    abort();
    await holdsSettled();
    await appLog.flushAppLog();
    expect(spill.invokes).toBeLessThanOrEqual(1);
    const perLine = debug.mock.calls.filter((c) => String(c[0]).includes('nothing new'));
    expect(perLine.length).toBeLessThanOrEqual(1);
  });

  it('a failed record re-offered after a later success loses no line at the fold (A fails, B lands, C carries 5..7)', async () => {
    spill.file.push(JSON.stringify(rec('old', 6, 6)), JSON.stringify(rec('old', 5, 7)));
    await boot();
    const { text } = await appLog.readAppLog();
    for (const n of [5, 6, 7]) {
      expect(text.match(new RegExp(`old #${n}$`, 'gm')) ?? []).toHaveLength(1);
    }
    expect(text.indexOf('old #5')).toBeLessThan(text.indexOf('old #6'));
    expect(text.indexOf('old #6')).toBeLessThan(text.indexOf('old #7'));
  });

  it('a failure of an EARLIER stretch landing in a new one neither mutes nor speaks for it', async () => {
    spill.manual = true;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    appLog.installAppLogFlushTriggers();
    appLog.captureConsoleLine('log', ['[API] stretch one']);
    screen.change(false); // stretch one, record 0
    screen.change(true);
    screen.change(false); // stretch two
    appLog.captureConsoleLine('log', ['[LIFECYCLE] stretch two']); // record 1 (or more)
    const last = spill.settles.length - 1;
    spill.settles[0](false); // the old failure lands in the new stretch
    await holdsSettled();
    await Promise.resolve();
    await Promise.resolve();
    const said = () =>
      error.mock.calls.filter((c) =>
        String(c[0]).includes('hand-off to the native process failed')
      );
    expect(said()).toHaveLength(0);
    expect(
      debug.mock.calls.some((c) => String(c[0]).includes('earlier off-screen stretch failed'))
    ).toBe(true);
    // The real failure of the current stretch is still said.
    spill.settles[last](false);
    await Promise.resolve();
    await Promise.resolve();
    expect(said()).toHaveLength(1);
  });

  it('at the next boot the lines the IndexedDB write never stored are folded in, in order, then discarded', async () => {
    spill.file.push(JSON.stringify(rec('old', 1, 3)));
    await boot();
    appLog.captureConsoleLine('log', ['[API] new session']);
    const { text } = await appLog.readAppLog();
    const lines = text.split('\n').map(lineOf);
    expect(lines.slice(0, 3)).toEqual(['[API] old #1', '[API] old #2', '[API] old #3']);
    expect(lines.indexOf('[API] new session')).toBeGreaterThan(2);
    expect(spill.file).toHaveLength(0);
    expect(spill.discarded).toBe(1);
  });

  it('does not store twice what the IndexedDB write already landed (the resume path)', async () => {
    // The old session's own write landed lines 1-3 after the resume; the spill holds 1-5.
    spill.available = false;
    appLog.installAppLogFlushTriggers();
    for (const n of [1, 2, 3]) appLog.captureConsoleLine('log', [`[API] a${n}`]);
    await appLog.flushAppLog();
    const [{ session }] = (await records()) as unknown as Array<{ session: string }>;
    spill.available = true;
    spill.file.push(JSON.stringify(rec(session, 1, 5)));
    spill.file.push(JSON.stringify(rec(session, 1, 3)));
    await boot();
    const { text } = await appLog.readAppLog();
    const stored = text.split('\n').map(lineOf);
    expect(stored.filter((l) => l.includes(`${session} #`))).toEqual([
      `[API] ${session} #4`,
      `[API] ${session} #5`,
    ]);
    expect(stored.filter((l) => /^\[API\] a\d$/.test(l))).toEqual([
      '[API] a1',
      '[API] a2',
      '[API] a3',
    ]);
    expect(spill.file).toHaveLength(0);
  });

  it('keeps the native records when they cannot be read, and says so', async () => {
    spill.file.push(JSON.stringify(rec('old', 1, 2)));
    spill.failRead = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await boot();
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('the native hand-off could not be folded into the log')
      )
    );
    expect(spill.file).toHaveLength(1);
  });
});
