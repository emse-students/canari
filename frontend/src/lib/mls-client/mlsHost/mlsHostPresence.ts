import { presenceSink, type PresenceSink } from '$lib/stores/presenceSink';
import { Log } from '$lib/utils/Log';
import type { PresenceHostEvent } from './mlsHostProtocol';

/** What a tab's connection offers presence (`MlsHostConnection`). */
export interface PresenceHostConnection {
  onPresence(listener: (event: PresenceHostEvent) => void): () => void;
  /** Posts a frame for the worker's socket; `false` when this tab cannot reach the worker. */
  sendPresence(frame: string): boolean;
}

/**
 * The tab's half of presence push in the worker model: what the worker's gateway socket heard is
 * applied to this page's presence store (the sink its `presenceStore` registered), and the store's
 * `presence.watch` frames travel back to the worker over the port. The store sees the same four
 * calls it gets from an in-page socket, so none of its push logic knows where the socket lives.
 * Returns the unsubscribe. Called by the boot that attaches the tab (slice 4b).
 */
export function bindHostPresence(
  connection: PresenceHostConnection,
  sinkOf: () => PresenceSink | null = presenceSink
): () => void {
  Log.d('presence', 'binding this tab to the worker socket for presence push');
  return connection.onPresence((event) => {
    const sink = sinkOf();
    if (!sink) return;
    switch (event.t) {
      case 'attach':
        sink.attach({ send: (frame) => connection.sendPresence(frame) });
        return;
      case 'detach':
        sink.detach(event.reason);
        return;
      case 'snapshot':
        sink.applySnapshot({ ok: event.ok, asked: event.asked, users: event.users });
        return;
      case 'edge':
        sink.applyEdge(event.userId, event.online, event.at);
        return;
      case 'own-snapshot':
        sink.applyOwnSnapshot({ ok: event.ok, devices: event.devices });
        return;
      case 'own-edge':
        sink.applyOwnEdge(event.deviceId, event.online);
        return;
      default:
        Log.w('presence', 'an unknown presence event from the worker was ignored');
    }
  });
}
