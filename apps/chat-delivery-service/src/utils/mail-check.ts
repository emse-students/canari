import type { Logger } from '@nestjs/common';
import type { Message } from 'firebase-admin/messaging';
import type { EntityManager } from 'typeorm';

/**
 * THE iPHONE'S PERIODIC MAIL CHECK - iOS path A (owner, 2026-11-29; docs/wiki/mail-client-transport.md,
 * "As built - lot 4c"; decision in docs/wiki/decisions/owner-decisions-of-2026-11-29.md).
 *
 * iOS freezes a backgrounded app, so it cannot hold the school mailbox's wait open as Android does
 * (lot 4b). Every {@link MAIL_CHECK_PERIOD_SECONDS}, this server sends each subscribed iPhone ONE
 * SILENT push that carries nothing but its type; the woken app checks the mailbox ITSELF, with the
 * password sealed on the phone (D6), and notifies what is new. The server learns no address, no
 * mail, no count - only that a device asked to be woken (charter principle 1).
 *
 * WHY A CLOCK IS ALLOWED HERE. "Idempotence comes from durable state, termination from a proof - never
 * from a clock" governs a clock that stands in for a FACT (a timeout guessing that a peer is gone). This
 * one decides nothing about mail: no mail is lost or doubled by it, because what is new is still the
 * device's durable cursor (`mailWatchCursor.ts`) and "has anything changed" is still the mailbox's
 * answer. The cadence IS the product - how often an iPhone may look, the latency the owner accepted
 * for path A until path B (the notification-filtering entitlement) replaces it. What IS state is
 * kept durable: the round a replica claimed ({@link claimMailCheckRound}) and the subscription
 * (`push_token."mailCheck"`).
 */

/** How often a subscribed iPhone is woken: ten minutes (owner, 2026-11-29). */
export const MAIL_CHECK_PERIOD_SECONDS = 600;

/**
 * How often each replica asks whether a new round is due. A tick is ONE cheap statement; the round
 * itself is the database clock's ({@link claimMailCheckRound}), so this only bounds how late in its
 * period a round starts (at most one tick) - never how often one is sent.
 */
export const MAIL_CHECK_TICK_MS = 60_000;

/**
 * How many iPhones one FCM call carries - `sendEach`'s own ceiling. One request per device would
 * make a round of a few hundred phones outlast its tick; a batch keeps a round to a few calls.
 */
export const MAIL_CHECK_SEND_CHUNK = 500;

/** The one field the push carries: `CanariHandleBackgroundFrame`'s allowlist reads it (`canari_push.mm`). */
export const MAIL_CHECK_TYPE = 'mail_check';

/**
 * The `apns-collapse-id`: one pending mail check per device. APNs keeps only the newest push of an
 * id for an offline iPhone, so a phone that comes back after an hour is woken once, not six times.
 */
export const MAIL_CHECK_COLLAPSE_ID = 'canari-mail-check';

/**
 * Claims the current round for this process, or answers `null` when it is already claimed.
 *
 * ONE statement, a compare-and-set on the single `mail_check_round` row: it writes the round only if
 * the stored one is LOWER. Two replicas ticking in the same round - a deploy's overlap - both run it;
 * the row lock serialises them and the second finds the round already written, so it sends nothing.
 * A process restarted inside a round finds it written too. The round is computed from the DATABASE's
 * clock, the one every replica shares, never from a replica's own. Upserts, so a schema built from the
 * entities (no seed row) claims too.
 *
 * @returns the round claimed, or `null` when another claim (or an earlier one of this process) has it.
 */
export async function claimMailCheckRound(manager: EntityManager): Promise<number | null> {
  const rows: { round?: string | number }[] = await manager.query(
    `INSERT INTO mail_check_round (id, round)
       VALUES (1, floor(extract(epoch FROM now()) / $1)::bigint)
     ON CONFLICT (id) DO UPDATE SET round = EXCLUDED.round
       WHERE mail_check_round.round < EXCLUDED.round
     RETURNING round`,
    [MAIL_CHECK_PERIOD_SECONDS]
  );
  if (rows.length === 0 || rows[0]?.round === undefined) return null;
  return Number(rows[0].round);
}

/** The mail tab's server switch, `platform_config.mail_mode` - core-service's `MailMode`. */
export type MailMode = 'off' | 'on';

/** The two values, the same list as core-service's `MAIL_MODES`. */
export const MAIL_MODES: readonly MailMode[] = ['off', 'on'];

/** Whether the missing-row accusation was already said by this process. */
let missingRowAccused = false;

/**
 * Reads `platform_config.mail_mode` - owned by core-service (migration 033, `/admin/platform`) and read
 * here straight out of the shared database, as `push-mode.ts` reads `push_mode`. The kill switch of
 * the whole mail feature therefore reaches this push too: with the mail off, no iPhone is woken.
 *
 * A missing row reads `off` (the column's default), accused once per process; an unknown value throws
 * - a switch is never guessed.
 */
export async function readMailMode(manager: EntityManager, logger: Logger): Promise<MailMode> {
  const rows: { mail_mode?: unknown }[] = await manager.query(
    `SELECT mail_mode FROM platform_config WHERE id = 1 LIMIT 1`
  );
  if (rows.length === 0) {
    if (!missingRowAccused) {
      missingRowAccused = true;
      logger.error(
        '[MAIL_CHECK] platform_config row 1 is MISSING - mail_mode read as off, the value the row is created with ' +
          '(has core-service booted against this database?); said once per process'
      );
    }
    return 'off';
  }
  const value = rows[0]?.mail_mode;
  if (typeof value === 'string' && (MAIL_MODES as readonly string[]).includes(value)) {
    return value as MailMode;
  }
  throw new Error(`platform_config.mail_mode holds an unknown value: ${String(value)}`);
}

/** One subscribed iPhone: its registration row, and the token the push goes to. */
export interface MailCheckDestination {
  id: string;
  userId: string;
  deviceId: string;
  token: string;
  platform: 'ios';
}

/** Every iPhone that asked for the mail check (migration 061's partial index serves it). */
export async function findMailCheckDestinations(
  manager: EntityManager
): Promise<MailCheckDestination[]> {
  return (await manager.query(
    `SELECT id, "userId", "deviceId", token, platform FROM push_token
      WHERE "mailCheck" AND platform = 'ios'
      ORDER BY "userId", "deviceId"`
  )) as MailCheckDestination[];
}

/**
 * The FCM message of one mail check: a SILENT APNs push and nothing else - `content-available: 1`,
 * `apns-push-type: background`, priority 5 (the only priority Apple allows a background push), the
 * collapse id, and an expiry at the next round (a check delivered after the next one is due is that
 * next one's job). Its only field is `type`: it names no account, no mailbox, no count.
 *
 * @param token - The device's registration token.
 * @param nowSeconds - Epoch seconds now, for the expiry.
 */
export function buildMailCheckMessage(token: string, nowSeconds: number): Message {
  return {
    token,
    apns: {
      headers: {
        'apns-push-type': 'background',
        'apns-priority': '5',
        'apns-collapse-id': MAIL_CHECK_COLLAPSE_ID,
        'apns-expiration': String(Math.floor(nowSeconds) + MAIL_CHECK_PERIOD_SECONDS),
      },
      payload: { aps: { 'content-available': 1 }, type: MAIL_CHECK_TYPE },
    },
  };
}
