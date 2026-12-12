/**
 * THE MARK OF AN ANSWER WRITTEN BY OUR OWN SERVICE, for a route whose body is NOT JSON (an image).
 *
 * The client tells the gateway from the edge by the `Content-Type` (`responseOrigin`, `apiJson.ts`),
 * which proves nothing for a 200 `image/*`: an unmarked face was logged as "not proven to be the
 * API" once per face (production 1.9.1, 2026-12-08). This header is the one mechanism for such a
 * route; the client's `responseOrigin` reads it. A cross-origin client (Tauri) can read it only
 * because `main.ts` exposes it.
 */
export const API_ANSWER_HEADER = 'X-Canari-Api';

/** Marks `res` as this service's own answer. */
export function markApiAnswer(res: { setHeader(name: string, value: string): unknown }): void {
  res.setHeader(API_ANSWER_HEADER, '1');
}
