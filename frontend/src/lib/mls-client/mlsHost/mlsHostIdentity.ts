/**
 * Which service an in-page host stands for (`mlsHostInPage.ts`). A module of its own, importing
 * nothing, so the state keyed by a service instance can resolve its owner without pulling the host in.
 */

/** The service each in-page host forwards to, for {@link mlsHostServiceOf}. */
const servedBy = new WeakMap<object, object>();

/**
 * The object an in-page host stands for: the service it wraps, or `owner` itself when `owner` is not
 * an in-page host.
 *
 * WHY IT EXISTS: some state is keyed by the service INSTANCE and written by the service from inside
 * (as `this`), but read by a caller holding the host. `externalCommitVerdict.ts` is the one such
 * state today: `externalJoin` opens its window with `this`, and the inbound pipeline asks with the
 * host. Both sides resolve the owner here, so the host changes no answer. The inbound pipeline moves
 * into the worker with the service (pull request 3), where it holds the service itself.
 */
export function mlsHostServiceOf(owner: object): object {
  return servedBy.get(owner) ?? owner;
}

/** Records that `host` forwards to `service`. Called once per host, by `createInPageMlsHost`. */
export function recordInPageHost(host: object, service: object): void {
  servedBy.set(host, service);
}
