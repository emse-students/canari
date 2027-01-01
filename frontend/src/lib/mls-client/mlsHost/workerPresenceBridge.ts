import { PRESENCE_IDS_PER_WATCH_FRAME, type PresenceSink } from '$lib/stores/presenceSink';
import type { PresenceHostEvent } from './mlsHostProtocol';

/**
 * The worker's half of presence push (docs/wiki/services/chat-gateway-presence.md). The worker holds
 * the gateway socket but no presence store (a rune store cannot load in a worker), so this bridge is
 * what it registers as the {@link PresenceSink}: every frame the socket heard is handed to the tabs,
 * and the tabs' `presence.watch` and `presence.own.watch` frames come back through {@link PresenceBridge.watchFrom}.
 *
 * ONE SOCKET, SEVERAL WATCHERS. The gateway keeps ONE watch set per connection and a `presence.watch`
 * replaces it, so two tabs sending their own list would each cut the other's off. The bridge keeps
 * each tab's list and sends the UNION: what the socket watches is a function of the tabs attached,
 * never of whichever spoke last. A tab that leaves drops its ids from the next union.
 */
export interface PresenceBridgeDeps {
  log: (line: string) => void;
  /** Hands an event to EVERY attached tab. */
  broadcast: (event: PresenceHostEvent) => void;
}

/** A tab, as the bridge knows it: the port object is only a key. */
type TabKey = object;

export class PresenceBridge {
  /** The gateway socket that said it pushes, or `null` (no hello yet, or it went). */
  private socket: { send(frame: string): boolean | Promise<boolean> } | null = null;
  private readonly watches = new Map<TabKey, Set<string>>();
  /** The send in progress (or the last one): a new one starts behind it. */
  private sending: Promise<boolean> = Promise.resolve(true);

  constructor(private readonly deps: PresenceBridgeDeps) {}

  /** The sink the worker registers (`registerPresenceSink`): the socket's frames go to the tabs. */
  sink(): PresenceSink {
    return {
      attach: (port) => {
        this.deps.log('[MLS-HOST] presence push attached on the worker socket');
        this.socket = port;
        this.deps.broadcast({ t: 'attach' });
      },
      detach: (reason) => this.detach(reason),
      applySnapshot: (snapshot) => this.deps.broadcast({ t: 'snapshot', ...snapshot }),
      applyEdge: (userId, online, at) =>
        this.deps.broadcast(
          at === undefined ? { t: 'edge', userId, online } : { t: 'edge', userId, online, at }
        ),
      applyOwnSnapshot: (snapshot) => this.deps.broadcast({ t: 'own-snapshot', ...snapshot }),
      applyOwnEdge: (deviceId, online) => this.deps.broadcast({ t: 'own-edge', deviceId, online }),
    };
  }

  /**
   * What a tab that just attached must be told: where push stands. A tab arriving after the hello
   * would otherwise never learn that the socket pushes (the hello comes once per socket).
   */
  stateFor(): PresenceHostEvent | null {
    return this.socket ? { t: 'attach' } : null;
  }

  /**
   * A frame a tab sent for the socket. Only `presence.watch` is carried: the tab's list is recorded
   * (`add` unites, else replaces) and the union is sent. Returns `false` when nothing went out.
   */
  async watchFrom(tab: TabKey, frame: string): Promise<boolean> {
    let parsed: { type?: unknown; users?: unknown; add?: unknown };
    try {
      parsed = JSON.parse(frame) as typeof parsed;
    } catch {
      this.deps.log('[MLS-HOST] ERROR a presence frame from a tab was not JSON: dropped');
      return false;
    }
    // The own-device watch names no user: it is forwarded as it is (the gateway answers every time
    // and the answer reaches every tab), in the same ordered chain as the user watches.
    if (parsed.type === 'presence.own.watch') {
      const run = this.sending.then(() => this.sendOwnWatch());
      this.sending = run.catch(() => false);
      return run;
    }
    if (
      parsed.type !== 'presence.watch' ||
      !Array.isArray(parsed.users) ||
      !parsed.users.every((u) => typeof u === 'string')
    ) {
      this.deps.log('[MLS-HOST] ERROR a presence frame from a tab is not a watch: dropped');
      return false;
    }
    const users = parsed.users as string[];
    const mine =
      parsed.add === true ? (this.watches.get(tab) ?? new Set<string>()) : new Set<string>();
    for (const id of users) mine.add(id);
    this.watches.set(tab, mine);
    this.deps.log(`[MLS-HOST] a tab watches ${mine.size} user(s), add=${parsed.add === true}`);
    // ONE SEND AT A TIME: two tabs' chunked replace/add sequences must never interleave on the socket.
    const run = this.sending.then(() => this.sendUnion());
    this.sending = run.catch(() => false);
    return run;
  }

  /** A tab left: its ids drop out of the union, which the socket is told at the next watch. */
  tabGone(tab: TabKey): void {
    if (this.watches.delete(tab)) {
      this.deps.log(`[MLS-HOST] a tab left the presence watch (${this.watches.size} remain)`);
    }
  }

  private detach(reason: string): void {
    if (!this.socket) return;
    this.deps.log(`[MLS-HOST] presence push detached: ${reason}`);
    this.socket = null;
    this.deps.broadcast({ t: 'detach', reason });
  }

  private async sendOwnWatch(): Promise<boolean> {
    const socket = this.socket;
    if (!socket) {
      this.deps.log('[MLS-HOST] a tab own-device watch arrived with no push socket: not sent');
      return false;
    }
    try {
      if (await socket.send(JSON.stringify({ type: 'presence.own.watch' }))) return true;
      this.detach('the socket would not carry the own-device watch');
    } catch (error) {
      this.detach(`the own-device watch was not sent: ${String(error)}`);
    }
    return false;
  }

  /** Sends the union of every tab's list: the first frame replaces, the rest add. */
  private async sendUnion(): Promise<boolean> {
    const socket = this.socket;
    if (!socket) {
      this.deps.log('[MLS-HOST] a tab watch arrived with no push socket: not sent');
      return false;
    }
    const union = new Set<string>();
    for (const list of this.watches.values()) for (const id of list) union.add(id);
    const ids = [...union];
    try {
      for (let at = 0; at < ids.length; at += PRESENCE_IDS_PER_WATCH_FRAME) {
        const users = ids.slice(at, at + PRESENCE_IDS_PER_WATCH_FRAME);
        const frame = JSON.stringify(
          at === 0
            ? { type: 'presence.watch', users }
            : { type: 'presence.watch', users, add: true }
        );
        if (!(await socket.send(frame))) {
          this.detach('the socket would not carry the watch');
          return false;
        }
      }
      return true;
    } catch (error) {
      this.detach(`the watch was not sent: ${String(error)}`);
      return false;
    }
  }
}
