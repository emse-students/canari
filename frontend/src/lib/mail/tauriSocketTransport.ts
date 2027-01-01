import { Channel, invoke } from '@tauri-apps/api/core';
import { toBase64 } from '$lib/utils/hex';
import { Log } from '$lib/utils/Log';
import {
  MailTransportError,
  type ByteTransportHandlers,
  type TransportEnd,
  type TransportOpener,
} from './transport';

/**
 * How the native socket ended (frontend/src-tauri/src/commands/mail_socket.rs, `MailSocketEnd`),
 * a tagged type serialised by Rust.
 */
export type NativeSocketEnd =
  | { reason: 'peer_closed' }
  | { reason: 'closed_by_page' }
  | { reason: 'read_failed'; detail: string; kind?: string }
  | { reason: 'write_failed'; detail: string; kind?: string };

/**
 * The words a failed end is logged with, in clear: the reason and the OS error's class (`kind`, a
 * closed vocabulary such as `ConnectionReset`, `TimedOut`). The `detail` is prose, which the stored
 * log redacts to `[N chars]`, so it alone told nobody which failure ended the socket.
 */
export function describeNativeEnd(end: NativeSocketEnd): string {
  if (end.reason === 'read_failed' || end.reason === 'write_failed') {
    return `${end.reason} (${end.kind ?? 'no class: an older native build'})`;
  }
  return end.reason;
}

/** A native end as a {@link TransportEnd}. */
export function nativeEnd(end: NativeSocketEnd): TransportEnd {
  switch (end.reason) {
    case 'peer_closed':
      return { kind: 'peer_closed' };
    case 'closed_by_page':
      return { kind: 'closed_by_us' };
    case 'read_failed':
    case 'write_failed':
      return { kind: 'failed', detail: `${end.reason}: ${end.detail}` };
  }
}

/**
 * The most bytes one native write carries; a larger send is sliced. Equal to `MAX_WRITE_BYTES` in
 * `mail_socket.rs`, which refuses a write past it (held equal by `the_page_slices_its_sends_at_the_cap`).
 * Only an attachment's upload reaches it: a TLS record is 16 KiB.
 */
export const MAX_NATIVE_WRITE_BYTES = 1024 * 1024;

/**
 * What the ONE channel of a socket carries: the bytes read (an `ArrayBuffer`) and, last, how it
 * ended. They share a channel because Tauri orders the messages of ONE channel only: a raw payload
 * over 1 KiB reaches the page through an asynchronous fetch while a small JSON is evaluated at
 * once, so an end on a channel of its own overtook the last bytes - a wrong password's answer,
 * which the server sends right before it closes, was cut and said "check your connection".
 */
export type NativeSocketMessage = ArrayBuffer | NativeSocketEnd;

/** The calls the transport makes, a seam for its test. */
export interface NativeSocketBridge {
  open(onEvent: Channel<NativeSocketMessage>): Promise<number>;
  /** Writes at most {@link MAX_NATIVE_WRITE_BYTES} to socket `id`. */
  write(id: number, bytes: Uint8Array): Promise<void>;
  close(id: number): Promise<void>;
  /** Closes every native socket; answers how many were open. */
  closeAll(): Promise<number>;
  newChannel<T>(): Channel<T>;
}

/**
 * The Tauri commands of `mail_socket.rs`. A write's bytes are ONE base64 string argument, on every
 * platform: Android's IPC carries every invoke as JSON (never a raw body), and a JSON array of numbers
 * is what an IPC bridge makes of bytes otherwise (durable-rules, "Mobile and native").
 */
const tauriBridge: NativeSocketBridge = {
  open: (onEvent) => invoke<number>('mail_socket_open', { onEvent }),
  write: (id, bytes) => invoke<void>('mail_socket_write', { id, data: toBase64(bytes) }),
  close: (id) => invoke<void>('mail_socket_close', { id }),
  closeAll: () => invoke<number>('mail_socket_close_all'),
  newChannel: <T>() => new Channel<T>(),
};

/**
 * Per bridge, the close of the PREVIOUS document's sockets, asked once before this document's first
 * open: a reload or a navigation leaves them open natively with nobody reading them, and the native
 * side cannot tell a new document from the old one (mail_socket.rs, `mail_socket_close_all`).
 */
const previousDocumentClosed = new WeakMap<NativeSocketBridge, Promise<void>>();

