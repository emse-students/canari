import { IsOptional } from 'class-validator';
import { BoundedString, NestedEach, NestedIfObject, StrictBody } from '../common/loose-body';

/**
 * The request bodies of `cloudflare-sfu.controller.ts`, read off `callCloudflareApi.ts` (the one
 * client). The SDP offer or answer is the browser's `RTCSessionDescription` as JSON (`type`, `sdp`);
 * the service refuses an `sdp` over 64 KB (`sessionDescriptionOf`), so the pipe's cap sits just above.
 * At most 32 tracks of three keys each, so one body stays near 100 leaves.
 */

/** An SDP offer or answer: `type` and `sdp`, the service validates both. */
@StrictBody()
export class SessionDescriptionBodyDto {
  @IsOptional()
  type?: unknown;
  @IsOptional()
  @BoundedString(65536 + 1024)
  sdp?: unknown;
}

/** One track of a `tracks/new` request: pushed (`mid`) or pulled (`sessionId`), named by `trackName`. */
@StrictBody()
export class SfuTrackBodyDto {
  @IsOptional()
  location?: unknown;
  @IsOptional()
  mid?: unknown;
  @IsOptional()
  sessionId?: unknown;
  @IsOptional()
  trackName?: unknown;
}

/** `POST calls/sfu/session`: the room and the room token `initiate` or `room-token` gave. */
@StrictBody()
export class SfuOpenSessionBodyDto {
  @IsOptional()
  roomId?: unknown;
  @IsOptional()
  @BoundedString(4096)
  roomToken?: unknown;
}

/** `POST calls/sfu/tracks`: push (with the offer) or pull tracks of one session. */
@StrictBody()
export class SfuTracksBodyDto {
  @IsOptional()
  roomId?: unknown;
  @IsOptional()
  sessionId?: unknown;
  @IsOptional()
  @NestedIfObject(SessionDescriptionBodyDto)
  sessionDescription?: unknown;
  @IsOptional()
  @NestedEach(SfuTrackBodyDto, 32)
  tracks?: unknown;
}

/** `PUT calls/sfu/renegotiate`: answers the offer a pull returned. */
@StrictBody()
export class SfuRenegotiateBodyDto {
  @IsOptional()
  roomId?: unknown;
  @IsOptional()
  sessionId?: unknown;
  @IsOptional()
  @NestedIfObject(SessionDescriptionBodyDto)
  sessionDescription?: unknown;
}

/** `POST calls/sfu/leave`: gives the seat back. */
@StrictBody()
export class SfuLeaveBodyDto {
  @IsOptional()
  roomId?: unknown;
  @IsOptional()
  sessionId?: unknown;
}
