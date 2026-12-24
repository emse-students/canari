import { Body, Controller, Get, Headers, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { UserResourceThrottlerGuard } from '../common/guards/user-resource-throttler.guard';
import { RouteParams } from '../common/route-params';
import { PairingMessageDto } from './dto/vss.dto';
import { VssEnabledGuard } from './vss-enabled.guard';
import { hex32OrNotFound } from './vss-params';
import { VssPairingService } from './vss-pairing.service';

/** A PC polls while it waits for its phone, so a read is allowed far more often than a write. */
const READS_PER_MINUTE = 60;
const WRITES_PER_MINUTE = 10;

/**
 * The pairing mailbox of a referent's PC, signed in: the PC and the phone are both the referent's account.
 * Under `/api/vss/`, which nginx serves with no access line. The server keeps opaque bytes for minutes
 * and learns nothing of the scheme (docs/wiki/protocols/vss-referent-pc.md, "What the server learns").
 * Built ahead of the screens of slice 4.
 */
@RouteParams({ address: 'opaque' })
@Controller('vss/pairing')
@UseGuards(VssEnabledGuard, NginxAuthGuard, UserResourceThrottlerGuard)
export class VssPairingController {
  constructor(private readonly pairing: VssPairingService) {}

  /** The PC claims its address, signed in, BEFORE it draws the QR; idempotent for the same account while its claim lives; `replaced-expired` when it replaced its own expired one. */
  @Post(':address/claim')
  @HttpCode(200)
  @Throttle({ default: { limit: WRITES_PER_MINUTE, ttl: 60_000 } })
  async claim(@Headers('x-user-id') userId: string, @Param('address') address: string) {
    return this.pairing.claim(userId, Buffer.from(hex32OrNotFound(address), 'hex'));
  }

  /** Leaves one sealed message at an address its account claimed; the same bytes again are kept once. */
  @Post(':address')
  @HttpCode(204)
  @Throttle({ default: { limit: WRITES_PER_MINUTE, ttl: 60_000 } })
  async post(
    @Headers('x-user-id') userId: string,
    @Param('address') address: string,
    @Body() dto: PairingMessageDto
  ) {
    await this.pairing.post(
      userId,
      Buffer.from(hex32OrNotFound(address), 'hex'),
      Buffer.from(dto.message, 'base64')
    );
  }

  /** The live messages of an address, as many times as asked until the PC acknowledges or they expire. */
  @Get(':address')
  @Throttle({ default: { limit: READS_PER_MINUTE, ttl: 60_000 } })
  async read(@Headers('x-user-id') userId: string, @Param('address') address: string) {
    const { state, messages } = await this.pairing.read(
      userId,
      Buffer.from(hex32OrNotFound(address), 'hex')
    );
    return { state, messages: messages.map((m) => m.toString('base64')) };
  }

  /** The PC took its messages: they are deleted, with the account column. Idempotent. */
  @Post(':address/ack')
  @HttpCode(204)
  @Throttle({ default: { limit: WRITES_PER_MINUTE, ttl: 60_000 } })
  async acknowledge(@Headers('x-user-id') userId: string, @Param('address') address: string) {
    await this.pairing.acknowledge(userId, Buffer.from(hex32OrNotFound(address), 'hex'));
  }
}
