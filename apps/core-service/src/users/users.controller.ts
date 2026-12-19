import {
  Controller,
  Get,
  Body,
  Patch,
  Put,
  Param,
  Headers,
  UseGuards,
  Query,
  Post,
  Delete,
  HttpCode,
  Res,
  Req,
  ForbiddenException,
  BadRequestException,
  HttpException,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { UsersService } from './users.service';
import { assertInternalSecret } from '../internal/internal-secret.util';
import { UserBlocksService } from './user-blocks.service';
import {
  AvatarService,
  AVATAR_SUBJECT_ID,
  AVATAR_VERSION,
  avatarVersionOfEtag,
} from './avatar.service';
import { ProfileEditService } from './profile-edit.service';
import { ProfileCorrectionService } from './profile-correction.service';
import { AlumniMergeService } from './alumni-merge.service';
import { PlatformService } from '../platform/platform.service';
import { AlumniDuplicateQueue } from './alumni-duplicate-queue.service';
import {
  CreateUserDto,
  UpdateUserDto,
  UpdateNotesDto,
  MoveNotesDto,
  DirectoryQueryDto,
  BlockUserDto,
  SetAdminDto,
  AdminFlagJournalQueryDto,
  AdminPeopleQueryDto,
  AdminPeopleNamesDto,
} from './dto/user.dto';
import { AuthSessionsService } from '../auth/auth-sessions.service';
import { UserIdTakenError } from './user-write';
import { userIdRuleBroken } from './user-id';
import { DELETED_ACCOUNT } from '../account-erasure/erasure-policy';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { AccountErasureService } from '../account-erasure/account-erasure.service';
import { RefusalCode, refusalBody } from '../common/refusal-codes';
import { isInReviewCohort } from '../review-cohort';
import { TAURI_WEBVIEW_ORIGINS } from '../cors-origins';
import { avatarAccessOf, type AvatarAccess } from './avatar-access';
import { RouteParams } from '../common/route-params';
import { Throttle } from '@nestjs/throttler';
import { AccountThrottlerGuard } from '../common/guards/account-throttler.guard';

/**
 * The most ids one `GET /users/batch` may carry.
 *
 * It bounds the `IN (...)` that reaches Postgres, and it is a REFUSAL rather than a silent truncation
 * - a caller that sends more gets told, instead of receiving an answer that quietly omits the rest
 * and looks exactly like a page of deleted accounts. The client chunks to this same number, which is
 * why it is stated here, where the refusal is.
 *
 * 100 covers every shape that exists, measured on production 2026-09-15: 421 accounts in all, the
 * largest association roster 27, the largest DM group 2, and a conversation list ~20. The cap is
 * therefore never reached today - it is here so that the day a screen asks for more, it asks in
 * chunks rather than handing Postgres a list nobody bounded.
 */
const MAX_PROFILE_BATCH = 100;

/**
 * The most sender addresses one `POST /users/mail-senders` names: a screen of the inbox (the list
 * pages 50 conversations at a time) in one request. A refusal above it, never a truncation. Equal to
 * `libs/contracts/mail-senders.json`, which the client's chunking is held to as well.
 */
export const MAX_MAIL_SENDERS = 50;

/**
 * An e-mail address is at most 320 characters (RFC 5321's 64 + 1 + 255): a longer one names no
 * member and is answered as such, never a refusal of the request (`libs/contracts/mail-senders.json`).
 */
export const MAX_MAIL_ADDRESS_LENGTH = 320;

/**
 * Mail-sender lookups per account per minute. An inbox opened and scrolled asks a few; the bound is
 * on what one account can make the server digest, counted per verified account (never per address:
 * a campus sits behind one NAT).
 */
export const MAIL_SENDERS_LIMIT_PER_MINUTE = 20;

/** A MiConnect uuid, as a body field names one. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Controller handling user profile CRUD, search, and avatar proxy. */
/**
 * Whether an `If-None-Match` header names `etag`. WEAK comparison (RFC 9110 8.8.3.2), because an
 * intermediary may turn a strong validator into a weak one on the way back; `*` matches anything
 * we hold. The upstream token is an opaque asset id, so only equality of the opaque part is asked.
 */
export function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const opaque = (t: string) => t.trim().replace(/^W\//, '');
  const ours = opaque(etag);
  return header.split(',').some((t) => t.trim() === '*' || opaque(t) === ours);
}

/**
 * Where an unsigned avatar request came from, as the ` via=... origin=...` tail of its `[AVATAR]`
 * line (see `UsersController.logAvatar`).
 */
function unsignedProvenance(req: Request): string {
  const via = req.headers['x-real-ip'] ? 'nginx' : 'direct';
  const origin = req.headers.origin;
  const originClass = !origin
    ? 'none'
    : (TAURI_WEBVIEW_ORIGINS as readonly string[]).includes(origin)
      ? 'native'
      : 'web';
  return ` via=${via} origin=${originClass}`;
}

/** The outcome word of an `[AVATAR]` line - the vocabulary `grep AVATAR` reads. */
type AvatarLogOutcome =
  | 'served'
  | 'not-modified'
  | 'absent'
  | 'unavailable'
  | 'known-down'
  | 'disabled'
  | 'rejected'
  | 'refused';

@RouteParams({
  id: 'opaque',
  otherUserId: 'opaque',
  blockedId: 'opaque',
  requestId: 'uuid',
  duplicateUuid: 'uuid',
})
@Controller('users')
export class UsersController {
  private readonly logger = new Logger(UsersController.name);

  /**
   * The single `[AVATAR]` line of an avatar request: outcome, status, duration, the target id
   * TRUNCATED to 8 characters (never the full id, the image or the token), and who asked
   * (`access=internal|signed|unsigned|refused`, with the refusal's `reason`). `served`/`absent` log
   * at info, every failure at warn, so `grep AVATAR | grep -v outcome=served` finds a failed fetch.
   *
   * PHASE 1 OF THE SIGNED AVATAR URL: a request carrying no token is ANSWERED, and its line says
   * `access=unsigned` - its rate against every `[AVATAR]` line is the population of builds (or
   * callers) that do not send one yet. Phase 2 refuses them once that rate says the old builds are
   * gone (docs/wiki/backlog.d/avatars-and-media-credentials.md). An unsigned line carries
   * what separates its causes, since it cannot tell them apart itself:
   * - `via=nginx` (nginx always writes `X-Real-IP`) is a client - an old build, or a page that
   *   builds the URL by hand; `via=direct` is a service on the Docker network that forgot its
   *   `x-internal-secret`, which no client upgrade will ever fix;
   * - `origin=native|web|none`: a cache `fetch` from the app shell, from a browser, or an `<img>`
   *   (which sends no `Origin`) - the last is a builder that bypasses the helper, or an old build.
   */
  private logAvatar(
    outcome: AvatarLogOutcome,
    status: number,
    startedAt: number,
    userId: string,
    access: AvatarAccess,
    req: Request
  ): void {
    const line =
      `[AVATAR] outcome=${outcome} status=${status} ms=${Date.now() - startedAt} ` +
      `target=${String(userId).slice(0, 8)}` +
      ` access=${access.kind}` +
      (access.kind === 'refused' ? ` reason=${access.reason}` : '') +
      (access.kind === 'unsigned' ? unsignedProvenance(req) : '');
    if (
      outcome === 'served' ||
      outcome === 'not-modified' ||
      outcome === 'absent' ||
      outcome === 'known-down'
    ) {
      this.logger.log(line);
    } else this.logger.warn(line);
  }

  constructor(
    private readonly usersService: UsersService,
    private readonly avatarService: AvatarService,
    private readonly blocksService: UserBlocksService,
    private readonly profileEdit: ProfileEditService,
    private readonly corrections: ProfileCorrectionService,
    private readonly accountErasure: AccountErasureService,
    private readonly sessions: AuthSessionsService,
    private readonly alumniMerge: AlumniMergeService,
    private readonly alumniQueue: AlumniDuplicateQueue,
    private readonly platform: PlatformService
  ) {}

  // -- Blocking -------------------------------------------------------------
  //
  // Declared before every `:id` route on purpose: Nest matches in declaration order, and
  // `me/blocks` would otherwise be swallowed by `:id/...` with `id = "me"`.

  /** The people the caller has blocked, with the names needed to unblock them. */
  @UseGuards(NginxAuthGuard)
  @Get('me/blocks')
  listBlocks(@Headers('x-user-id') userId: string) {
    return this.blocksService.listBlocks(userId);
  }

  /**
   * Blocks a person. Idempotent.
   *
   * The blocked person is never told, and no administrator is: a block is a matter between two
   * people (user decision, 2026-08-27). Somebody who wants a moderator involved files a report.
   */
  @UseGuards(NginxAuthGuard)
  @Post('me/blocks')
  blockUser(@Headers('x-user-id') userId: string, @Body() dto: BlockUserDto) {
    return this.blocksService.block(userId, dto.userId);
  }

  /**
   * The caller's own correction request: the open one, else the latest answered one, else `null`.
   * It is what the profile's "request a correction" button shows.
   */
  @UseGuards(NginxAuthGuard)
  @Get('me/profile-correction')
  async myProfileCorrection(@Headers('x-user-id') userId: string) {
    return { request: await this.corrections.latestFor(userId) };
  }

  /**
   * Asks the admins to correct the caller's profile (D10). Only an admin edits a profile, so this is
   * the one way a person gets a wrong campus, formation or name changed. One open request at a time.
   */
  @UseGuards(NginxAuthGuard)
  @Post('me/profile-correction')
  async requestProfileCorrection(
    @Headers('x-user-id') userId: string,
    @Body() body: { message?: unknown }
  ) {
    return { request: await this.corrections.create(userId, body?.message) };
  }

  /**
   * Whether a block stands between the caller and `otherUserId`, in either direction.
   *
   * IT EXISTS SO NOBODY LEARNS THIS BY FAILING. The authoritative refusals sit at the mutations -
   * adding a member to an MLS group, inviting into a private salon - and reaching one of those with
   * a conversation half built is a bad way to find out: the client would already have minted a
   * group and delivered Welcomes before the server said no. The fact is known HERE, cheaply, so the
   * two creation paths ask before they start rather than after.
   *
   * It does not say WHO blocked whom, and that is the whole answer a caller needs.
   */
  @UseGuards(NginxAuthGuard)
  @Get(':otherUserId/block-status')
  async blockStatus(
    @Headers('x-user-id') userId: string,
    @Param('otherUserId') otherUserId: string
  ) {
    return { blocked: await this.blocksService.isBlockedBetween(userId, otherUserId) };
  }

  /** Lifts a block. Only the blocker can, and this is the only surface that offers it. */
  @UseGuards(NginxAuthGuard)
  @Delete('me/blocks/:blockedId')
  unblockUser(@Headers('x-user-id') userId: string, @Param('blockedId') blockedId: string) {
    return this.blocksService.unblock(userId, blockedId);
  }

  /**
   * Search users by id or displayName for autocomplete.
   * Usage: GET /users/search?q=jol
   */
  @UseGuards(NginxAuthGuard)
  @Get('search')
  search(@Query('q') query: string, @Headers('x-user-id') currentUserId: string) {
    return this.usersService.search(query, currentUserId);
  }

  /**
   * Public profiles for a comma-separated list of ids, in ONE request.
   * Usage: `GET /users/batch?ids=<a>,<b>,<c>`
   *
   * WHY IT EXISTS: a chat reload resolved one name per conversation and issued one `GET /users/:id`
   * for each. Measured on production 2026-09-15 from the client's own console: **20 requests for 20
   * distinct ids**, 140-253 ms each (median 235). Nothing here is a new capability - every
   * one of those ids was already readable, one at a time, by the same caller under the same guard.
   *
   * DECLARED BEFORE `:id`, because Nest matches in declaration order and `batch` would otherwise
   * arrive as `id = "batch"` and 404 - which is the failure mode that looks like a missing user
   * rather than a routing mistake.
   *
   * AN UNKNOWN ID IS NEVER AN ERROR: one deleted account may not refuse the nineteen live ones
   * beside it. It is NAMED in `deleted` instead - a typed "no such account" with NO name, because the
   * name is kept nowhere once the account is erased - so the client reads an answer rather than
   * inferring one from an absence (and a 404 per mention would be a line no client code can mask).
   * An id that never existed is indistinguishable from an erased one and renders the same.
   */
  @UseGuards(NginxAuthGuard)
  @Get('batch')
  async findMany(@Query('ids') ids: string, @Headers('x-user-id') requesterId: string) {
    // `ids` is TYPED string and Express can still hand over an array (`?ids=a&ids=b`) or an object
    // (`?ids[x]=1`) - the same runtime type confusion `search` re-checks for, and for the same
    // reason: the value flows into a SQL `IN (...)`.
    if (typeof ids !== 'string')
      throw new BadRequestException('ids must be a comma-separated list');
    const requested = [
      ...new Set(
        ids
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean)
      ),
    ];
    if (requested.length > MAX_PROFILE_BATCH) {
      throw new BadRequestException(
        `too many ids (${requested.length} > ${MAX_PROFILE_BATCH}) - split the request`
      );
    }
    // ONLY A WELL-FORMED ID CAN BE A DELETED ACCOUNT. A string no account could ever have (a name, a
    // sentence, an id with a colon) is a DEFECT of whoever asked, and labelling it `deleted` made the
    // client cache "Compte supprime" for it - for a whole membership notice whose payload held
    // strings instead of ids. It is named apart in `malformed`, by the one mint rule (`user-id.ts`),
    // and said at warn with a count, never the strings.
    // THE ERASURE MARKER IS NOT MALFORMED: the server writes `[deleted]` in place of an erased
    // account's id (authors, journal rows), so a client that resolves what it was handed may send
    // it. It names a deleted account, exempt from the rule and from the warn below.
    const erasedMarker = requested.filter((id) => id === DELETED_ACCOUNT);
    const rest = requested.filter((id) => id !== DELETED_ACCOUNT);
    const wellFormed = rest.filter((id) => userIdRuleBroken(id) === null);
    const malformed = rest.filter((id) => userIdRuleBroken(id) !== null);
    if (malformed.length > 0) {
      this.logger.warn(
        `[USERS_BATCH] ${malformed.length} of ${requested.length} requested id(s) are not account ids ` +
          `(lengths ${malformed.map((id) => id.length).join(',')}) - named in malformed, never in deleted`
      );
    }
    // Across the review cohort's boundary an id reads as an unknown one (`review-cohort.ts`).
    const open = await this.usersService.profilesOpenTo(requesterId, wellFormed);
    const users = await this.usersService.findManyPublic(open);
    const found = new Set(users.map((u) => u.id));
    return {
      users,
      deleted: [...erasedMarker, ...wellFormed.filter((id) => !found.has(id))],
      malformed,
    };
  }

  /**
   * Which of these school-mail senders are Canari members: `{ senders: { address: userId } }`, an
   * address absent when it names no member the caller may see
   * (docs/wiki/mail-client.md#d13---a-senders-canari-face-lead-2026-11-30).
   *
   * A POST, so that the addresses travel in the BODY and never in a URL an access log keeps
   * (charter principle 1). Bounded like `batch` (a refusal, never a truncation) and throttled per
   * account. The decision itself is `UsersService.mailSendersOf`.
   *
   * OPEN ONLY WHILE `platform_config.mail_mode` IS `on` (review of #4289; register C33 declares the
   * processing for that window only): otherwise, and on an estate with no digest key, the answer is
   * `{ senders: {}, unknown: true }` - "cannot tell", never "no member" - and no address is read.
   */
  @UseGuards(NginxAuthGuard, AccountThrottlerGuard)
  @Throttle({ default: { limit: MAIL_SENDERS_LIMIT_PER_MINUTE, ttl: 60_000 } })
  @Post('mail-senders')
  @HttpCode(200)
  async mailSenders(
    @Body() body: { addresses?: unknown },
    @Headers('x-user-id') requesterId: string
  ): Promise<{ senders: Record<string, string>; unknown?: true }> {
    const addresses = body?.addresses;
    if (!Array.isArray(addresses) || addresses.some((a) => typeof a !== 'string')) {
      throw new BadRequestException('addresses must be a list of e-mail addresses');
    }
    if (addresses.length > MAX_MAIL_SENDERS) {
      throw new BadRequestException(
        `too many addresses (${addresses.length} > ${MAX_MAIL_SENDERS}) - split the request`
      );
    }
    // An over-long string can be no address, so it names no member: left out of the lookup and
    // so out of the answer - the other senders of the screen still get theirs.
    const lookedUp = (addresses as string[]).filter((a) => a.length <= MAX_MAIL_ADDRESS_LENGTH);
    if (lookedUp.length < addresses.length) {
      this.logger.debug(
        `[MAIL_SENDER] ${requesterId.slice(0, 8)}: ${addresses.length - lookedUp.length} over-long sender(s) answered as no member`
      );
    }
    return this.mailSendersAnswer(requesterId, lookedUp);
  }

  /**
   * The decision of both mail-sender doors (the screen's `POST mail-senders`, and the phone's background
   * notice through chat-delivery, `mailSenderForPush`): `mail_mode`, the digest, the caller's class, the
   * daily cap, blocks and the review cohort are THIS ONE path, so a notification never shows a face the
   * screen would not.
   */
  private async mailSendersAnswer(
    requesterId: string,
    lookedUp: string[]
  ): Promise<{ senders: Record<string, string>; unknown?: true }> {
    const { mailMode } = await this.platform.getConfig();
    if (mailMode !== 'on') {
      this.logger.debug(
        `[MAIL_SENDER] ${requesterId.slice(0, 8)}: mail_mode is ${mailMode} - answered unknown, nothing read`
      );
      return { senders: {}, unknown: true };
    }
    const senders = await this.usersService.mailSendersOf(requesterId, lookedUp);
    if (senders === null) {
      this.logger.log(
        `[MAIL_SENDER] ${requesterId.slice(0, 8)}: asked ${lookedUp.length}, the lookup could not tell - answered unknown`
      );
      return { senders: {}, unknown: true };
    }
    // COUNTS ONLY: an address, its digest or a member id is never written (the mailbox is the reader's).
    // DISTINCT addresses: a screen names one sender many times, and `senders` has one key each.
    const asked = new Set(lookedUp.map((a) => a.trim().toLowerCase())).size;
    const matched = Object.keys(senders).length;
    this.logger.log(
      `[MAIL_SENDER] ${requesterId.slice(0, 8)}: asked ${asked}, matched ${matched}, unmatched ${asked - matched}`
    );
    return { senders };
  }

  /**
   * WHO THE SENDER OF A NEW MAIL IS, FOR THE PHONE'S BACKGROUND NOTICE (owner, 2026-12-17; chat-delivery's
   * `POST /mls/push/mail-sender`, which proves the device by its push secret and calls this with
   * `INTERNAL_SECRET`). ONE address in the BODY (never a URL), the same answer as the screen's lookup
   * (`mailSendersAnswer`) for exactly the account that asked: a member's id, `null` for no member, a block,
   * the review cohort's boundary or a shared digest (all the same answer), `unknown` when this estate cannot
   * tell. No log line names the address, the digest or the member.
   */
  @Post('internal/mail-sender')
  @HttpCode(200)
  async mailSenderForPush(
    @Body() body: { requesterId?: unknown; address?: unknown },
    @Headers('x-internal-secret') secret?: string
  ): Promise<{ userId: string | null; unknown?: true }> {
    assertInternalSecret(secret);
    const { requesterId, address } = body ?? {};
    if (
      typeof requesterId !== 'string' ||
      !requesterId ||
      requesterId.length > 128 ||
      typeof address !== 'string'
    ) {
      throw new BadRequestException('requesterId and address must be strings');
    }
    if (address.length > MAX_MAIL_ADDRESS_LENGTH) {
      this.logger.debug(
        `[MAIL_SENDER] ${requesterId.slice(0, 8)}: an over-long sender answered as no member (push)`
      );
      return { userId: null };
    }
    const answer = await this.mailSendersAnswer(requesterId, [address]);
    if (answer.unknown) return { userId: null, unknown: true };
    return { userId: Object.values(answer.senders)[0] ?? null };
  }

  /**
   * Which of a comma-separated list of users have a profile photo, in ONE request.
   * Usage: `GET /users/avatar-presence?ids=<a>,<b>,<c>` -> `{ withPhoto: string[] | null }`
   *
   * WHY IT EXISTS: a client learned that a member has no photo by asking `:id/avatar` and being
   * answered `404` - 37 refused requests, each a console error line, in one salon walk on the Mi 9T
   * (2026-10-13). The gallery holds the fact; the client now asks it once per list and requests
   * only the faces that exist. `null` means the gallery could not say (unreachable, or an older
   * build without the route), and the client then asks each avatar as before.
   *
   * Bounded like `batch` (a refusal, never a truncation), and each id is held to the shape the avatar
   * route already enforces, since the list is forwarded to another service.
   *
   * DECLARED BEFORE `:id`, for the reason `batch` is.
   */
  @UseGuards(NginxAuthGuard)
  @Get('avatar-presence')
  async avatarPresence(@Query('ids') ids: string) {
    if (typeof ids !== 'string')
      throw new BadRequestException('ids must be a comma-separated list');
    const requested = [
      ...new Set(
        ids
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean)
      ),
    ];
    if (requested.length > MAX_PROFILE_BATCH) {
      throw new BadRequestException(
        `too many ids (${requested.length} > ${MAX_PROFILE_BATCH}) - split the request`
      );
    }
    if (requested.some((id) => !AVATAR_SUBJECT_ID.test(id))) {
      throw new BadRequestException('ids must be identifiers');
    }
    const presence = await this.avatarService.fetchAvatarPresenceWithVersions(requested);
    if (presence === null) return { withPhoto: null };
    const withPhoto = requested.filter((id) => presence.present.has(id));
    // `versions` ADDED BESIDE `withPhoto`, never instead of it: an installed client reads only the
    // list. Left out when the gallery stated none (an older one), which a client reads as "not stated".
    return presence.versions.size > 0
      ? { withPhoto, versions: Object.fromEntries(presence.versions) }
      : { withPhoto };
  }

  /**
   * Paginated user directory with filters (promo, formation, association membership).
   * Usage: GET /users/directory?q=jean&promo=2024&formation=ICM
   */
  @UseGuards(NginxAuthGuard)
  @Get('directory')
  directory(@Query() query: DirectoryQueryDto, @Headers('x-user-id') userId: string) {
    return this.usersService.directory(query, userId);
  }

  /**
   * Get user avatar from external service.
   * Usage: GET /users/{id}/avatar
   *
   * THREE OUTCOMES, THREE ANSWERS, AND THE CACHING IS THE POINT OF THE DISTINCTION:
   *
   * - the image, `no-cache` + the upstream ETag: the browser and the edge MAY store it but must ask
   *   before each reuse, and a matching `If-None-Match` is answered 304. A changed photo therefore
   *   shows on the next render instead of up to 24 h later (the shape is in
   *   `docs/wiki/services/core-service.md`, "Tokens and sessions");
   * - `absent` - the upstream says this user has no photo - is a real ANSWER and is cached briefly,
   *   which is what stops a browser re-asking for the same missing face on every single render;
   * - `unavailable` is not an answer about the avatar, so it is a **502 marked `no-store`**: the
   *   next request tries again, and nothing downstream remembers a passing outage. Answering 404
   *   here would be a lie that gets cached, which is the defect this endpoint was fixed of.
   *
   * WHO MAY ASK (docs/wiki/sessions.md, "The avatar token"): a service proving `x-internal-secret`,
   * or a viewer whose `?t=` avatar token verifies against a LIVE session - see `avatar-access.ts`. A
   * presented credential that is wrong is a bodyless `403`, never stored. A request with no token
   * at all is still answered in PHASE 1, its line saying `access=unsigned` (see `logAvatar`).
   *
   * EVERY RESPONSE IS BODYLESS EXCEPT THE IMAGE. A JSON error body on a request an `<img>` made is
   * what produced THREE console lines for one benign miss - 404, then `ERR_BLOCKED_BY_ORB` (Chrome
   * refusing to hand a JSON body to an image destination), then `ERR_ABORTED` - all naming the same
   * URL, and all in the window a test run has to read.
   */
  @Get(':id/avatar')
  async getAvatar(@Param('id') userId: string, @Req() req: Request, @Res() res: Response) {
    // ONE `[AVATAR]` LINE PER REQUEST, whatever the outcome - see `logAvatar`.
    const startedAt = Date.now();
    // WHO IS ASKING, BEFORE ANY ANSWER ABOUT THE ID (`avatar-access.ts`): a wrong credential is
    // refused whatever the id names, so a refusal never says whether there is a photo.
    let access: AvatarAccess;
    try {
      access = await avatarAccessOf(req, this.sessions);
    } catch (e) {
      // THE SESSION STORE DID NOT ANSWER, which says nothing about the token: a bodyless, unstored
      // 503 like `unavailable` below, never a refusal the client would read as a verdict.
      this.logger.warn(
        `[AVATAR] outcome=unavailable status=503 ms=${Date.now() - startedAt} ` +
          `target=${String(userId).slice(0, 8)} access=unknown: ${e instanceof Error ? e.message : String(e)}`
      );
      res.set({ 'Cache-Control': 'no-store' });
      res.status(503).end();
      return;
    }
    if (access.kind === 'refused') {
      // BODYLESS, like every other non-image answer here (see above), and never stored: a token
      // refused today must not be remembered by anything between here and the `<img>`.
      this.logAvatar('refused', 403, startedAt, userId, access, req);
      res.set({ 'Cache-Control': 'no-store' });
      res.status(403).end();
      return;
    }
    const log = (outcome: AvatarLogOutcome, status: number) =>
      this.logAvatar(outcome, status, startedAt, userId, access, req);
    // A review account has no public face (review-cohort.ts). An `<img>` carries no session, so the
    // viewer is unknown here: the answer is the same 404 for everybody, and never cached, so it is
    // not a fact an edge could keep about the id.
    if (isInReviewCohort(userId)) {
      log('absent', 404);
      res.set({ 'Cache-Control': 'no-store' });
      res.status(404).end();
      return;
    }
    let outcome: Awaited<ReturnType<AvatarService['fetchUserAvatar']>>;
    try {
      outcome = await this.avatarService.fetchUserAvatar(userId);
    } catch (e) {
      log('rejected', e instanceof HttpException ? e.getStatus() : 500);
      throw e;
    }

    // A VERSIONED URL IS IMMUTABLE ONLY WHEN THE BODY IS THAT VERSION. `?v=` is what the presence
    // answer said the photo was on; this process may still hold the photo from before (its image
    // copy lives an hour), and caching that body for ever under the new version is the "old photo for
    // ever" defect. So the version is CHECKED against the body's own validator: equal, the URL is
    // immutable; different, the held copy is dropped and the gallery asked once more; still
    // different, the answer is served revalidating like an unversioned URL. No version asked, or a
    // body with no validator: the revalidating answer, as before.
    // ONLY A WELL-FORMED VERSION IS A VERSION: anything else (`?v=x`) is an unversioned request, so it
    // can never drop the held copy and force a full gallery download in a loop.
    const askedVersion =
      typeof req.query.v === 'string' && AVATAR_VERSION.test(req.query.v) ? req.query.v : undefined;
    let versionMatches = false;
    if (askedVersion !== undefined && outcome.kind === 'image' && outcome.etag) {
      versionMatches = avatarVersionOfEtag(outcome.etag) === askedVersion;
      if (!versionMatches) {
        this.avatarService.forgetStale(userId);
        try {
          outcome = await this.avatarService.fetchUserAvatar(userId);
        } catch (e) {
          log('rejected', e instanceof HttpException ? e.getStatus() : 500);
          throw e;
        }
        versionMatches =
          outcome.kind === 'image' &&
          outcome.etag !== undefined &&
          avatarVersionOfEtag(outcome.etag) === askedVersion;
        if (!versionMatches) {
          // A SIGNAL: the presence answer named a version that the gallery's own body does not carry
          // (the photo changed between the two reads, or the two repos disagree on the hash). Served
          // revalidating, never pinned; its rate says which.
          this.logger.warn(
            `[AVATAR_VERSION] ${userId.slice(0, 8)}: asked ${askedVersion.slice(0, 8)} but the gallery's body is ` +
              `${outcome.kind === 'image' && outcome.etag ? avatarVersionOfEtag(outcome.etag).slice(0, 8) : 'unversioned'} - served revalidating`
          );
        }
      }
    }

    if (outcome.kind === 'absent') {
      log('absent', 404);
      res.set({ 'Cache-Control': 'public, max-age=600' });
      res.status(404).end();
      return;
    }
    if (outcome.kind === 'unavailable') {
      // Answered from the known-down state: still ONE `[AVATAR]` line per request (the signed-avatar
      // phase-2 measurement reads them), but as `known-down` at info level - the outage itself is the
      // service's two transition lines.
      log(outcome.shortCircuited ? 'known-down' : 'unavailable', 502);
      res.set({ 'Cache-Control': 'no-store' });
      res.status(502).end();
      return;
    }
    // NO PROVIDER ON THIS ESTATE, which is a fact about the deployment and not about the user - so
    // it answers like an absence and is CACHED. Marked `no-store` as an `unavailable` it produced
    // 560 uncached 502s in two hours on dev, one per face per render, and no request could ever
    // have succeeded: the key is read once at startup. Ten minutes matches `absent`, so a key
    // actually being added recovers within one TTL rather than a day.
    if (outcome.kind === 'disabled') {
      log('disabled', 404);
      res.set({ 'Cache-Control': 'public, max-age=600' });
      res.status(404).end();
      return;
    }

    // `no-cache` is "store it, revalidate before every reuse" - NOT `max-age=86400`, which republished
    // an upstream `no-cache` as fresh for a day and made a changed photo invisible that long. `public`
    // stays so the edge may keep the bytes; the validator is what makes asking cheap.
    // IMMUTABLE ONLY WHEN `?v=` WAS PROVEN AGAINST THIS BODY (above), and `private`: the answer
    // depends on the reader's token, so an edge must not hand it out without the origin's check.
    res.set({
      'Content-Type': outcome.contentType,
      'Cache-Control': versionMatches ? 'private, max-age=31536000, immutable' : 'public, no-cache',
    });
    // THE ORIGIN'S VALIDATOR RATHER THAN A PROXY'S INVENTION - AND THAT IS ALL IT IS.
    //
    // `res.send` generates a weak ETag only when none is set, and 304s only against the one that IS
    // (`express/lib/response.js` 169 and 199 on 5.2.1, read rather than assumed). The generated one
    // was computed over the bytes going out, so it discriminates a changed photo EXACTLY as well as
    // this one does: same bytes, same token, either way. Nothing downstream behaves differently.
    //
    // It is set anyway because a proxy that synthesises a validator for content it did not author
    // is making a claim it cannot support - MiGallery's token is keyed on the asset id, and it is
    // the only one that stays meaningful if these bytes are ever re-encoded on the way. Do not file
    // it as the fix for staleness: what shortens that is `max-age`, and the decision about its
    // shape is in `docs/wiki/backlog.md`. The revalidation that actually saves work is the one
    // AvatarService makes upstream.
    if (outcome.etag) {
      res.set({ ETag: outcome.etag });
      // The 304 is decided HERE rather than left to Express, so it is explicit and measurable.
      if (etagMatches(req.headers['if-none-match'], outcome.etag)) {
        log('not-modified', 304);
        res.status(304).end();
        return;
      }
    }
    log('served', 200);
    res.set({ 'Content-Length': outcome.body.length });
    res.send(outcome.body);
  }

  /** Creates a new user from the provided DTO. Restricted to global admins (OIDC flow uses findOrCreateFromOidc internally). */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Post()
  async create(@Body() createUserDto: CreateUserDto) {
    // An account whose erasure is still running has no row, and making one under its id would
    // recreate it: refused the way an existing id is, as a conflict.
    const erasure = await this.accountErasure.erasureState(createUserDto.id);
    if (erasure !== 'none') {
      this.logger.warn(
        `[users.create] refused: user=${String(createUserDto.id).slice(0, 8)} erasure=${erasure}`
      );
      throw new UserIdTakenError(createUserDto.id);
    }
    return this.usersService.create(createUserDto);
  }

  /**
   * Returns the caller's notepad ciphertext, and the legacy plaintext when the
   * note predates encryption. The server never sees the decrypted content. 410 `NOTEPAD_MOVED` once
   * none is held: the notepad has moved into "Mes notes" (`users/notepad.ts`).
   */
  @UseGuards(NginxAuthGuard)
  @Get('me/notes')
  async getMyNotes(@Headers('x-user-id') userId: string) {
    return this.usersService.getNotes(userId);
  }

  /**
   * Whether the caller still holds a notepad to move: `{ held }`, always 200. The client asks this
   * before `me/notes`, so a device whose account has no notepad is answered, not refused
   * (`users/notepad.ts`).
   */
  @UseGuards(NginxAuthGuard)
  @Get('me/notepad-held')
  async getMyNotepadHeld(@Headers('x-user-id') userId: string) {
    return this.usersService.notepadHeld(userId);
  }

  /**
   * Stores the caller's notepad ciphertext and drops any legacy plaintext.
   *
   * A missing `ciphertext` is refused rather than treated as an empty notepad:
   * during a deploy a still-cached client sends the old `{ notes }` body, and
   * coercing that to `''` would wipe the note it was trying to save. Only over a notepad still held
   * (an older build editing one not moved yet); otherwise 410 `NOTEPAD_MOVED`.
   */
  @UseGuards(NginxAuthGuard)
  @Put('me/notes')
  async setMyNotes(@Headers('x-user-id') userId: string, @Body() dto: UpdateNotesDto) {
    if (typeof dto.ciphertext !== 'string') {
      throw new BadRequestException('ciphertext is required - reload the app');
    }
    await this.usersService.setNotes(userId, dto.ciphertext);
    return { ok: true };
  }

  /**
   * Deletes the caller's notepad once a client has posted it into "Mes notes" - only the notepad
   * whose digest the body names (`UsersService.moveNotes`): 410 `NOTEPAD_MOVED` when none is held,
   * 409 `NOTEPAD_CHANGED` when another one is.
   */
  @UseGuards(NginxAuthGuard)
  @Post('me/notes/moved')
  @HttpCode(200)
  async moveMyNotes(@Headers('x-user-id') userId: string, @Body() dto: MoveNotesDto) {
    await this.usersService.moveNotes(userId, dto.digest);
    return { status: 'moved' };
  }

  /**
   * Returns the caller's notepad encryption key, generated on first use. Served
   * to the owner only - there is no route that returns another user's key.
   */
  @UseGuards(NginxAuthGuard)
  @Get('me/notes-key')
  async getMyNotesKey(@Headers('x-user-id') userId: string) {
    return { key: await this.usersService.getOrCreateNotesKey(userId) };
  }

  /**
   * Returns the public profile of the requested user, resolving "me" to the caller. Refused (403
   * `REVIEW_COHORT_BOUNDARY`) across the review cohort's boundary.
   */
  @UseGuards(NginxAuthGuard)
  @Get(':id')
  async findOne(@Param('id') id: string, @Headers('x-user-id') requesterId: string) {
    if (id === 'me') {
      id = requesterId;
    }
    await this.usersService.assertMayOpenProfile(requesterId, id);
    const user = await this.usersService.findOne(id);
    const dto = this.usersService.toPublicDto(user);
    // Whether the account holds its Alumni link is its OWNER's business (D44: the reminder banner),
    // never a fact another reader of the profile is served.
    return id === requesterId ? { ...dto, alumniLinked: user.alumniLinked ?? null } : dto;
  }

  /**
   * Deletes the authenticated user's account: deactivated at once, erased everywhere by the durable
   * queue (`AccountErasureService`). 204 means the account is gone from `users`, its sessions are
   * revoked, and the erasure of every service is RECORDED - not that every service has finished;
   * the queue guarantees that part (docs/wiki/account-erasure.md).
   */
  @UseGuards(NginxAuthGuard)
  @Delete('me')
  @HttpCode(204)
  async deleteMe(@Headers('x-user-id') userId: string): Promise<void> {
    await this.accountErasure.requestErasure(userId);
  }

  /** Updates the authenticated user's profile and returns the updated public DTO. */
  @UseGuards(NginxAuthGuard)
  @Patch('me')
  async updateMe(@Headers('x-user-id') userId: string, @Body() updateUserDto: UpdateUserDto) {
    const user = await this.usersService.update(userId, updateUserDto);
    return this.usersService.toPublicDto(user);
  }

  /**
   * The journal of who granted or removed the platform-admin flag to whom, newest first (owner
   * decision 3, 2026-12-06). Global admin only; ids, never names.
   */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Get('admin/flag-journal')
  adminFlagJournal(@Query() query: AdminFlagJournalQueryDto) {
    return this.usersService.listAdminFlagChanges({
      limit: query.limit,
      cursor: query.cursor || undefined,
    });
  }

  /**
   * One keyset page of the admin people list, searched and filtered ON THE SERVER (S5): the page
   * never holds every account. `source` keys where the rows come from, so a later source (people who
   * never signed in) is one more key and not a new route. Global admin only.
   */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Get('admin/people')
  adminPeople(@Query() query: AdminPeopleQueryDto) {
    return this.usersService.listPeople({
      source: query.source,
      q: query.q,
      adminsOnly: query.admins,
      limit: query.limit,
      cursor: query.cursor || undefined,
    });
  }

  /** The counts above the people list: every account and the administrators. Global admin only. */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Get('admin/people-summary')
  adminPeopleSummary() {
    return this.usersService.peopleSummary();
  }

  /**
   * The account totals the observatory draws (`/admin/usage`): how many accounts exist and how many
   * were created each month. Aggregates only, never an account. Global admin only.
   */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Get('admin/account-totals')
  adminAccountTotals() {
    return this.usersService.accountTotals();
  }

  /** The names of the accounts a journal mentions, by id (at most 100). Global admin only. */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Post('admin/people/names')
  adminPeopleNames(@Body() body: AdminPeopleNamesDto) {
    return this.usersService.personNames(body.ids);
  }

  /**
   * A person's profile edit history, newest first (owner decision 4, 2026-12-06; register C1): who
   * changed which fields, and when. Global admin only.
   */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Get('admin/people/:id/profile-changes')
  adminProfileChanges(@Param('id') id: string, @Query() query: AdminFlagJournalQueryDto) {
    return this.usersService.listProfileChanges(id, {
      limit: query.limit,
      cursor: query.cursor || undefined,
    });
  }

  /**
   * Replaces a person's WHOLE MiConnect profile (campus, cursus, posts, names); global admin only
   * (D10). Written to authentik first, then Canari's row, then the audit trail - see
   * `ProfileEditService`. Production only: on dev it answers 403 `PROFILE_EDIT_DEV_ESTATE`, because
   * both estates share one MiConnect. Every refusal carries a stable `code` in its body.
   */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Put(':id/profile')
  async setProfile(
    @Param('id') targetId: string,
    @Headers('x-user-id') actorId: string,
    @Body() body: unknown
  ) {
    // `requestId` names the correction request this edit answers (WP4b): it then closes the request
    // and tells the person. The rest of the body is the profile, as validated by the edit service.
    const requestId =
      body &&
      typeof body === 'object' &&
      typeof (body as { requestId?: unknown }).requestId === 'string'
        ? (body as { requestId: string }).requestId
        : null;
    const { user, changed, changeId } = requestId
      ? await this.corrections.apply(requestId, targetId, actorId, body)
      : await this.profileEdit.applyEdit(targetId, actorId, body);
    return { user: this.usersService.toPublicDto(user), changed, changeId };
  }

  /** The admin queue of profile correction requests, oldest first. Global admin only (D10). */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Get('admin/profile-corrections')
  listProfileCorrections() {
    return this.corrections.listPending();
  }

  /**
   * Refuses a correction request, with an optional note, and tells the person. Applying one is
   * `PUT :id/profile` with the request's id in the body, so the two answers are never one gesture.
   */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Post('admin/profile-corrections/:requestId/refuse')
  @HttpCode(200)
  async refuseProfileCorrection(
    @Param('requestId') requestId: string,
    @Headers('x-user-id') actorId: string,
    @Body() body: { note?: unknown }
  ) {
    return this.corrections.refuse(requestId, actorId, body?.note);
  }

  /**
   * The Alumni duplicates (D47): every account an Alumni sign-in created (`alumni-<af_id>`) and no open merge
   * holds and that has a candidate to attach to, with the accounts it matches by name and promo
   * (possibly none: it is then attached by hand, D55), read
   * from MiConnect. Global admin only; production
   * only, like the profile edit (dev shares production MiConnect): the refusals are its codes.
   */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Get('admin/alumni-duplicates')
  async listAlumniDuplicates() {
    // The reading's start is the DATABASE's clock, the one that writes `flaggedAt`. If it cannot be
    // read the page is answered and the queue waits for the next reading (said at error).
    let readStartedAt: Date;
    try {
      readStartedAt = await this.alumniQueue.databaseNow();
    } catch (err) {
      this.logger.error(
        `[ALUMNI_QUEUE] the reading's start was NOT read, the queue is not reconciled: ${String(err)}`
      );
      return (await this.alumniMerge.listDuplicates()).duplicates;
    }
    // What the queue holds as pending is exactly what the page lists (`AlumniMergeService.listDuplicates`:
    // an account with a candidate to attach to, not dismissed, not in an open merge): the queue converges
    // on it (a flaggable duplicate is flagged - told once, by the event path only, never by this reading -
    // and a flag no longer flaggable is resolved if the reading began
    // after it was flagged, `AlumniDuplicateQueue`). A failed reading is not "no longer listed": it
    // throws before any reconcile. Never throws after it.
    const { duplicates, flaggable } = await this.alumniMerge.listDuplicates();
    await this.alumniQueue.reconcile(flaggable, readStartedAt);
    return duplicates;
  }

  /**
   * "Pas un doublon": the admins' TERMINAL answer for an Alumni-created account that is not a
   * duplicate - closed for every admin for good, never flagged again by a later reading or sign-in.
   * Global admin only; the write is durable (`alumni_duplicate_flags.dismissedAt`).
   */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Post('admin/alumni-duplicates/:duplicateUuid/dismiss')
  @HttpCode(204)
  async dismissAlumniDuplicate(
    @Param('duplicateUuid') duplicateUuid: string,
    @Headers('x-user-id') actorId: string
  ): Promise<void> {
    if (!UUID_RE.test(duplicateUuid)) throw new BadRequestException('duplicateUuid must be a uuid');
    this.logger.log(
      `[ALUMNI_QUEUE] "not a duplicate" by ${actorId?.slice(0, 8)} for ${duplicateUuid.slice(0, 8)}`
    );
    await this.alumniMerge.dismiss(duplicateUuid);
  }

  /** What a duplicate's Canari account holds, as counts - shown BEFORE "Rattacher" (D48). */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Get('admin/alumni-duplicates/:duplicateUuid/holdings')
  alumniDuplicateHoldings(@Param('duplicateUuid') duplicateUuid: string) {
    return this.alumniMerge.holdings(duplicateUuid);
  }

  /**
   * The open Alumni merges (D48): requested (interrupted, resumable) or marked (waiting for the
   * duplicate's next Alumni sign-in, when MiConnect merges it), each cancellable.
   */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Get('admin/alumni-merges')
  listAlumniMerges() {
    return this.alumniMerge.listOpenMerges();
  }

  /** The latest closed Alumni merges, each with what its sibling sites did (D54). */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Get('admin/alumni-merges/closed')
  listClosedAlumniMerges() {
    return this.alumniMerge.listClosedMerges();
  }

  /**
   * "Rattacher à un autre compte" (D55): the MiConnect accounts matching `q` that may be this
   * duplicate's target - eligible ones only, each with what tells homonyms apart.
   */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Get('admin/alumni-duplicates/:duplicateUuid/targets')
  alumniMergeTargets(@Param('duplicateUuid') duplicateUuid: string, @Query('q') q: unknown) {
    if (!UUID_RE.test(duplicateUuid)) throw new BadRequestException('duplicateUuid must be a uuid');
    return this.alumniMerge.eligibleTargets(duplicateUuid, typeof q === 'string' ? q : '');
  }

  /** "Annuler" an open merge: the mark is removed at MiConnect, the trace closed as cancelled. */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Post('admin/alumni-duplicates/:duplicateUuid/cancel')
  @HttpCode(204)
  async cancelAlumniMerge(
    @Param('duplicateUuid') duplicateUuid: string,
    @Headers('x-user-id') actorId: string
  ): Promise<void> {
    await this.alumniMerge.cancel(duplicateUuid, actorId);
  }

  /**
   * "Rattacher" (D48, D55): MARKS the duplicate MiConnect account for a merge into
   * `{ targetUuid, reason }`, which MiConnect carries out at its next Alumni sign-in, traced
   * (`alumni_merges`). The mode is the server's: `manual` when the target is not the unique
   * name-and-promo match, and then `reason` is required. Its Canari account is erased only after that
   * merge, when MiConnect pushes it. Calling it again resumes an interrupted one.
   */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Post('admin/alumni-duplicates/:duplicateUuid/merge')
  @HttpCode(200)
  mergeAlumniDuplicate(
    @Param('duplicateUuid') duplicateUuid: string,
    @Headers('x-user-id') actorId: string,
    @Body() body: { targetUuid?: unknown; reason?: unknown }
  ) {
    const targetUuid = body?.targetUuid;
    if (typeof targetUuid !== 'string' || !UUID_RE.test(targetUuid)) {
      throw new BadRequestException('targetUuid must be a uuid');
    }
    if (body?.reason !== undefined && typeof body.reason !== 'string') {
      throw new BadRequestException('reason must be a string');
    }
    return this.alumniMerge.merge(duplicateUuid, targetUuid, actorId, body?.reason);
  }

  /**
   * Sets or clears the global admin flag on a user; requires global admin.
   *
   * NOBODY CHANGES THEIR OWN FLAG, either way: another admin must do it. That guarantees a sole
   * admin can never lock themselves (and the platform) out, and that no flag is ever written by the
   * account it describes. The body is a `SetAdminDto`, so anything but a boolean is a 400.
   *
   * A ROLE CHANGE ENDS THE SESSIONS THAT CARRIED IT: the flag travels in each access token, so a
   * removal ends every session of the person. Each of their tokens then authenticates nothing at
   * `/api/auth/verify`, at once, and the next sign-in mints tokens from the row as it now stands.
   */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Patch(':id/admin')
  async setAdmin(
    @Param('id') targetId: string,
    @Headers('x-user-id') callerId: string,
    @Body() body: SetAdminDto
  ) {
    const isSelf = targetId.trim().toLowerCase() === (callerId ?? '').trim().toLowerCase();
    if (isSelf) {
      this.logger.warn(`[ADMIN] refused: user=${targetId.slice(0, 8)} changing their own flag`);
      throw new ForbiddenException(
        body.admin === false
          ? refusalBody(
              RefusalCode.ADMIN_SELF_DEMOTE,
              'Un administrateur ne peut pas retirer ses propres droits ; un autre administrateur doit le faire.'
            )
          : refusalBody(
              RefusalCode.ADMIN_SELF_CHANGE,
              'Un administrateur ne peut pas modifier ses propres droits ; un autre administrateur doit le faire.'
            )
      );
    }
    await this.usersService.setAdmin(targetId, body.admin, callerId);
    // EVERY removal ends the sessions, a removal of a flag already off included: a retry after a
    // failure between the update and this line still ends them.
    if (!body.admin) {
      const ended = await this.sessions.revokeOthers(targetId, null);
      this.logger.log(
        `[ADMIN] user=${targetId.slice(0, 8)} flag removed - ${ended} session(s) ended`
      );
    }
    return { ok: true, userId: targetId, admin: body.admin };
  }
}
