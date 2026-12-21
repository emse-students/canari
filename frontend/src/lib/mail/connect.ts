import { getToken } from '$lib/stores/auth';
import { isTauriRuntime } from '$lib/utils/tauriRuntime';
import { Log } from '$lib/utils/Log';
import { mailRelayUrl, newSocketTag, relayTransport, type RelayPurpose } from './relayTransport';
import { tauriSocketTransport } from './tauriSocketTransport';
import { connectTls, loadMailTlsEngine } from './tlsConnection';
import type { StreamOpener } from './soapClient';
import { MailTransportError, type TransportOpener } from './transport';

/**
 * The transport of this platform (D4): the native socket in a Tauri app, the relay on the web.
 * `apiBase` is the estate's API origin; `opts.token` reads the access token each relay socket
 * carries (default: the session's own, refreshed when it is about to lapse); `opts.purpose` is
 * `watch` for the new-mail watcher's connections, so the relay can keep its screens' places from
 * them (the native socket dials the mailbox itself and has no relay to tell).
 *
 * **THE TOKEN IS ASKED AT EVERY OPEN, NEVER LEFT TO THE COOKIE (2026-12-19).** The relay refuses an
 * upgrade with no valid ACCESS token (401, before the upgrade: a browser reads it as a bare 1006, so
 * `could not open ... (close code 1006)` and `unreachable`). The `canari_ws_token` cookie is written
 * only when the session refreshes, and a mail-only tab refreshes nothing: its watcher retried
 * against a lapsed cookie, at the ladder's 5 minute cap, for as long as nothing else refreshed it.
 * The chat socket never had this: it carries a fresh token in its query. So does this one.
 */
export function platformTransport(
  apiBase: string,
  opts: { token?: () => Promise<string>; purpose?: RelayPurpose } = {}
): TransportOpener {
  const purpose = opts.purpose ?? 'screen';
  if (isTauriRuntime()) {
    Log.d('MAIL', `transport: the native socket (${purpose})`);
    return tauriSocketTransport();
  }
  const readToken = opts.token ?? getToken;
  return async (handlers) => {
    let token: string;
    try {
      token = await readToken();
    } catch (err) {
      // No access token to present: the socket was never opened, so nothing left (`not_sent`).
      Log.w('MAIL-RELAY', `no access token for the relay (${(err as Error)?.name ?? typeof err})`);
      throw new MailTransportError('unreachable', 'no access token for the relay');
    }
    const cid = newSocketTag();
    const { url, redacted } = mailRelayUrl(apiBase, token, purpose, cid);
    Log.d('MAIL', `transport: the relay at ${redacted} (${purpose})`);
    return relayTransport(url, redacted, undefined, cid)(handlers);
  };
}

/** Opens TLS connections to the mailbox over `transport`, loading the TLS WASM on first use. */
export function mailStreamOpener(transport: TransportOpener): StreamOpener {
  return async (signal) => connectTls(transport, await loadMailTlsEngine(), signal);
}
