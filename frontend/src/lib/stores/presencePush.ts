import { PRESENCE_PUSH_CAPABILITY } from '$lib/mls-client/frameDelivery';
import { Log } from '$lib/utils/Log';
import { detachPresencePush, presenceSink } from './presenceSink';

/**
 * The gateway's presence push frames, routed to {@link presenceStore} (2026-12-29,
 * docs/wiki/services/chat-gateway-presence.md). Both socket clients (`WebMlsService`,
 * `TauriMlsService`) ask this one predicate and hand the frame here BEFORE the MLS inbound gate:
 * a presence dot decides nothing an MLS state depends on, so it is never held behind the restore.
 */
const PUSH_FRAMES = [
  'gateway.hello',
  'presence.snapshot',
  'presence.edge',
  'presence.own.snapshot',
  'presence.own.edge',
] as const;

/** Whether `type` is a presence push frame (or the hello that announces them). */
export function isPresencePushFrame(type: string): boolean {
  return (PUSH_FRAMES as readonly string[]).includes(type);
}

/**
 * Applies one presence push frame. `send` writes to THIS socket; a hello that names the capability
 * attaches it as the store's port, so a later socket's hello replaces it (and a socket that closed
 * is detected by its refused send).
 */
export function handlePresencePushFrame(
  msg: Record<string, unknown>,
  send: (frame: string) => boolean | Promise<boolean>
): void {
  const type = typeof msg.type === 'string' ? msg.type : '';
  const sink = presenceSink();
  if (!sink) return;
  if (type === 'gateway.hello') {
    const caps = Array.isArray(msg.capabilities) ? msg.capabilities : [];
    if (!caps.includes(PRESENCE_PUSH_CAPABILITY)) {
      Log.d('presence', 'gateway hello without the presence push capability - polling');
      detachPresencePush('the hello did not name the capability');
      return;
    }
    sink.attach({ send });
    return;
  }
  if (type === 'presence.snapshot') {
    const users = msg.users;
    const asked = msg.asked;
    if (typeof msg.ok !== 'boolean' || typeof users !== 'object' || users === null) {
      console.warn('[presence] a malformed snapshot was ignored');
      return;
    }
    sink.applySnapshot({
      ok: msg.ok,
      asked: Array.isArray(asked) ? asked.filter((v): v is string => typeof v === 'string') : [],
      users: users as Record<string, boolean>,
    });
    return;
  }
  if (type === 'presence.edge') {
    if (typeof msg.userId !== 'string' || typeof msg.online !== 'boolean') {
      console.warn('[presence] a malformed edge was ignored');
      return;
    }
    sink.applyEdge(msg.userId, msg.online, typeof msg.at === 'number' ? msg.at : undefined);
    return;
  }
  if (type === 'presence.own.snapshot') {
    if (typeof msg.ok !== 'boolean' || !Array.isArray(msg.devices)) {
      console.warn('[presence] a malformed own-device snapshot was ignored');
      return;
    }
    sink.applyOwnSnapshot({
      ok: msg.ok,
      devices: msg.devices.filter((v): v is string => typeof v === 'string'),
    });
    return;
  }
  if (type === 'presence.own.edge') {
    if (typeof msg.deviceId !== 'string' || typeof msg.online !== 'boolean') {
      console.warn('[presence] a malformed own-device edge was ignored');
      return;
    }
    sink.applyOwnEdge(msg.deviceId, msg.online);
    return;
  }
  // The frame type comes off the wire, so it is never echoed into the log: its length is enough to
  // tell an unknown server frame from an empty one.
  console.warn('[presence] an unhandled push frame type was ignored', {
    typeLength: typeof type === 'string' ? type.length : -1,
  });
}
