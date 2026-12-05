import { isTransportFailure } from '$lib/utils/transportFailure';
import { isSessionEnded } from '$lib/utils/tokenVerdict';

/**
 * Says why the posts page could not read its media access token, at the level that fits the cause:
 * no link and a session that ended are OUTCOMES already reported elsewhere (one `log` line each),
 * anything else is a defect and accuses at `error`. Classified from the error's type and carried
 * verdict, never its message.
 */
export function reportTokenReadFailure(e: unknown): void {
  if (isTransportFailure(e)) {
    console.log('[POSTS] no access token without the server - post media wait for the link');
    return;
  }
  if (isSessionEnded(e)) {
    console.log('[POSTS] the session ended - post media wait for the next sign-in');
    return;
  }
  console.error('[POSTS] the access token could not be read', e);
}
