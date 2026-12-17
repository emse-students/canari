/**
 * THE "ANOTHER DEVICE IS IN A CALL" CHECK IS TOLD, NOT RE-ASKED ON EVERY FOCUS (owner web log 1.8.3:
 * 118 `GET /api/calls/sibling-status` in two days, one per web tab focus, none answering differently).
 *
 * A check is owed at a session start (the caller's own `onMlsReady`) and when the answer may have
 * changed, which two things say, carrying nothing else:
 * - the server's `calls.sibling.changed` frame, sent to the account's sessions when a device reports
 *   its call presence (`CallsService.reportCallPresence`); it names the reporting device, so that
 *   device does not ask about itself;
 * - the gateway socket (re)opening: a frame sent while it was down is never replayed (the resume of a
 *   native shell always reopens it).
 *
 * On the web only the LEADER tab holds the socket (`tabLeader.ts`), so what it hears is passed to the
 * other tabs of the browser. A change heard while the page is HIDDEN is owed to the return to the
 * foreground (durable state, `askedWhileHidden`): a toast no one can see is not shown, and a bare
 * focus with nothing heard asks nothing.
 */
import { Log } from '$lib/utils/Log';

/** The socket frame (`SIBLING_CALL_CHANGED_EVENT` on the server). */
export const SIBLING_CALL_CHANGED_FRAME = 'calls.sibling.changed';

const TAB_CHANNEL = 'canari-sibling-call';

/** What a reader is told: which device reported (absent for a socket reopen). */
export type SiblingCallChange = { fromDeviceId?: string };

let reader: ((change: SiblingCallChange) => void) | null = null;
let tabChannel: BroadcastChannel | null = null;
let askedWhileHidden = false;
let pendingChange: SiblingCallChange = {};
let stopVisibility: (() => void) | null = null;

function hidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

function deliver(change: SiblingCallChange, why: string): void {
  if (!reader) {
    Log.d('siblingCallSignal', `${why}: nobody follows the sibling check here, nothing asked`);
    return;
  }
  if (hidden()) {
    askedWhileHidden = true;
    pendingChange = change;
    Log.d('siblingCallSignal', `${why} while hidden: asked on the return to the foreground`);
    return;
  }
  Log.d('siblingCallSignal', `${why}: the sibling check runs`);
  try {
    reader(change);
  } catch (err) {
    Log.w('siblingCallSignal', 'the reader of the sibling check threw', err);
  }
}

/**
 * Registers the one reader of the signal (the chat shell, once per session); returns its removal.
 * It is the function that runs the check, and it decides what a `fromDeviceId` of its own means.
 */
export function followSiblingCallChanges(ask: (change: SiblingCallChange) => void): () => void {
  reader = ask;
  if (typeof BroadcastChannel !== 'undefined' && !tabChannel) {
    tabChannel = new BroadcastChannel(TAB_CHANNEL);
    tabChannel.onmessage = (e: MessageEvent) => {
      const from = typeof e.data?.fromDeviceId === 'string' ? e.data.fromDeviceId : undefined;
      deliver(from ? { fromDeviceId: from } : {}, 'another tab heard a sibling call change');
    };
  }
  const onVisibility = () => {
    if (document.visibilityState !== 'visible' || !askedWhileHidden) return;
    askedWhileHidden = false;
    Log.d('siblingCallSignal', 'back in the foreground: a change was heard while hidden, asked');
    deliver(pendingChange, 'the return to the foreground');
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
    stopVisibility = () => document.removeEventListener('visibilitychange', onVisibility);
  }
  return () => {
    reader = null;
    askedWhileHidden = false;
    stopVisibility?.();
    stopVisibility = null;
    tabChannel?.close();
    tabChannel = null;
  };
}

/**
 * This tab's socket said the answer may have changed (a `calls.sibling.changed` frame, or the socket
 * reopening): the reader here runs, and the other tabs of this browser are told. Never throws.
 */
export function siblingCallChanged(why: 'frame' | 'socket-open', fromDeviceId?: string): void {
  const change: SiblingCallChange = fromDeviceId ? { fromDeviceId } : {};
  deliver(change, why);
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = tabChannel ?? new BroadcastChannel(TAB_CHANNEL);
  try {
    channel.postMessage(change);
  } catch (err) {
    Log.w('siblingCallSignal', 'the other tabs could not be told', err);
  } finally {
    if (channel !== tabChannel) channel.close();
  }
}
