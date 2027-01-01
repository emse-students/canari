import { Log } from '$lib/utils/Log';

/**
 * What the gateway socket needs of the presence store, behind a module that imports NOTHING from
 * the page runtime. The MLS service runs inside a worker (`mlsHost.sharedworker.ts`), and a worker
 * graph must never reach a rune store (`$state` is not defined there: the worker gate 7 test).
 * `presenceStore.ts` registers itself here when the PAGE loads it; where nothing registered (a
 * worker), a push frame is dropped with a log and the HTTP poll keeps answering, which is the
 * safe default for a gateway that pushes.
 */
export interface PresenceSink {
  attach(port: { send(frame: string): boolean | Promise<boolean> }): void;
  detach(reason: string): void;
  applySnapshot(snapshot: { ok: boolean; asked: string[]; users: Record<string, boolean> }): void;
  applyEdge(userId: string, online: boolean, at?: number): void;
  /** The gateway's answer to `presence.own.watch`: the account's OTHER devices online now. */
  applyOwnSnapshot(snapshot: { ok: boolean; devices: string[] }): void;
  /** One of the account's own devices went up or down. */
  applyOwnEdge(deviceId: string, online: boolean): void;
}

let sink: PresenceSink | null = null;

/** Registers the page's presence store as the receiver of push frames. */
export function registerPresenceSink(next: PresenceSink): void {
  sink = next;
}

/** The registered sink, or `null` in a context (a worker) that has no presence store. */
export function presenceSink(): PresenceSink | null {
  if (!sink) Log.d('presence', 'no presence store in this context - push frame not applied');
  return sink;
}

/** Detaches push when a sink exists; a context without one has nothing attached. */
export function detachPresencePush(reason: string): void {
  sink?.detach(reason);
}

/**
 * The most ids one `presence.watch` frame carries: the gateway refuses an inbound frame over 4 KiB
 * and ends the socket, and an id is ~40 bytes with its quotes and comma. Here, not in the store, so
 * the worker that cuts the union of its tabs' watchlists reads the same number.
 */
export const PRESENCE_IDS_PER_WATCH_FRAME = 80;
