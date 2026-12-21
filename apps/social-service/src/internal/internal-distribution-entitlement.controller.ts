import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Logger,
  Post,
} from '@nestjs/common';
import { ChannelService } from '../channels/channel.service';
import { assertInternalSecret } from './internal-secret.util';
import { internalAreaRefusal } from '../common/internal-refusal-codes';

interface EntitlementBody {
  /** Which kind of scope owns the key-distribution group: a community, or a private salon. */
  kind: 'workspace' | 'channel';
  /** The workspace or channel id - `dm_groups.distributionWorkspaceId` / `distributionChannelId`. */
  scopeId: string;
  /** The authenticated committer chat-delivery is about to accept. */
  userId: string;
}

/**
 * "May this person join this key-distribution group" - asked by chat-delivery's commit gate before
 * it accepts an external commit to a community's or a private salon's group (WP-KEYGROUP-JOIN-GATE).
 *
 * chat-delivery cannot answer it: the roster of a key group is `channel_workspace_members` and
 * `allowedUsers`, both owned here. The answer is a boolean, never a refusal, because "not entitled"
 * is a fact the caller acts on - only a malformed question or a wrong secret is an error.
 */
@Controller('internal/distribution-groups')
export class InternalDistributionEntitlementController {
  private readonly logger = new Logger(InternalDistributionEntitlementController.name);

  /** The last verdict per (scope, person), bounded: only used to tell a change from a repeat. */
  private readonly lastVerdict = new Map<string, boolean>();

  constructor(private readonly channels: ChannelService) {}

  @Post('entitlement')
  @HttpCode(200)
  async entitlement(
    @Headers('x-internal-secret') secret: string | undefined,
    @Body() body: EntitlementBody
  ): Promise<{ entitled: boolean }> {
    assertInternalSecret(secret);
    const kind = body?.kind;
    const scopeId = String(body?.scopeId ?? '').trim();
    const userId = String(body?.userId ?? '')
      .trim()
      .toLowerCase();
    if ((kind !== 'workspace' && kind !== 'channel') || !scopeId || !userId) {
      this.logger.warn(`[DISTRIBUTION_GROUP] entitlement refused: malformed body kind=${kind}`);
      throw new BadRequestException(internalAreaRefusal('ENTITLEMENT_SCOPE_REQUIRED'));
    }
    const verdict = await this.channels.distributionGroupEntitlement(kind, scopeId, userId);
    const entitled = verdict.entitled;
    // LOGGED WHEN THE DECISION CHANGES, NOT PER READ: chat-delivery asks on every commit it
    // validates, so the same verdict for the same person and scope came 22 times in 70 s and said
    // nothing after the first. The first evaluation and a flip speak; a flip to false names its cause.
    const key = `${kind}:${scopeId}:${userId}`;
    const previous = this.lastVerdict.get(key);
    if (previous !== entitled) {
      this.lastVerdict.delete(key);
      this.lastVerdict.set(key, entitled);
      if (this.lastVerdict.size > VERDICT_MEMORY) {
        this.lastVerdict.delete(this.lastVerdict.keys().next().value as string);
      }
      this.logger.log(
        `[DISTRIBUTION_GROUP] entitlement ${kind}=${scopeId} user=${userId.slice(0, 8)} entitled=${entitled}` +
          (previous === undefined ? ' (first evaluation)' : ` (was ${previous})`) +
          ('cause' in verdict ? ` - ${verdict.cause}` : '')
      );
    }
    return { entitled };
  }

  /**
   * "How did departure N end" - asked by chat-delivery's hourly drain for a key-group departure
   * whose second eviction never arrived. The answer is final: a departure not yet recorded is
   * decided `cancelled` here, and its roster write can then no longer commit
   * ({@link ChannelService.decideDistributionDeparture}). The entitlement above cannot answer this,
   * since it says `true` both before a departure commits and after a rejoin.
   */
  @Post('departure-outcome')
  @HttpCode(200)
  async departureOutcome(
    @Headers('x-internal-secret') secret: string | undefined,
    @Body() body: { groupId?: unknown; userId?: unknown; departure?: unknown }
  ): Promise<{ outcome: 'departed' | 'cancelled' }> {
    assertInternalSecret(secret);
    const groupId = String(body?.groupId ?? '').trim();
    // Exactly as the departure recorded it: chat-delivery names the person by the id this service
    // evicted, so no normalisation may make the two spellings differ.
    const userId = String(body?.userId ?? '');
    const departure = body?.departure;
    if (
      !UUID.test(groupId) ||
      !userId ||
      typeof departure !== 'number' ||
      !Number.isInteger(departure) ||
      departure < 1
    ) {
      this.logger.warn(`[DISTRIBUTION_GROUP] departure outcome refused: malformed body`);
      throw new BadRequestException(internalAreaRefusal('ENTITLEMENT_DEPARTURE_REQUIRED'));
    }
    return { outcome: await this.channels.decideDistributionDeparture(groupId, userId, departure) };
  }
}

/** Distinct (scope, person) pairs remembered; the oldest is forgotten, and speaks once more. */
const VERDICT_MEMORY = 5000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
