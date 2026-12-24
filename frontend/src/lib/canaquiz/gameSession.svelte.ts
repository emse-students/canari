import { Log } from '$lib/utils/Log';
import { onGameSignal } from './gameSignal';
import { onGatewayOpen } from '$lib/mls-client/gatewayLink';
import { gatewaySocketUrl } from '$lib/mls-client/frameDelivery';
import { CANAQUIZ_GAME_FRAME } from './gameSignal';
import type { GameClient } from './gameApi';
import type { GameState } from './gameTypes';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { isTransportFailure } from '$lib/utils/transportFailure';

/** First wait before a guest socket is reopened, and the ceiling the doubling stops at. */
const GUEST_RECONNECT_BASE_MS = 2000;
const GUEST_RECONNECT_MAX_MS = 30_000;

/**
 * How long to wait before the n-th consecutive reconnect (0 based): 2 s, 4 s, ... 30 s. A refused
 * socket (the gateway's pool full, a 503) is therefore asked for less and less often, never in a
 * tight loop, and an open resets the count.
 */
export function guestReconnectDelay(attempt: number): number {
  return Math.min(GUEST_RECONNECT_MAX_MS, GUEST_RECONNECT_BASE_MS * 2 ** Math.max(0, attempt));
}

/**
 * One screen's view of a live game. The server owns the clock and the state: this class only asks
 * for the screen's OWN scoped view (a signal frame says "ask again", it carries nothing), and asks
 * again at `closesAt` read against `serverNow`, so the client clock never decides a deadline.
 */
export class GameSession {
  state = $state<GameState | null>(null);
  /** True while the last read failed; only a flag, the server's sentence is never shown (it is not localised). */
  failed = $state(false);
  /** Wall-clock ms when `state` arrived, to age the server's `serverNow`. */
  fetchedAt = $state(0);

  private readonly gameId: string;
  private readonly client: GameClient;
  private readonly guestToken: string | null;
  private stopSignal: (() => void) | null = null;
  private stopLink: (() => void) | null = null;
  private stopReconnect: (() => void) | null = null;
  /** Durable fact: the last read died on the transport (no answer at all), so the view may be stale. */
  private readFailedOnTransport = false;
  private socket: WebSocket | null = null;
  private deadline: ReturnType<typeof setTimeout> | null = null;
  private inflight = false;
  private again = false;
  private closed = false;
  /** Set once the server refused this screen's pass: nothing is worth reconnecting for. */
  private refused = false;
  /** Consecutive guest-socket reconnects without an open: the wait doubles up to a ceiling. */
  private reconnects = 0;
  /** The pending guest-socket reopen; cleared by `close()` so a close-then-open never doubles a socket. */
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(gameId: string, client: GameClient, guestToken: string | null = null) {
    this.gameId = gameId;
    this.client = client;
    this.guestToken = guestToken;
  }

  /** Starts listening (member frames, or the guest's own receive-only socket) and loads the state. */
  async open(): Promise<void> {
    Log.d('CANAQUIZ', `session opens ${this.gameId.slice(0, 8)}`);
    this.closed = false;
    this.stopSignal = onGameSignal((signal) => {
      if (signal.gameId === this.gameId) void this.refresh('frame');
    });
    // A read that died on the transport is owed again the moment the server answers: no clock, the
    // connectivity layer's proof of reachability is the trigger, and `refresh` keeps one read in flight.
    this.stopReconnect = connectivity.onReconnect(() => this.onReachableAgain());
    if (this.guestToken) this.openGuestSocket(this.guestToken);
    else {
      // A member hears the game on the app's own gateway socket: frames sent while it was down or not
      // yet open (the PIN gate) are never replayed, so every open of that link reads the state again.
      this.stopLink = onGatewayOpen(() => void this.refresh('member socket open'));
    }
    await this.refresh('open');
  }

  /** Fetches the state; a request made while one is flying is folded into ONE more after it. */
  async refresh(why: string): Promise<void> {
    if (this.closed) return;
    if (this.inflight) {
      this.again = true;
      Log.d('CANAQUIZ', `refresh (${why}) folded into the one in flight`);
      return;
    }
    this.inflight = true;
    try {
      Log.d('CANAQUIZ', `refresh (${why})`);
      const next = await this.client.state(this.gameId);
      this.state = next;
      this.fetchedAt = Date.now();
      this.failed = false;
      this.readFailedOnTransport = false;
      // A read that succeeds proves the pass is good again: the reconnect loop may resume.
      this.refused = false;
      this.armDeadline(next);
      if (this.isTerminal() && this.stopLink) {
        // Finished or removed: a socket open has nothing more to tell this screen.
        Log.d('CANAQUIZ', 'terminal state, the member socket link is dropped');
        this.stopLink();
        this.stopLink = null;
      }
      this.dropGuestSocketIfTerminal();
    } catch (err) {
      Log.w('CANAQUIZ', `refresh (${why}) failed`, err);
      if (err instanceof ApiRefusalError && [401, 403, 404].includes(err.status)) {
        this.refused = true;
        this.dropGuestSocketIfTerminal();
      }
      this.failed = true;
      // A status code is an answer (retrying it changes nothing); only silence is owed a re-read.
      this.readFailedOnTransport = isTransportFailure(err);
    } finally {
      this.inflight = false;
      if (this.again) {
        this.again = false;
        void this.refresh('folded');
      }
    }
  }