function closePreviousDocument(bridge: NativeSocketBridge): Promise<void> {
  let done = previousDocumentClosed.get(bridge);
  if (!done) {
    done = bridge.closeAll().then(
      (closed) => {
        if (closed > 0) Log.d('MAIL-SOCKET', `${closed} socket(s) of a previous document closed`);
      },
      (err: unknown) => {
        // Not fatal to this open, but its cap may then be held by sockets nobody reads.
        Log.w('MAIL-SOCKET', "the previous document's sockets could not be closed", err);
      }
    );
    previousDocumentClosed.set(bridge, done);
  }
  return done;
}

/**
 * Opens the apps' transport: a TCP socket to the mailbox, opened natively. The destination is a
 * constant on the Rust side; nothing here names it.
 *
 * A native command cannot be cancelled: a connection abandoned while its open is in flight closes
 * the transport the moment the open answers (`TlsConnection.close`, the chat socket's rule,
 * durable-rules "Mobile and native").
 */
export function tauriSocketTransport(bridge: NativeSocketBridge = tauriBridge): TransportOpener {
  return async (handlers: ByteTransportHandlers) => {
    await closePreviousDocument(bridge);
    Log.d('MAIL-SOCKET', 'opening the native socket');
    let ended = false;
    const onEvent = bridge.newChannel<NativeSocketMessage>();
    onEvent.onmessage = (message) => {
      // Told apart by shape: an end is an object with a `reason`, the bytes an `ArrayBuffer`.
      if (!('reason' in message)) {
        if (!ended) handlers.onBytes(new Uint8Array(message));
        return;
      }
      if (ended) return;
      ended = true;
      const mapped = nativeEnd(message);
      if (mapped.kind === 'failed') {
        Log.w('MAIL-SOCKET', `ended: ${describeNativeEnd(message)}`, mapped);
      } else Log.d('MAIL-SOCKET', 'ended', mapped);
      handlers.onEnd(mapped);
    };
    let id: number;
    try {
      id = await bridge.open(onEvent);
    } catch (err) {
      const kind = (err as { kind?: unknown } | null)?.kind;
      Log.w('MAIL-SOCKET', `could not open (${typeof kind === 'string' ? kind : 'unknown'})`, err);
      throw new MailTransportError('unreachable', `native socket: ${String(kind ?? err)}`);
    }
    Log.d('MAIL-SOCKET', `open id=${id}`);
    /**
     * SENDS ARE SERIALISED: each waits for the one before it, so the slices of a large send are never
     * interleaved with another send's bytes - `close_notify` (`TlsConnection.close`) or the flush
     * `onCiphertext` starts can race an attachment's upload, and interleaved TLS records are a
     * corrupt stream. The tail never rejects, so one failure cannot wedge the sends after it.
     */
    let tail: Promise<void> = Promise.resolve();
    /**
     * Set when a write was refused. The refused send may have left part of its bytes on the socket,
     * so the stream is no longer one the server can read: every later send rejects as `closed`
     * without writing.
     */
    let refused = false;
    const sendInTurn = async (bytes: Uint8Array): Promise<void> => {
      if (ended) throw new MailTransportError('closed', `native socket ${id} ended`);
      if (refused) {
        Log.d('MAIL-SOCKET', `send to ${id} not written: an earlier write was refused`);
        throw new MailTransportError('closed', `native socket ${id} refused an earlier write`);
      }
      try {
        // In order, one slice at a time: the native side queues them on the socket as they come.
        for (let at = 0; at < bytes.length; at += MAX_NATIVE_WRITE_BYTES) {
          await bridge.write(id, bytes.subarray(at, at + MAX_NATIVE_WRITE_BYTES));
        }
      } catch (err) {
        refused = true;
        Log.w('MAIL-SOCKET', `write to ${id} refused`, err);
        throw new MailTransportError('closed', `native socket ${id} refused the write`);
      }
    };
    return {
      send(bytes) {
        const turn = tail.then(() => sendInTurn(bytes));
        tail = turn.catch(() => undefined);
        return turn;
      },
      close() {
        if (ended) return;
        Log.d('MAIL-SOCKET', `closing ${id}`);
        bridge.close(id).catch((err: unknown) => {
          // Already gone on the native side: its end event is on its way or arrived.
          Log.d('MAIL-SOCKET', `close of ${id} answered`, err);
        });
      },
    };
  };
}
