import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Logger,
  Param,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { RouteParams } from '../common/route-params';
import { clientAddress } from '../common/client-address';
import { CanaquizEnabledGuard } from './canaquiz-enabled.guard';
import { CanaquizClock } from './canaquiz-events';
import { CANAQUIZ_GUEST_TOKEN_INVALID, CANAQUIZ_STALE_GAME_MS } from './canaquiz-game.constants';
import { CanaquizGameService } from './canaquiz-game.service';
import { guestTokenSecret } from '../secrets/own-secrets';
import { mintGuestToken, readGuestToken } from './canaquiz-guest-token';
import { AnswerDto, GuestJoinDto } from './dto/game.dto';

/**
 * CanaQuiz for a visitor with no account (slice 3). Reached through nginx's public prefix
 * (`/api/public/canaquiz/...`, trust headers stripped): there is no session, so the identity is the
 * GUEST GAME TOKEN minted at join, sent as `Authorization: Bearer`, valid for ONE player of ONE game.
 * Same lock as every CanaQuiz route (404 while `CANAQUIZ_ENABLED` is off). The state, the answer and
 * the rest of the game are the member routes' own service calls, so the two cannot drift.
 */
@RouteParams({ id: 'uuid' })
@Controller('public/canaquiz')
@UseGuards(CanaquizEnabledGuard)
export class CanaquizGuestController {
  private readonly logger = new Logger(CanaquizGuestController.name);

  constructor(
    private readonly games: CanaquizGameService,
    private readonly clock: CanaquizClock
  ) {}

  /** A visitor joins by code with a pseudonym; the answer carries the token that IS the player. */
  @Post('games/join')
  @HttpCode(200)
  async join(@Req() req: Parameters<typeof clientAddress>[0], @Body() dto: GuestJoinDto) {
    const joined = await this.games.joinGuest(
      dto.code,
      dto.pseudonym,
      clientAddress(req),
      dto.character
    );
    const token = mintGuestToken(
      { gameId: joined.gameId, playerId: joined.playerId },
      guestTokenSecret(),
      this.clock.now(),
      CANAQUIZ_STALE_GAME_MS
    );
    return { ...joined, token };
  }

  /** The state of the guest's game, scoped to that guest like a member's. */
  @Get('games/:id/state')
  state(@Headers('authorization') auth: string | undefined, @Param('id') id: string) {
    return this.games.stateFor(id, { guestPlayerId: this.playerOf(auth, id) });
  }

  /** A guest's answer to the open question (idempotent by game, question, player). */
  @Post('games/:id/answer')
  @HttpCode(200)
  answer(
    @Headers('authorization') auth: string | undefined,
    @Param('id') id: string,
    @Body() dto: AnswerDto
  ) {
    return this.games.answer(
      id,
      { guestPlayerId: this.playerOf(auth, id) },
      dto.questionIndex,
      dto.answer
    );
  }

  /** The player a bearer token names in game `gameId`; any failure is one 401, logged here. */
  private playerOf(auth: string | undefined, gameId: string): string {
    const raw = auth?.startsWith('Bearer ') ? auth.slice('Bearer '.length) : undefined;
    const claims = readGuestToken(raw, guestTokenSecret(), this.clock.now());
    if (!claims || claims.gameId !== gameId) {
      this.logger.log(
        `[CANAQUIZ] guest token refused for game ${gameId.slice(0, 8)}: ${claims ? 'another game' : 'missing, expired or forged'}`
      );
      throw new UnauthorizedException({
        statusCode: 401,
        code: CANAQUIZ_GUEST_TOKEN_INVALID,
        message: 'This game pass is not valid.',
      });
    }
    return claims.playerId;
  }
}
