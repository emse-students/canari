import { Injectable, Logger } from '@nestjs/common';
import { authentikRequest } from '../platform/authentik-api';

/** What MiConnect answered about one account's address - a TYPE, classified where it is read. */
export type SchoolMailLookup =
  | { kind: 'found'; email: string }
  /** MiConnect knows no such account (deleted), or it carries no address. */
  | { kind: 'not_found' }
  /** No answer, or an answer that is not the one asked for: nothing is known, retried next run. */
  | { kind: 'failed'; reason: string }
  /** The token or the URL is missing on this estate: nothing was asked. */
  | { kind: 'not_configured' };

/** The part of authentik's user answer this read uses. */
interface ListedUser {
  uuid?: string;
  email?: string;
}

/**
 * Asks MiConnect (authentik) for the address of ONE account, read-only, for the school-mail digest
 * backfill (`school-mail-backfill.service.ts`, mail-client D13). It uses the handoff reader's token
 * (`MICONNECT_READER_TOKEN`, `view_user` among its read-only grants, production only): the same
 * service account the sign-in handoff already asks, so no new secret.
 *
 * THE ADDRESS NEVER LEAVES THE CALLER'S STACK FRAME: this client returns it, the service digests it
 * and drops it. Nothing here logs an address; a failure names the status or the cause only.
 */
@Injectable()
export class SchoolMailLookupClient {
  private readonly logger = new Logger(SchoolMailLookupClient.name);

  /** The base URL and token, or null on an estate that holds neither. Read at call time. */
  config(): { baseUrl: string; token: string } | null {
    const baseUrl = (process.env.AUTHENTIK_BASE_URL ?? '').replace(/\/+$/, '');
    const token = process.env.MICONNECT_READER_TOKEN?.trim() ?? '';
    return baseUrl && token ? { baseUrl, token } : null;
  }

  /** The address of the MiConnect account with this uuid. Never throws. */
  async addressOf(uuid: string): Promise<SchoolMailLookup> {
    const cfg = this.config();
    if (!cfg) return { kind: 'not_configured' };
    const url = `${cfg.baseUrl}/api/v3/core/users/?uuid=${encodeURIComponent(uuid)}&include_groups=false`;
    const answer = await authentikRequest<{ results?: ListedUser[] }>('GET', url, cfg.token);
    if (answer.kind === 'transport') {
      this.logger.warn(`[MAIL_BACKFILL] ${uuid.slice(0, 8)}: no answer from MiConnect`);
      return { kind: 'failed', reason: 'transport' };
    }
    if (answer.kind === 'status') {
      this.logger.warn(`[MAIL_BACKFILL] ${uuid.slice(0, 8)}: MiConnect answered ${answer.status}`);
      return { kind: 'failed', reason: `status ${answer.status}` };
    }
    const results = answer.body.results ?? [];
    if (results.length === 0) return { kind: 'not_found' };
    // A filter MiConnect ignored would answer another person: never act on an account not asked for.
    if (results.length !== 1 || results[0].uuid !== uuid) {
      this.logger.error(
        `[MAIL_BACKFILL] ${uuid.slice(0, 8)}: MiConnect answered ${results.length} user(s), not exactly this one`
      );
      return { kind: 'failed', reason: 'unexpected answer' };
    }
    const email = results[0].email;
    return typeof email === 'string' && email.trim()
      ? { kind: 'found', email }
      : { kind: 'not_found' };
  }
}
