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
 *
 * NO PATH GATE, DELIBERATELY. nginx matches its `location`s on the NORMALISED URI while
 * `X-Original-URI` carries the RAW one: `/api//call`, `/api/%63all` and `/api/./call` all reach
 * `location /api/call` and none of them starts with `/api/call`, so a gate on the raw path is a door
 * with a trivial bypass. The credential is therefore read on EVERY request, whatever
 * `Authorization` header it carries (the socket services take the identity only from the cookie or
 * the query, so a junk header must not hide it), and the path is never parsed to decide.
 */

/**
 * The credential candidates of any request, in the order they are
 * tried: the `canari_ws_token` cookie, then the `token` and `ticket` query parameters of the ORIGINAL request URI
 * (nginx hands it on as `X-Original-URI`; the query is the substring after the first `?`, whatever
 * the path before it looks like). Empty when the request carries neither.
 */
export function socketCredentialsOf(
  cookies: Record<string, string> | undefined,
  originalUri: string | undefined
): string[] {
  const found: string[] = [];
  const cookie = cookies?.['canari_ws_token'];
  if (cookie) found.push(cookie);
  if (originalUri) {
    const queryAt = originalUri.indexOf('?');
    if (queryAt !== -1) {
      const query = new URLSearchParams(originalUri.slice(queryAt + 1));
      const token = query.get('token');
      if (token) found.push(token);
      // A single-use ticket (`socket-ticket.ts`) names the account too: read for the same refusal.
      const ticket = query.get('ticket');
      if (ticket) found.push(ticket);
    }
  }
  return found;
}
