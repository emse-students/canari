import { Injectable, Logger } from '@nestjs/common';
import { authentikRequest } from '../platform/authentik-api';

/** The slug of the CAS source, whose connection says an account was created from the school CAS. */
export const CAS_SOURCE_SLUG = 'cas-emse';
/** The slug of the Alumni source: a connection of it is the `alumni_linked` claim (D44). */
export const ALUMNI_SOURCE_SLUG = 'alumni';

/** One MiConnect account as the profile sync reads it: the raw facts the sign-in claims are built from. */
export interface MiconnectAccount {
  uuid: string;
  pk: number;
  username: string;
  /** authentik's `name`: the display name the `name` claim carries. */
  name: string;
  /** The account's `email`. NEVER stored or logged: the caller digests it and drops it. */
  email: string;
  /** `attributes` - `profile` holds the campus, cursus, posts and the explicit names. */
  attributes: Record<string, unknown>;
  /** Whether an Alumni source connection exists. */
  alumniLinked: boolean;
  /** The identifier of the account's CAS connection, or null when it has none. */
  casIdentifier: string | null;
}

/** What MiConnect answered about one account - a TYPE, classified where it is read. */
export type MiconnectAccountRead =
  | { kind: 'found'; account: MiconnectAccount }
  /** MiConnect knows no account with this uuid (deleted, or never this one). */
  | { kind: 'not_found' }
  /**
   * No usable answer: nothing is known, retried next run. `cause` is what the run decides on:
   * `transport` (network, 401/403/429, 5xx) means the token or MiConnect is down and counts toward
   * the run's abort; `answer` is a deterministic answer about THIS account (an unexpected shape, a
   * 404 on a connection list) that is counted and skipped, so a few bad accounts never starve the rest.
   */
  | { kind: 'failed'; reason: string; cause: 'transport' | 'answer' }
  /** The token or the URL is missing on this estate: nothing was asked. */
  | { kind: 'not_configured' };

/** Whether a non-ok authentik answer says the service is unreachable or refusing (the run's abort) or just no for this account. */
function causeOf(answer: { kind: string; status?: number }): 'transport' | 'answer' {
  if (answer.kind !== 'status') return 'transport';
  const status = answer.status ?? 0;
  return status === 401 || status === 403 || status === 429 || status >= 500
    ? 'transport'
    : 'answer';
}

interface ListedUser {
  uuid?: string;
  pk?: number;
  username?: string;
  name?: string;
  email?: string;
  attributes?: Record<string, unknown>;
}

interface Connections {
  pagination?: { count?: number };
  results?: { identifier?: string }[];
}

/**
 * Reads ONE account from MiConnect (authentik), read-only, for the profile sync
 * (`miconnect-profile-sync.service.ts`). It uses the handoff reader's token
 * (`MICONNECT_READER_TOKEN`: `view_user` and `view_usersourceconnection`, no write grant,
 * production only) - the same service account the sign-in handoff already asks, so no new secret.
 *
 * THE ADDRESS NEVER LEAVES THE CALLER'S STACK FRAME: it is returned, digested and dropped. Nothing
 * here logs an address or a name; a failure names the status or the cause only.
 */
@Injectable()
export class MiconnectAccountClient {
  private readonly logger = new Logger(MiconnectAccountClient.name);

  /** The base URL and token, or null on an estate that holds neither. Read at call time. */
  config(): { baseUrl: string; token: string } | null {
    const baseUrl = (process.env.AUTHENTIK_BASE_URL ?? '').replace(/\/+$/, '');
    const token = process.env.MICONNECT_READER_TOKEN?.trim() ?? '';
    return baseUrl && token ? { baseUrl, token } : null;
  }

  /** The MiConnect account with this uuid. Never throws. */
  async read(uuid: string): Promise<MiconnectAccountRead> {
    const cfg = this.config();
    if (!cfg) return { kind: 'not_configured' };
    const who = uuid.slice(0, 8);
    const user = await authentikRequest<{ results?: ListedUser[] }>(
      'GET',
      `${cfg.baseUrl}/api/v3/core/users/?uuid=${encodeURIComponent(uuid)}&include_groups=false`,
      cfg.token
    );
    if (user.kind !== 'ok') {
      this.logger.warn(
        `[MICONNECT_SYNC] ${who}: user read ${user.kind === 'status' ? `answered ${user.status}` : 'got no answer'}`
      );
      return {
        kind: 'failed',
        reason: user.kind === 'status' ? `status ${user.status}` : 'transport',
        cause: causeOf(user),
      };
    }
    const results = user.body.results ?? [];
    if (results.length === 0) return { kind: 'not_found' };
    const found = results[0];
    // A filter MiConnect ignored would answer another person: never act on an account not asked for.
    if (
      results.length !== 1 ||
      found.uuid !== uuid ||
      typeof found.pk !== 'number' ||
      typeof found.username !== 'string'
    ) {
      this.logger.error(
        `[MICONNECT_SYNC] ${who}: MiConnect answered ${results.length} user(s), not exactly this one`
      );
      return { kind: 'failed', reason: 'unexpected answer', cause: 'answer' };
    }
    let connectionsCause: 'transport' | 'answer' = 'answer';
    const connections = async (slug: string): Promise<Connections | null> => {
      const answer = await authentikRequest<Connections>(
        'GET',
        `${cfg.baseUrl}/api/v3/sources/user_connections/all/?user=${found.pk}&source__slug=${slug}`,
        cfg.token
      );
      if (answer.kind !== 'ok') {
        this.logger.warn(
          `[MICONNECT_SYNC] ${who}: ${slug} connections ${answer.kind === 'status' ? `answered ${answer.status}` : 'got no answer'}`
        );
        if (causeOf(answer) === 'transport') connectionsCause = 'transport';
        return null;
      }
      return answer.body;
    };
    const [cas, alumni] = [
      await connections(CAS_SOURCE_SLUG),
      await connections(ALUMNI_SOURCE_SLUG),
    ];
    // Without the count a missing grant reads as "not linked" (the sign-in's own rule): refused.
    if (!cas || !alumni || typeof alumni.pagination?.count !== 'number') {
      this.logger.error(`[MICONNECT_SYNC] ${who}: the source connections answer is unusable`);
      return { kind: 'failed', reason: 'connections', cause: connectionsCause };
    }
    const casIdentifier = cas.results?.[0]?.identifier;
    return {
      kind: 'found',
      account: {
        uuid,
        pk: found.pk,
        username: found.username,
        name: typeof found.name === 'string' ? found.name : '',
        email: typeof found.email === 'string' ? found.email : '',
        attributes: found.attributes ?? {},
        alumniLinked: alumni.pagination.count > 0,
        casIdentifier: typeof casIdentifier === 'string' ? casIdentifier : null,
      },
    };
  }
}
