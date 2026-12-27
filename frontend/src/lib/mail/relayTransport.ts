import { Log } from '$lib/utils/Log';
import {
  ACCOUNT_SUSPENDED_CLOSE_CODE,
  noteSuspensionFromCloseCode,
} from '$lib/stores/accountSuspension';
import {
  MailTransportError,
  type ByteTransport,
  type ByteTransportHandlers,
  type TransportEnd,
  type TransportOpener,
} from './transport';

/**
 * The relay's close codes (apps/chat-gateway/src/mail_relay.rs, `close_code`): the end is read
 * from the CODE, never from the reason text.
 */
export const RELAY_CLOSE = {
  UPSTREAM_CLOSED: 4000,
  BYTE_CAP: 4001,
  UPSTREAM_ERROR: 4002,
  PROTOCOL: 4003,
  IDLE: 4004,
  NOT_ELIGIBLE: 4005,
  CAP: 4006,
  UNAVAILABLE: 4007,
  WATCH_SHARE: 4008,
  TOO_LARGE: 4009,
} as const;

/**
 * The largest WebSocket message this client sends. The relay is a byte pipe and refuses a message
 * above 1 MiB (`MAX_CLIENT_MESSAGE_BYTES`); a request body is ONE write to the TLS engine, so a
 * 1.4 MB attachment arrived as one message and was cut (seen as a bare 1006). Every send is cut
 * into slices of this size, whatever its length. Equal to `CLIENT_SEND_SLICE_BYTES` in
 * apps/chat-gateway/src/mail_relay.rs (a Rust test reads the next line).
 */
export const RELAY_MAX_MESSAGE_BYTES = 256 * 1024;

/**
 * What a relay connection is FOR (`RelayPurpose` in apps/chat-gateway/src/mail_relay.rs). The relay
 * keeps places for screens that new-mail watchers cannot take, and it is blind, so a watcher's
 * connection says so on its upgrade (`?use=watch`); a screen says nothing, as every client did
 * before the tag.
 */
export type RelayPurpose = 'screen' | 'watch';

/**
 * The relay's URL for an API base (`https://host` -> `wss://host/api/mail/relay`). `token` rides in
 * the query for a client whose socket cannot carry the `canari_ws_token` cookie, as on `/api/ws`;
 * `ticket` (a single-use relay ticket, `mintMailRelayTicket`) rides there INSTEAD, so the account's
 * token is in no URL, and wins when both are given;
 * `purpose` adds `use=watch` for the new-mail watcher; `cid` is this socket's tag (see
 * {@link newSocketTag}), echoed by the relay in its own lines so the two logs join on it;
 * `redacted` is the only form a log line may hold.
 */
export function mailRelayUrl(
  apiBase: string,
  token?: string,
  purpose: RelayPurpose = 'screen',
  cid?: string,
  ticket?: string
): { url: string; redacted: string } {
  const base = `${apiBase.replace(/\/+$/, '').replace(/^http/, 'ws')}/api/mail/relay`;
  const use = [...(purpose === 'watch' ? ['use=watch'] : []), ...(cid ? [`cid=${cid}`] : [])];
  const query = (tokenPart: string[]) => {
    const parts = [...tokenPart, ...use];
    return parts.length > 0 ? `${base}?${parts.join('&')}` : base;
  };
  if (ticket) {
    return {
      url: query([`ticket=${encodeURIComponent(ticket)}`]),
      redacted: query(['ticket=***']),
    };
  }
  return {
    url: query(token ? [`token=${encodeURIComponent(token)}`] : []),
    redacted: query(token ? ['token=***'] : []),
  };
}

/**
 * A short random tag for one relay socket (6 hex characters, the relay accepts 1 to 12 letters or
 * digits): carried on the upgrade and in every `[MAIL-RELAY]` line of the socket, so a failed
 * `ended` line is matched to the relay's own end line of the SAME socket. For the logs only: never
 * an identity, never read for a decision.
 */
