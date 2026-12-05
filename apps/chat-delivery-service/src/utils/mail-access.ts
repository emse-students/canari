import type { EntityManager } from 'typeorm';

/**
 * WHO MAY USE A MAIL ROUTE OF THIS SERVICE, READ WHERE THE ANSWER LIVES (review of #4323): the
 * Gravatar relay (`mail-gravatar.controller.ts`) serves only while the estate's Mail switch is on
 * (`platform_config.mail_mode`, core-service's column) and only to an account whose stored mail
 * CLASS admits it (`users."mailClass"`), exactly the population register C33 declares the
 * processing for. Read straight out of `auth_db`, as `calls-mode.ts` reads `calls_mode` and
 * `user-blocks.ts` reads `user_blocks`, in ONE query per request, never cached: a switch turned off
 * holds from the next request.
 */

/**
 * The classes that admit an account: the values of `libs/contracts/mail-domains.json` (held equal by
 * `mail-access.spec.ts`). NULL ("not known yet") and `none` ("can never have a school address") do not.
 */
export const MAIL_CLASSES: readonly string[] = ['student', 'staff'];

/** Whether the caller may be served, and if not, why (a log reason, never shown). */
export type MailAccess = 'open' | 'mail-off' | 'no-class';

/**
 * The caller's access as the database holds it RIGHT NOW. An absent `platform_config` row reads as
 * `mail-off` (its column's default); a failed query throws, so the request answers 500 and nothing
 * is relayed - the safe direction for a switch.
 */
export async function readMailAccess(manager: EntityManager, userId: string): Promise<MailAccess> {
  const rows: { mailMode?: unknown; mailClass?: unknown }[] = await manager.query(
    `SELECT (SELECT mail_mode FROM platform_config WHERE id = 1) AS "mailMode",
            (SELECT "mailClass" FROM users WHERE id = $1) AS "mailClass"`,
    [userId]
  );
  const row = rows[0] ?? {};
  if (row.mailMode !== 'on') return 'mail-off';
  if (typeof row.mailClass !== 'string' || !MAIL_CLASSES.includes(row.mailClass)) {
    return 'no-class';
  }
  return 'open';
}
