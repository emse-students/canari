/**
 * THE SOCKET CREDENTIAL `/api/auth/verify` READS FOR THE SUSPENSION, AND FOR NOTHING ELSE.
 *
 * A WebSocket upgrade carries no `Authorization` header: a browser sends the `canari_ws_token` cookie
 * and a native socket the access token in the `?token=` query (`chat-gateway`'s `socket_token`). nginx
 * runs `auth_request` on those locations too, so `verify` is the one choke point where an account
 * suspended after its token was minted can be refused at the upgrade - but only if it can read the
 * credential the upgrade carries. It reads it here, for ONE purpose: finding whose token this is, to
 * answer the suspension refusal. It never identifies the caller from it (the gateway and the call
 * service decode the token themselves), so no new door opens.
 */

/** The upgrade paths that carry the access token as a socket credential (nginx `location`s). */
export const SOCKET_PATH_PREFIXES = ['/api/ws', '/api/call', '/api/mail/relay'] as const;

/** Whether `path` (no query) is one of the socket upgrade paths. */
export function isSocketPath(path: string): boolean {
  return SOCKET_PATH_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}?`)
  );
}

/**
 * The credential of a socket upgrade: the `canari_ws_token` cookie, else the `token` query parameter
 * of the ORIGINAL request URI (nginx hands it on as `X-Original-URI`). `null` for any other path -
 * an ordinary API request is read from its `Authorization` header only - and for an upgrade
 * carrying neither.
 */
export function socketCredentialOf(
  cookies: Record<string, string> | undefined,
  originalUri: string | undefined
): string | null {
  if (!originalUri) return null;
  const queryAt = originalUri.indexOf('?');
  const path = queryAt === -1 ? originalUri : originalUri.slice(0, queryAt);
  if (!isSocketPath(path)) return null;
  const cookie = cookies?.['canari_ws_token'];
  if (cookie) return cookie;
  if (queryAt === -1) return null;
  const token = new URLSearchParams(originalUri.slice(queryAt + 1)).get('token');
  return token || null;
}
