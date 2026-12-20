import { DEMO_NOW_MS } from './clock';
import { DEMO_USER } from './fixtures/people';
import { noteServerTime } from '$lib/utils/chat/serverClock';

/** An unsigned token the app decodes for its claims. Never accepted by anything: there is no server. */
export function demoAccessToken(): string {
  const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_');
  const exp = Math.floor(DEMO_NOW_MS / 1000) + 10 * 365 * 86400;
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: DEMO_USER.id, admin: false, exp, iat: Math.floor(DEMO_NOW_MS / 1000) })}.demo`;
}

/**
 * Marks the fictional student as the signed-in account of this browser, AND has the demo's server state
 * its time (`serverClock.ts`): a real account always has, every frame and history page carries one.
 * Without it the read mark is bounded to 0 (`serverMarkCeiling`), so opening a conversation only cleared
 * its badge in memory, and a boot restore still running derived the count again from marks that never
 * moved and put the badge back: the intermittent "chat-open did not draw" of the visual diff.
 */
export function seedDemoSession(): void {
  localStorage.setItem('canari_saved_user', DEMO_USER.id);
  localStorage.setItem('canari_user_display_name', DEMO_USER.displayName);
  localStorage.setItem('canari_global_admin', 'false');
  noteServerTime(DEMO_USER.id, DEMO_NOW_MS);
}
