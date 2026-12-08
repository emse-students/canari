/**
 * A LEAF MODULE ON PURPOSE: it imports nothing. `appVersion.ts` imports (through `openExternal` ->
 * `checkLinkSafety` -> `apiFetch` -> `auth`) the store `appVersionCheck.svelte.ts`, which reads the
 * stored hint (`mailModeHint.ts`) at import. When `appVersion.ts` was the first module loaded, the
 * hint reader ran BEFORE `appVersion.ts` had evaluated its body, so `MAIL_MODES` was still
 * `undefined` there and every launch logged "the stored mail-mode hint is unreadable" (and the hint
 * never served an offline start). Both import this file instead; `appVersion.ts` re-exports it.
 */

/**
 * The server's switch for the Mail tab (`platform_config.mail_mode`, published by `/api/version` as
 * `mail.mode`): `off` - the tab is hidden; `on` - it is shown to eligible accounts (an address on
 * etu.emse.fr or emse.fr). A DISPLAY switch only: the web relay is gated by chat-gateway's own
 * `MAIL_RELAY_ENABLED`, not by this.
 */
export type MailMode = 'off' | 'on';

/**
 * Every value of {@link MailMode}. Copies of these two strings exist (the SQL CHECK, core's entity,
 * this, the admin page through this) and `mailModesAgree.test.ts` fails the day one drifts.
 */
export const MAIL_MODES: readonly MailMode[] = ['off', 'on'];
