/**
 * What the browser-wide MLS worker links in place of `$lib/stores/auth` (`workerStandIns.js`).
 *
 * The real auth store is the PAGE's session machine: toasts, SvelteKit navigation, the sign-out
 * choreography. `WebMlsService` reaches it for a token and for one error class, and a worker cannot
 * load it (`workerScope.test.ts` fails the bundle on `$app/navigation`). The design is that a tab
 * hands its fresh access token to the worker over the port, memory to memory, and the worker joins
 * the cross-realm refresh (docs/wiki/frontend/mls-shared-worker.md, "the auth reach the worker
 * without storage") - slice 3, pull request 3, with the socket. Until then the worker has NO token
 * and says so loudly: a call that needs one fails with {@link MlsHostNoTokenError}, never silently.
 */

/** The worker was asked for a token it does not hold yet. Accused at `error` by its caller. */
export class MlsHostNoTokenError extends Error {
  constructor(what: string) {
    super(`the MLS worker holds no access token (${what}): the tab hands it over, not built yet`);
    this.name = 'MlsHostNoTokenError';
  }
}

/** The page's `getToken`, as the worker has it: no token until a tab hands one over. */
export async function getToken(): Promise<string> {
  console.error('[MLS-HOST] ERROR the worker was asked for an access token and holds none');
  throw new MlsHostNoTokenError('getToken');
}

/** The page's `refresh`, as the worker has it: the refresh joins the tab's, not built yet. */
export async function refresh(_fetchImpl?: typeof fetch, _why?: string): Promise<string> {
  console.error('[MLS-HOST] ERROR the worker was asked to refresh the session and cannot yet');
  throw new MlsHostNoTokenError('refresh');
}

/** The same classes the page throws (`authErrors.ts`), so an `instanceof` in the service links. */
export {
  SessionExpiredError,
  SessionEndedByDeviceRevocationError,
  SignOutInProgressError,
} from '$lib/stores/authErrors';
export { RefreshFailedError, TransientAnswerError } from '$lib/utils/transportFailure';

/**
 * The page's sign-out counter, which a long operation snapshots to notice a sign-out under it. The
 * worker has no sign-out of its own: a sign-out is the TAB's event, and it reaches the worker as the
 * service's `destroy` (pull requests 3 and 4), so the counter never moves here.
 */
export function signOutGeneration(): number {
  return 0;
}