  /**
   * Whether the "connection lost" notice is due: the last read failed AND it was not an answer. A
   * refused pass (401/403/404) is the server speaking, not the network lost: no banner for it.
   */
  get offline(): boolean {
    return this.failed && !this.refused;
  }

  /** Whether the server refused this screen its state (401, 403, 404): it is not in this game. */
  isRefused(): boolean {
    return this.refused;
  }

  /** Reachability returned: re-read once if the last read got no answer; an answered failure is left alone. */
  private onReachableAgain(): void {
    if (this.closed) return;
    if (!this.readFailedOnTransport) {
      Log.d(
        'CANAQUIZ',
        'server reachable again, last read was not a transport failure: nothing to redo'
      );
      return;
    }
    Log.i('CANAQUIZ', 'server reachable again after a transport failure, reading the state again');
    void this.refresh('reachable again');
  }

  /** The server closes a question at `closesAt`; ask again just after, measured on the server clock. */
  private armDeadline(state: GameState): void {
    if (this.deadline) clearTimeout(this.deadline);
    this.deadline = null;
    if (state.status !== 'question' || state.closesAt == null) return;
    const wait = Math.max(0, state.closesAt - state.serverNow) + 250;
    this.deadline = setTimeout(() => {
      Log.d('CANAQUIZ', 'the question closed on the server clock, asking again');
      void this.refresh('deadline');
    }, wait);
  }

  /** A guest has no member socket: it opens its own, receive-only, with the guest token. */
  private openGuestSocket(token: string): void {
    if (typeof WebSocket === 'undefined' || typeof location === 'undefined') {
      Log.w('CANAQUIZ', 'no WebSocket here, the guest screen will not hear the game');
      return;
    }
    const base = location.origin.replace(/^http/, 'ws');
    const { url, redacted } = gatewaySocketUrl(base, `qg-${this.gameId.slice(0, 8)}`, token);
    Log.i('CANAQUIZ', `guest socket ${redacted}`);
    const socket = new WebSocket(url);
    this.socket = socket;
    // A frame sent before the socket opened is lost: read the state once it is open.
    socket.onopen = () => {
      this.reconnects = 0;
      void this.refresh('guest socket open');
    };
    socket.onmessage = (event) => {
      try {
        const frame = JSON.parse(String(event.data)) as {
          type?: string;
          data?: { gameId?: string };
        };
        if (frame.type === CANAQUIZ_GAME_FRAME && frame.data?.gameId === this.gameId) {
          void this.refresh('guest frame');
        }
      } catch (err) {
        Log.w('CANAQUIZ', 'unreadable frame on the guest socket', err);
      }
    };
    socket.onclose = (event?: { code?: number }) => {
      if (this.closed) return;
      if (this.isTerminal()) {
        // The game is over for this screen: a reconnect would only be refused or heard by nobody.
        Log.i('CANAQUIZ', 'guest socket closed on a terminal state, not reconnecting');
        return;
      }
      if (event?.code === 1000) {
        // The gateway ended the socket on purpose (the game ended). The close can beat the end
        // frame's refetch, so read the state once: it turns terminal, and only a state that is
        // NOT terminal falls back to the reconnect below.
        Log.i('CANAQUIZ', 'guest socket ended by the gateway (1000), reading the state once');
        void this.refresh('guest socket ended').then(() => {
          if (!this.closed && !this.isTerminal()) this.scheduleGuestReconnect();
        });
        return;
      }
      this.scheduleGuestReconnect();
    };
    socket.onerror = () => Log.w('CANAQUIZ', 'guest socket error');
  }

  /** Reopens the guest socket after a backoff; the loss is logged at the level that accuses. */
  private scheduleGuestReconnect(): void {
    const wait = guestReconnectDelay(this.reconnects++);
    Log.w('CANAQUIZ', `guest socket closed, reconnecting in ${wait} ms`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closed && this.guestToken) this.openGuestSocket(this.guestToken);
    }, wait);
  }

  /**
   * A guest whose game is over (or who was removed, or whose pass was refused) has nothing left to
   * hear: its receive-only socket is closed HERE, so it never sits in the gateway's guest pool until
   * the 12 h pass expires. The close is the client's own, decided from the state it read.
   */
  private dropGuestSocketIfTerminal(): void {
    if (!this.socket || !this.isTerminal()) return;
    Log.i('CANAQUIZ', 'terminal state, the guest socket is closed');
    const socket = this.socket;
    this.socket = null;
    socket.close();
  }

  /**
   * Whether this screen can hear nothing more: the game finished, the host removed this player, or
   * the server refused the pass (401/403/404 on the state read). Decided from the last known state
   * and a typed status, never from a message.
   */
  private isTerminal(): boolean {
    return this.refused || this.state?.status === 'finished' || this.state?.me?.removed === true;
  }

  /** Stops everything this session started. */
  close(): void {
    Log.d('CANAQUIZ', 'session closes');
    this.closed = true;
    this.stopSignal?.();
    this.stopSignal = null;
    this.stopLink?.();
    this.stopLink = null;
    this.stopReconnect?.();
    this.stopReconnect = null;
    if (this.deadline) clearTimeout(this.deadline);
    this.deadline = null;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.socket?.close();
    this.socket = null;
  }
}
