import { Log } from '$lib/utils/Log';

/**
 * THE GATEWAY SOCKET'S SIGNALS, REPEATED TO EVERY TAB. A screen open in a second tab (the projector
 * of a live quiz, beside the chat) hears nothing of its own socket: what the socket says that such a
 * screen needs is repeated here. WHO HOLDS THE SOCKET decides the transport, and the two are the same
 * seam ({@link TabSignalTransport}):
 *
 * - TAB MODEL (the default, {@link broadcastChannelTransport}): only the leader tab holds the socket,
 *   and it repeats each signal on a `BroadcastChannel` to the other tabs.
 * - WORKER MODEL (`SHARED_WORKER_MLS_COMPILED`): the browser-wide MLS worker holds the socket, so NO
 *   tab does and every tab is a receiver. The worker installs {@link setTabSignalTransport} with a
 *   sender that posts the signal to each attached tab's port (`MlsHostCore.broadcastSignal`), and a
 *   tab installs one that listens to its connection (`portSignalTransport`). The channel below then
 *   carries nothing, which is why the relay becomes unnecessary there: one ordered port per tab
 *   replaces it, bound to one account by the worker's name.
 *
 * Signals only: each one means "ask the server again", and the receiver's own request is scoped to
 * its own account, so nothing read crosses and no account stamp is needed. A relayed signal is
 * delivered locally and NEVER relayed again, so there is no loop.
 */
const CHANNEL = 'canari-tab-signals';

/** The signals repeated across tabs: the gateway socket opened, or a live game moved on. */
export type TabSignalKind = 'gateway-open' | 'canaquiz-game';

/** One signal on the wire, whichever transport carries it. */
export interface TabSignal {
  kind: TabSignalKind;
  data?: Record<string, unknown>;
}

/** How signals reach the other tabs: a way to send one, and a way to be told of the ones received. */
export interface TabSignalTransport {
  /** Repeats a signal the socket this scope holds just received. */
  send(signal: TabSignal): void;
  /**
   * Starts handing every received signal to `deliver`. Called once per installation; the returned
   * function stops it, called when another transport replaces this one (two live transports would
   * deliver one signal twice).
   */
  listen(deliver: (signal: TabSignal) => void): (() => void) | void;
}

const handlers = new Map<TabSignalKind, (data: Record<string, unknown> | undefined) => void>();
let transport: TabSignalTransport | null = null;
let listening = false;
/** Stops the installed transport's listening, when it gave a way to. */
let stopListening: (() => void) | null = null;

/** Hands one received signal to the handler of its kind. */
function dispatch(signal: TabSignal): void {
  const handler = handlers.get(signal?.kind);
  if (!handler) return;
  Log.d('TAB', `signal ${signal.kind} received from the socket's holder`);
  handler(signal.data);
}

/** The tab model's transport: a `BroadcastChannel`, or nothing where the engine has none. */
function broadcastChannelTransport(): TabSignalTransport {
  let channel: BroadcastChannel | null = null;
  const ensure = (): BroadcastChannel | null => {
    if (typeof BroadcastChannel === 'undefined') {
      Log.d('TAB', 'no BroadcastChannel here, signals stay in this tab');
      return null;
    }
    channel ??= new BroadcastChannel(CHANNEL);
    return channel;
  };
  return {
    send: (signal) => ensure()?.postMessage(signal),
    listen: (deliver) => {
      const opened = ensure();
      if (!opened) return undefined;
      opened.onmessage = (event: MessageEvent<TabSignal>) => deliver(event.data);
      return () => {
        opened.onmessage = null;
      };
    },
  };
}

/**
 * The worker model's tab side: listens to the signals the worker hands this tab over its port
 * (`MlsHostConnection.onSignal`). A tab holds no socket there, so it has nothing to send, and
 * a call to {@link relayToOtherTabs} from it is a defect accused at warn, never a silent drop.
 */
export function portSignalTransport(source: {
  onSignal(listener: (signal: TabSignal) => void): () => void;
}): TabSignalTransport {
  return {
    send: (signal) =>
      Log.w('TAB', `signal ${signal.kind} not relayed: this tab holds no socket, the worker does`),
    listen: (deliver) => source.onSignal(deliver),
  };
}

/**
 * Chooses how signals travel, for this scope. The default is the tab model's. Handlers already
 * registered are kept: they are re-attached to the new transport, so a screen that subscribed
 * before the choice (or before a re-attach) still hears.
 */
export function setTabSignalTransport(next: TabSignalTransport | null): void {
  stopListening?.();
  stopListening = null;
  transport = next;
  listening = false;
  if (handlers.size === 0) return;
  ensureListening();
  // A SIGNAL SENT BEFORE THIS TRANSPORT LISTENED IS GONE: the worker's `gateway-open` that came
  // between a screen's mount and the welcome reached nobody. The open is the one signal whose whole
  // meaning is "ask the server again", so a screen already mounted is told ONCE, locally, that it may
  // have missed one - at every install, which is every attach. Screens mounted later refetch at
  // their own mount and are not told.
  if (next && handlers.has('gateway-open')) dispatch({ kind: 'gateway-open' });
}

function ensureTransport(): TabSignalTransport {
  transport ??= broadcastChannelTransport();
  return transport;
}

function ensureListening(): void {
  if (listening) return;
  listening = true;
  stopListening = ensureTransport().listen(dispatch) ?? null;
}

/** Repeats a signal this scope's own socket just received to every other tab of this browser. */
export function relayToOtherTabs(kind: TabSignalKind, data?: Record<string, unknown>): void {
  ensureTransport().send({ kind, data } satisfies TabSignal);
}

/** Delivers the signals of `kind` another scope repeats to `handler`; one handler per kind. */
export function receiveFromOtherTabs(
  kind: TabSignalKind,
  handler: (data: Record<string, unknown> | undefined) => void
): void {
  handlers.set(kind, handler);
  ensureListening();
}
