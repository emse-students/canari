import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  Headers,
  UseGuards,
  Logger,
  BadRequestException,
  HttpCode,
  Req,
  Param,
  ForbiddenException,
} from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import { RouteParams } from '../common/route-params';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { PUSH_SECRET_DEVICE, PUSH_SECRET_USER, PushSecretGuard } from '../guards/push-secret.guard';
import { PushSecretThrottlerGuard } from '../guards/push-secret-throttler.guard';
import { CallsService, type RingEndReason } from '../services/calls.service';
import { sanitizeQueryValue } from '../utils/sanitize';

/** WebRTC TURN credential and room token endpoints for authenticated group members. */
@Controller()
export class CallsController {
  private readonly logger = new Logger(CallsController.name);

  constructor(private readonly callsService: CallsService) {}

  /**
   * Verifies group membership and returns a signed room token + UUID room ID.
   * The client must pass `roomToken` to call-service when sending the `Join` message.
   */
  @UseGuards(HeaderAuthGuard)
  @Post('calls/initiate')
  @HttpCode(200)
  async initiateCall(
    @Body() body: { groupId: string; video?: boolean; groupCallVersion?: number },
    @Headers('x-user-id') userId?: string
  ) {
    if (!userId) throw new BadRequestException('Missing X-User-Id header');
    const safeGroupId = sanitizeQueryValue(body?.groupId, 'groupId');
    // `video` decides a GROUP call's seat cap (3 in video, 4 in audio); a 1:1 call ignores it.
    return this.callsService.initiateCall(
      userId,
      safeGroupId,
      body?.video === true,
      body?.groupCallVersion
    );
  }

  /**
   * Returns a room access token for an existing room (used by call recipients).
   * The initiator already holds a token from `POST /calls/initiate`; each other
   * participant calls this endpoint with the room ID received via MLS to get theirs.
   */
  @UseGuards(HeaderAuthGuard)
  @Get('calls/room-token')
  async getRoomToken(
    @Query('groupId') groupId: string,
    @Query('roomId') roomId: string,
    @Headers('x-user-id') userId?: string,
    @Query('groupCallVersion') groupCallVersion?: string
  ) {
    if (!userId) throw new BadRequestException('Missing X-User-Id header');
    const safeGroupId = sanitizeQueryValue(groupId, 'groupId');
    const safeRoomId = sanitizeQueryValue(roomId, 'roomId');
    return this.callsService.requestRoomToken(userId, safeGroupId, safeRoomId, groupCallVersion);
  }

  /**
   * The group call of `groupId` this member may join right now, or `{ ongoing: null }`: what the
   * "join the ongoing call" bar asks when a conversation opens (`CallsService.ongoingGroupCall`).
   */
  @UseGuards(HeaderAuthGuard)
  @Get('calls/ongoing')
  async getOngoingCall(
    @Query('groupId') groupId: string,
    @Headers('x-user-id') userId?: string,
    @Query('groupCallVersion') groupCallVersion?: string
  ) {
    if (!userId) throw new BadRequestException('Missing X-User-Id header');
    const safeGroupId = sanitizeQueryValue(groupId, 'groupId');
    return this.callsService.ongoingGroupCall(userId, safeGroupId, groupCallVersion);
  }

  /**
   * Returns short-lived ICE server configuration (Cloudflare TURN or local Coturn).
   * Caller must be an active member of `groupId`.
   */
  @UseGuards(HeaderAuthGuard)
  @Get('calls/ice-servers')
  async getIceServers(
    @Query('groupId') groupId: string,
    @Query('callId') callId: string,
    @Headers('x-user-id') userId?: string
  ) {
    if (!userId) {
      throw new BadRequestException('Missing X-User-Id header');
    }

    const safeGroupId = sanitizeQueryValue(groupId, 'groupId');
    const safeCallId = sanitizeQueryValue(callId, 'callId');

    this.logger.debug(
      `[ICE] ice-servers request user=${userId} group=${safeGroupId} call=${safeCallId}`
    );

    return this.callsService.getIceServers(userId, safeGroupId, safeCallId);
  }

