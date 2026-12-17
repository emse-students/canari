import { Log } from '$lib/utils/Log';

/**
 * THE LEADER TAB'S SIGNALS, REPEATED TO THE OTHER TABS. Only the leader tab holds the member gateway
 * socket, so a screen open in a second tab (the projector of a live quiz, beside the chat) hears
 * nothing of its own: what the socket says that a follower's screen needs is repeated here.
 *
 * Signals only: each one means "ask the server again", and the receiver's own request is scoped to
 * its own account, so nothing read crosses the channel and no account stamp is needed. A relayed
 * signal is delivered locally and NEVER relayed again, so there is no loop.
 */
const CHANNEL = 'canari-tab-signals';

/** The signals repeated across tabs: the gateway socket opened, or a live game moved on. */
export type TabSignalKind = 'gateway-open' | 'canaquiz-game';

interface TabSignal {
  kind: TabSignalKind;
  data?: Record<string, unknown>;
}

const handlers = new Map<TabSignalKind, (data: Record<string, unknown> | undefined) => void>();
let channel: BroadcastChannel | null = null;

function ensureChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') {
    Log.d('TAB', 'no BroadcastChannel here, signals stay in this tab');
    return null;
  }
  if (!channel) {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (event: MessageEvent<TabSignal>) => {
      const handler = handlers.get(event.data?.kind);
      if (!handler) return;
      Log.d('TAB', `signal ${event.data.kind} received from the leader tab`);
      handler(event.data.data);
    };
  }
  return channel;
}

/** Repeats a signal this tab's own socket just received to every other tab of this browser. */
export function relayToOtherTabs(kind: TabSignalKind, data?: Record<string, unknown>): void {
  ensureChannel()?.postMessage({ kind, data } satisfies TabSignal);
}

/** Delivers the signals of `kind` another tab repeats to `handler`; one handler per kind. */
export function receiveFromOtherTabs(
  kind: TabSignalKind,
  handler: (data: Record<string, unknown> | undefined) => void
): void {
  handlers.set(kind, handler);
  ensureChannel();
}
