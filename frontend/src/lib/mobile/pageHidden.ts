/**
 * The type of the rejection the Android bridge shim gives a request still pending when its document
 * hides (`assets/canari-bridges.js`, `pagehide`): `pageHidden === true`. A request that fails because
 * the page is going away is NOT a failed request: the shell may still hold the state it was asked for,
 * and the NEXT document must be the one to act. Classified at the throw, as a field, never by message.
 */
export function isPageHiddenError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { pageHidden?: unknown }).pageHidden === true
  );
}
