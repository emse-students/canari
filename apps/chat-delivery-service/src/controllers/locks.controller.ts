import {
  Controller,
  Post,
  Patch,
  Delete,
  Body,
  Headers,
  Inject,
  UseGuards,
  Logger,
} from '@nestjs/common';
import Redis from 'ioredis';
import { IsString, MaxLength } from 'class-validator';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { sanitizeQueryValue } from '../utils/sanitize';
import {
  acquireAddLock,
  releaseAddLock,
  renewAddLock,
  type AddLockAcquisition,
} from '../utils/add-lock';
import { MessagingService } from '../services/messaging.service';
import { AcquireAddLockBodyDto, ReleaseAddLockBodyDto } from './locks-bodies.dto';

/**
 * The body of `PATCH /mls/add-lock`: three short strings (the global `ValidationPipe` refuses
 * anything else with a 400 before the handler runs, and the request-body budget reads the bound
 * from here: three leaves).
 */
export class RenewAddLockRequest {
  @IsString()
  @MaxLength(256)
  groupId!: string;

  @IsString()
  @MaxLength(256)
  deviceId!: string;

  @IsString()
  @MaxLength(256)
  token!: string;
}

/**
 * The JWT-guarded door to the MLS add-lock, which serialises add commits on a group.
 *
 * The lock itself - its key, its owner, its lifetime and its ownership-checked release - is
 * [`utils/add-lock.ts`](../utils/add-lock.ts), shared with the PushSecret door in
 * `push.controller.ts`. Nothing about the lock is decided here: a second implementation is how the
 * two doors came to disagree about how long it lives.
 *
 * **ONLY AN ADMITTED MEMBER OF THE GROUP TAKES ITS LOCK** - the lock serialises the Adds a member
 * commits, so it is the group's to grant. The release needs no such check:
 * it is ownership-checked, so it can only ever drop the caller's own lock, and refusing it to a
 * member removed while holding one would only keep the group locked until the lock expires.
 */
@Controller()
@UseGuards(HeaderAuthGuard)
export class LocksController {
  private readonly logger = new Logger(LocksController.name);

  constructor(
    @Inject('REDIS_CLIENT') private readonly redis: Redis,
    private readonly messagingService: MessagingService
  ) {}

  @Post('mls/add-lock')
  /**
   * Acquires the group's add-lock for the calling device, which must be an admitted member's:
   * `{acquired: true, token}` - the token its release names - or `{acquired: false, retryAfterMs}`,
   * how long the holder's lock has left.
   */
  async acquireAddLock(
    @Body() body: AcquireAddLockBodyDto,
    @Headers('x-user-id') userIdRaw?: string
  ): Promise<AddLockAcquisition> {
    const userId = sanitizeQueryValue(userIdRaw ?? '', 'x-user-id');
    const groupId = sanitizeQueryValue(body.groupId, 'groupId');
    const deviceId = sanitizeQueryValue(body.deviceId, 'deviceId');
    await this.messagingService.assertCallerActsOnGroup('ADD_LOCK', groupId, userId);
    return acquireAddLock(this.redis, this.logger, { groupId, userId, deviceId }, 'jwt');
  }

  @Patch('mls/add-lock')
  /**
   * Renews the group's add-lock to a full lifetime, if it is still the acquisition `token` names:
   * `{renewed: true}`, or `{renewed: false}` when it expired or was retaken. Ownership-checked like
   * the release - but UNLIKE the release it asks the group's membership first: a member removed while
   * holding a lock must not be able to renew it for ever and stall every Add of the group (before
   * renewal the lock died 30 s after the kick).
   */
  async renewAddLock(@Body() body: RenewAddLockRequest, @Headers('x-user-id') userIdRaw?: string) {
    const userId = sanitizeQueryValue(userIdRaw ?? '', 'x-user-id');
    const groupId = sanitizeQueryValue(body.groupId, 'groupId');
    const deviceId = sanitizeQueryValue(body.deviceId, 'deviceId');
    const token = sanitizeQueryValue(body.token ?? '', 'token');
    await this.messagingService.assertCallerActsOnGroup('ADD_LOCK', groupId, userId);
    const renewed = await renewAddLock(
      this.redis,
      this.logger,
      { groupId, userId, deviceId },
      'jwt',
      token
    );
    return { renewed };
  }

  @Delete('mls/add-lock')
  /**
   * Releases the group's add-lock if it is still the acquisition `token` names. A body with no
   * token (a client that predates it) takes the LEGACY owner-only release (`utils/add-lock.ts`).
   * `owed: true` marks a release the client owed from an earlier acquisition (logged only).
   */
  async releaseAddLock(
    @Body() body: ReleaseAddLockBodyDto,
    @Headers('x-user-id') userIdRaw?: string
  ) {
    const userId = sanitizeQueryValue(userIdRaw ?? '', 'x-user-id');
    const groupId = sanitizeQueryValue(body.groupId, 'groupId');
    const deviceId = sanitizeQueryValue(body.deviceId, 'deviceId');
    const token = body.token ? sanitizeQueryValue(body.token, 'token') : undefined;
    const released = await releaseAddLock(
      this.redis,
      this.logger,
      { groupId, userId, deviceId },
      'jwt',
      token,
      body.owed
    );
    return { released };
  }
}
