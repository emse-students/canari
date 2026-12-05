import { isTauriRuntime } from '$lib/utils/tauriRuntime';
import { Log } from '$lib/utils/Log';
import { mailRelayUrl, relayTransport, type RelayPurpose } from './relayTransport';
import { tauriSocketTransport } from './tauriSocketTransport';
import { connectTls, loadMailTlsEngine } from './tlsConnection';
import type { StreamOpener } from './soapClient';
import type { TransportOpener } from './transport';

/**
 * The transport of this platform (D4): the native socket in a Tauri app, the relay on the web.
 * `apiBase` is the estate's API origin; `opts.token` is the access token for a relay socket that
 * cannot carry the `canari_ws_token` cookie; `opts.purpose` is `watch` for the new-mail watcher's
 * connections, so the relay can keep its screens' places from them (the native socket dials the
 * mailbox itself and has no relay to tell).
 */
export function platformTransport(
  apiBase: string,
  opts: { token?: string; purpose?: RelayPurpose } = {}
): TransportOpener {
  const purpose = opts.purpose ?? 'screen';
  if (isTauriRuntime()) {
    Log.d('MAIL', `transport: the native socket (${purpose})`);
    return tauriSocketTransport();
  }
  const { url, redacted } = mailRelayUrl(apiBase, opts.token, purpose);
  Log.d('MAIL', `transport: the relay at ${redacted} (${purpose})`);
  return relayTransport(url, redacted);
}

/** Opens TLS connections to the mailbox over `transport`, loading the TLS WASM on first use. */
export function mailStreamOpener(transport: TransportOpener): StreamOpener {
  return async (signal) => connectTls(transport, await loadMailTlsEngine(), signal);
}