  /**
   * Rings the other group members about an incoming call (WP-XP-5). Triggered by the
   * CALLER's client right after it sends the (silent) MLS call invite: the server cannot
   * read MLS ciphertexts, so ringing killed devices needs this explicit cleartext signal.
   */
  @UseGuards(HeaderAuthGuard)
  @Post('calls/ring')
  @HttpCode(200)
  async ringGroup(
    @Body() body: { groupId: string; callId: string; hasVideo?: boolean },
    @Headers('x-user-id') userId?: string
  ) {
    if (!userId) throw new BadRequestException('Missing X-User-Id header');
    const safeGroupId = sanitizeQueryValue(body?.groupId, 'groupId');
    const safeCallId = sanitizeQueryValue(body?.callId, 'callId');
    await this.callsService.ringGroup(userId, safeGroupId, safeCallId, !!body?.hasVideo);
    // Constant body: a count would tell the caller whether a callee refused calls.
    return { ok: true };
  }

  /**
   * Stops the ring on every member device (caller cancelled, someone answered, or the
   * call ended before pickup). Any group member may send it; `room-empty` (WP-GC7) reaches every
   * member only from one who held a room token for that call (see `CallsService.endRing`).
   */
  @UseGuards(HeaderAuthGuard)
  @Post('calls/ring-end')
  @HttpCode(200)
  async endRing(
    @Body() body: { groupId: string; callId: string; reason?: string },
    @Headers('x-user-id') userId?: string
  ) {
    if (!userId) throw new BadRequestException('Missing X-User-Id header');
    const safeGroupId = sanitizeQueryValue(body?.groupId, 'groupId');
    const safeCallId = sanitizeQueryValue(body?.callId, 'callId');
    const reason: RingEndReason =
      body?.reason === 'answered' || body?.reason === 'ended' || body?.reason === 'room-empty'
        ? body.reason
        : 'cancelled';
    return this.callsService.endRing(userId, safeGroupId, safeCallId, reason);
  }

  /**
   * call-service states that a GROUP room is EMPTY (its last seat left or expired): the relay's own
   * fact about the room, which ends every member's ring ({@link CallsService.onRoomEmptyStated}).
   * Service-to-service over the mesh, never a session: the caller proves it holds `CALL_ROOM_SECRET`
   * with an HS256 bearer token naming THIS room and the purpose `room-empty` - a room token (same
   * secret, same `room_id` claim, no purpose) is never accepted here. An unset secret matches
   * nothing, so a misconfigured estate fails closed.
   */
  @RouteParams({ roomId: 'uuid' })
  @Post('internal/calls/:roomId/room-empty')
  @HttpCode(200)
  async roomEmpty(
    @Param('roomId') roomId: string,
    @Headers('authorization') authorization?: string
  ) {
    this.logger.debug(`[calls] room-empty statement room=${roomId}`);
    const secret = process.env.CALL_ROOM_SECRET?.trim();
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
    let claims: jwt.JwtPayload | string = '';
    try {
      if (!secret || !token) throw new Error(!secret ? 'no secret configured' : 'no bearer token');
      claims = jwt.verify(token, secret, { algorithms: ['HS256'] });
    } catch (e) {
      this.logger.warn(`[calls] room-empty REFUSED room=${roomId}: ${String(e)}`);
      throw new ForbiddenException();
    }
    if (
      typeof claims === 'string' ||
      claims.purpose !== 'room-empty' ||
      claims.room_id !== roomId
    ) {
      this.logger.warn(
        `[calls] room-empty REFUSED room=${roomId}: the token speaks for another room or purpose`
      );
      throw new ForbiddenException();
    }
    return this.callsService.onRoomEmptyStated(roomId);
  }