export function newSocketTag(): string {
  const bytes = new Uint8Array(3);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The last thing the page itself noticed about its own state, see {@link relayEndContext}. */
export type PageEdgeKind = 'visible' | 'hidden' | 'freeze' | 'resume' | 'online';

/**
 * What the page knew when a relay socket ended, for the `ended` line of a failure. The relay's own
 * line says which hop ended the socket; this says whether the PAGE was awake to see it. A socket
 * that died while the tab was hidden, frozen or the machine asleep is only DISCOVERED at the wake.
 *
 * `quietMs` counts DATA frames only (the relay's 20 s keep-alive pings are control frames the page
 * never sees), so a healthy quiet watch has a `quietMs` growing toward `aliveMs`: it is NOT a
 * liveness clock. `edgeKind`/`edgeAgoMs` name the last visibility, lifecycle or `online` edge the
 * socket saw (null when none); `visible` is the state at the close. The table of readings is in
 * docs/wiki/mail-client-transport.md (the web relay cut).
 */
export function relayEndContext(
  now: number,
  lastFrameAt: number,
  lastEdge: { at: number; kind: PageEdgeKind } | null,
  visible: boolean
): {
  quietMs: number;
  edgeKind: PageEdgeKind | null;
  edgeAgoMs: number | null;
  visible: boolean;
} {
  return {
    quietMs: Math.max(0, now - lastFrameAt),
    edgeKind: lastEdge === null ? null : lastEdge.kind,
    edgeAgoMs: lastEdge === null ? null : Math.max(0, now - lastEdge.at),
    visible,
  };
}

/** What a close event says, as a {@link TransportEnd}; `ours` when this side asked for it. */
export function relayEnd(code: number, ours: boolean): TransportEnd {
  if (ours) return { kind: 'closed_by_us' };
  switch (code) {
    case RELAY_CLOSE.UPSTREAM_CLOSED:
    // The relay ends a connection nothing crossed for 90 s, before any hop's cut: ordinary.
    case RELAY_CLOSE.IDLE:
      return { kind: 'peer_closed' };
    case RELAY_CLOSE.BYTE_CAP:
      return { kind: 'byte_cap' };
    case RELAY_CLOSE.UPSTREAM_ERROR:
      return { kind: 'failed', detail: 'the relay lost the upstream' };
    case RELAY_CLOSE.PROTOCOL:
      return { kind: 'failed', detail: 'the relay refused a frame' };
    case RELAY_CLOSE.TOO_LARGE:
      return { kind: 'failed', detail: 'the relay refused a message above its size bound' };
    // The relay's refusals: it upgrades, then closes with one of these, because a browser cannot
    // read the status of a refused upgrade (every refusal would read as the same 1006).
    case RELAY_CLOSE.NOT_ELIGIBLE:
      return { kind: 'refused', reason: 'not_eligible' };
    case RELAY_CLOSE.CAP:
      return { kind: 'refused', reason: 'cap' };
    // A watcher refused because the watchers hold their share of the relay: a cap to every caller
    // (later, never at once), told apart for the log only.
    case RELAY_CLOSE.WATCH_SHARE:
      return { kind: 'refused', reason: 'cap', cap: 'watch_share' };
    case RELAY_CLOSE.UNAVAILABLE:
      return { kind: 'refused', reason: 'unavailable' };
    // The gateway ended the socket because the account was suspended while it was open.
    case ACCOUNT_SUSPENDED_CLOSE_CODE:
      return { kind: 'failed', detail: 'the account is suspended' };
    default:
      // 1006 (no close frame: a reset, the 120 s idle bound of nginx) and anything unforeseen.
      return { kind: 'failed', detail: `relay socket closed with code ${code}` };
  }
}

/**
 * Opens the web transport: a WebSocket to the relay at `url`. A browser hides why a WebSocket
 * failed to open, so the relay refuses an ACCOUNT after the upgrade, with a close code
 * ({@link relayEnd}: `refused`, typed). What it still refuses before the upgrade - the switch off,
 * a foreign origin, no token, the upstream unreachable - and nginx's rate limit read the same
 * here, so a refused open is `unreachable`, said with the redacted URL.
 */
export function relayTransport(
  url: string,
  redacted: string,
  socketFactory: (url: string) => WebSocket = (u) => new WebSocket(u),
  tag?: string,
  activeAccount: () => string | null = () => null
): TransportOpener {
  return (handlers: ByteTransportHandlers) =>
    new Promise<ByteTransport>((resolve, reject) => {
      Log.d('MAIL-RELAY', `opening ${redacted}`);
      const ws = socketFactory(url);
      // The account this socket was opened for: a late 4403 must mark that one only.
      const socketAccount = activeAccount();
      ws.binaryType = 'arraybuffer';
      let opened = false;
      let closedByUs = false;
      let ended = false;
      let openedAt = 0;
      let lastFrameAt = 0;
      let lastEdge: { at: number; kind: PageEdgeKind } | null = null;
      const isVisible = () =>
        typeof document === 'undefined' || document.visibilityState !== 'hidden';
      const edge = (kind: PageEdgeKind) => () => {
        lastEdge = { at: Date.now(), kind };
      };
      // `visibilitychange` is read for its state; `freeze`/`resume` (Page Lifecycle) and `online`
      // catch a sleep that fires no visibility edge (a lid closed with the tab visible).
      const onVisibility = () => edge(isVisible() ? 'visible' : 'hidden')();
      const onFreeze = edge('freeze');
      const onResume = edge('resume');
      const onOnline = edge('online');
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibility);
        document.addEventListener('freeze', onFreeze);
        document.addEventListener('resume', onResume);
      }
      if (typeof window !== 'undefined') window.addEventListener('online', onOnline);
      const stopEdges = () => {
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', onVisibility);
          document.removeEventListener('freeze', onFreeze);
          document.removeEventListener('resume', onResume);
        }
        if (typeof window !== 'undefined') window.removeEventListener('online', onOnline);
      };

      ws.onopen = () => {
        opened = true;
        openedAt = Date.now();
        lastFrameAt = openedAt;
        Log.d('MAIL-RELAY', 'open');
        resolve({
          send(bytes) {
            if (ended || ws.readyState !== WebSocket.OPEN) {
              return Promise.reject(new MailTransportError('closed', 'relay socket ended'));
            }
            // Never a SharedArrayBuffer view: the TLS engine's output is copied out of WASM
            // memory into a fresh ArrayBuffer by wasm-bindgen.
            // Sliced below the relay's message bound, whatever the length of one write.
            for (let at = 0; at < bytes.length; at += RELAY_MAX_MESSAGE_BYTES) {
              ws.send(bytes.subarray(at, at + RELAY_MAX_MESSAGE_BYTES) as Uint8Array<ArrayBuffer>);
            }
            return Promise.resolve();
          },
          close() {
            if (ended) return;
            closedByUs = true;
            Log.d('MAIL-RELAY', 'closing');
            ws.close(1000);
          },
        });
      };
      ws.onmessage = (event: MessageEvent) => {
        lastFrameAt = Date.now();
        if (event.data instanceof ArrayBuffer) {
          handlers.onBytes(new Uint8Array(event.data));
          return;
        }
        // The relay sends binary frames only: anything else is a fault, said, and the end.
        Log.w('MAIL-RELAY', 'a non-binary frame from the relay - closing');
        ws.close(1002);
      };
      ws.onclose = (event: CloseEvent) => {
        stopEdges();
        // 4403 is "this account was suspended while the socket was open": the suspension path runs
        // (the mail transport then refuses every reconnect while it stands), and the end is told.
        if (
          noteSuspensionFromCloseCode(event.code, {
            opened: socketAccount,
            active: activeAccount(),
          })
        )
          Log.w('MAIL-RELAY', 'closed 4403: suspended');
        if (!opened) {
          Log.w('MAIL-RELAY', `could not open ${redacted} (close code ${event.code})`);
          reject(new MailTransportError('unreachable', `relay refused or unreachable`));
          return;
        }
        if (ended) return;
        ended = true;
        const end = relayEnd(event.code, closedByUs);
        // `aliveMs` tells a cut at a hop's idle bound (a round number) from a reset or a refusal (near 0).
        const now = Date.now();
        const aliveMs = now - openedAt;
        if (end.kind === 'failed' || end.kind === 'refused')
          Log.w('MAIL-RELAY', 'ended', {
            ...end,
            cid: tag ?? null,
            aliveMs,
            ...relayEndContext(now, lastFrameAt, lastEdge, isVisible()),
          });
        else Log.d('MAIL-RELAY', 'ended', end);
        handlers.onEnd(end);
      };
    });
}