  /**
   * An answer given ON THE NATIVE RING of a phone, posted at the TAP by the native code (Android's
   * full-screen ring, iOS CallKit): the app may still be killed, or behind the phone's lock and the
   * app's, so the device proves itself with its PushSecret (`PushSecretGuard`, first; then counted per
   * user), never a session. The answer then holds the call for this user while they unlock and the
   * app opens - `CallsService.noteAnswerOnRing`, the late-answer fix of 2026-12-05.
   */
  @UseGuards(PushSecretGuard, PushSecretThrottlerGuard)
  @Post('mls/push/call-answered')
  @HttpCode(200)
  async callAnsweredOnRing(
    @Req() req: Record<string, unknown>,
    @Body() body: { groupId?: unknown; callId?: unknown }
  ): Promise<{ joinBy: number }> {
    // THE PROVEN USER, never the body's: `PushSecretGuard` wrote the user whose PushSecret it
    // verified (lowercased), first on this route.
    const proven = req[PUSH_SECRET_USER];
    const provenDevice = req[PUSH_SECRET_DEVICE];
    if (typeof proven !== 'string' || proven === '' || typeof provenDevice !== 'string') {
      this.logger.error(
        '[call] ring answer: no proven user or device on a PushSecret route - refused'
      );
      throw new BadRequestException('No proven user');
    }
    const userId = sanitizeQueryValue(proven, 'userId');
    const deviceId = sanitizeQueryValue(provenDevice, 'deviceId');
    const safeGroupId = sanitizeQueryValue(String(body?.groupId ?? ''), 'groupId');
    const safeCallId = sanitizeQueryValue(String(body?.callId ?? ''), 'callId');
    return this.callsService.noteAnswerOnRing(userId, deviceId, safeGroupId, safeCallId);
  }

  /**
   * The caller's question when its ring window closes with nobody in the room: is a callee who
   * answered on the ring still on the way? `{ waitMs }` or `{ waitMs: null }` (then it is missed).
   */
  @UseGuards(HeaderAuthGuard)
  @Get('calls/answered-on-ring')
  async answeredOnRing(
    @Query('groupId') groupId: string,
    @Query('roomId') roomId: string,
    @Headers('x-user-id') userId?: string
  ): Promise<{ waitMs: number | null }> {
    if (!userId) throw new BadRequestException('Missing X-User-Id header');
    const safeGroupId = sanitizeQueryValue(groupId, 'groupId');
    const safeRoomId = sanitizeQueryValue(roomId, 'roomId');
    return this.callsService.answeredOnRing(userId, safeGroupId, safeRoomId);
  }

  /**
   * Reports whether this device is currently in a call (for sibling-device detection).
   */
  @UseGuards(HeaderAuthGuard)
  @Post('calls/presence')
  @HttpCode(200)
  async reportPresence(
    @Body()
    body: {
      deviceId: string;
      active: boolean;
      callId?: string;
      groupId?: string;
    },
    @Headers('x-user-id') userId?: string
  ) {
    if (!userId) throw new BadRequestException('Missing X-User-Id header');
    const deviceId = sanitizeQueryValue(body?.deviceId, 'deviceId');
    return this.callsService.reportCallPresence(userId, deviceId, {
      active: !!body?.active,
      callId: body?.callId ? sanitizeQueryValue(body.callId, 'callId') : undefined,
      groupId: body?.groupId ? sanitizeQueryValue(body.groupId, 'groupId') : undefined,
    });
  }

  /**
   * Returns whether another device of the same user is currently in a call.
   */
  @UseGuards(HeaderAuthGuard)
  @Get('calls/sibling-status')
  async getSiblingStatus(
    @Query('deviceId') deviceId: string,
    @Headers('x-user-id') userId?: string
  ) {
    if (!userId) throw new BadRequestException('Missing X-User-Id header');
    const safeDeviceId = sanitizeQueryValue(deviceId, 'deviceId');
    return this.callsService.getSiblingCallStatus(userId, safeDeviceId);
  }
}
