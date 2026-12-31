import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { RouteParams } from '../common/route-params';
import { CanaquizEnabledGuard } from './canaquiz-enabled.guard';
import { CanaquizGameService } from './canaquiz-game.service';
import {
  AnswerDto,
  CreateGameDto,
  EditIdeaDto,
  HideTypedTextDto,
  JoinGameDto,
  NextDto,
  SetJoinsDto,
  SetNameHiddenDto,
} from './dto/game.dto';

/**
 * CanaQuiz live game (slice 2). Same lock as authoring: 404 for everyone while `CANAQUIZ_ENABLED` is
 * off. Host routes answer 404 to anyone who does not host the game.
 */
@RouteParams({ id: 'uuid', playerId: 'uuid' })
@Controller('canaquiz')
@UseGuards(CanaquizEnabledGuard, NginxAuthGuard)
export class CanaquizGameController {
  constructor(private readonly games: CanaquizGameService) {}

  /** Host: creates a game of a quiz and returns its join code. */
  @Post('quizzes/:id/games')
  create(
    @Headers('x-user-id') userId: string,
    @Param('id') quizId: string,
    @Body() dto: CreateGameDto
  ) {
    return this.games.createGame(userId, quizId, dto.mode, {
      guestsAllowed: dto.guestsAllowed === true,
      pseudonyms: dto.pseudonyms === true,
    });
  }

  /** What joining a game asks of a member (the pseudonym or not), before the join itself. */
  @Get('games/access')
  access(@Headers('x-user-id') userId: string, @Query('code') code: string) {
    return this.games.accessOf(userId, code ?? '');
  }

  /** A member joins by the 6-digit code. */
  @Post('games/join')
  @HttpCode(200)
  join(@Headers('x-user-id') userId: string, @Body() dto: JoinGameDto) {
    return this.games.join(userId, dto.code, dto.pseudonym);
  }

  /** The state of a game for its host or one of its players. */
  @Get('games/:id/state')
  state(@Headers('x-user-id') userId: string, @Param('id') id: string) {
    return this.games.stateFor(id, userId);
  }

  /** Host only: the results of a finished game. */
  @Get('games/:id/results')
  results(@Headers('x-user-id') userId: string, @Param('id') id: string) {
    return this.games.resultsFor(id, userId);
  }

  @Post('games/:id/start')
  @HttpCode(200)
  start(@Headers('x-user-id') userId: string, @Param('id') id: string) {
    return this.games.start(id, userId);
  }

  @Post('games/:id/next')
  @HttpCode(200)
  next(@Headers('x-user-id') userId: string, @Param('id') id: string, @Body() dto: NextDto) {
    return this.games.next(id, userId, dto.from);
  }

  /** Host: closes or reopens the lobby to NEW players (a player who is in may always come back). */
  @Post('games/:id/joins')
  @HttpCode(200)
  joins(@Headers('x-user-id') userId: string, @Param('id') id: string, @Body() dto: SetJoinsDto) {
    return this.games.setJoinsOpen(id, userId, dto.open === true);
  }

  /** Host: removes a player from the game (the removed phone is told, and cannot come back). */
  @Delete('games/:id/players/:playerId')
  @HttpCode(200)
  removePlayer(
    @Headers('x-user-id') userId: string,
    @Param('id') id: string,
    @Param('playerId') playerId: string
  ) {
    return this.games.removePlayer(id, userId, playerId);
  }

  /** Host: hides (or shows again) a player's pseudonym from every other client and every result. */
  @Post('games/:id/players/:playerId/name-hidden')
  @HttpCode(200)
  nameHidden(
    @Headers('x-user-id') userId: string,
    @Param('id') id: string,
    @Param('playerId') playerId: string,
    @Body() dto: SetNameHiddenDto
  ) {
    return this.games.setNameHidden(id, userId, playerId, dto.hidden === true);
  }

  /** Host: hides a typed answer's text from every list and every result. */
  @Post('games/:id/answers/hide-text')
  @HttpCode(200)
  hideText(
    @Headers('x-user-id') userId: string,
    @Param('id') id: string,
    @Body() dto: HideTypedTextDto
  ) {
    return this.games.hideTypedText(id, userId, dto.questionIndex, dto.text);
  }

  /** Host, brainstorm group step: moves an idea to another group, or hides it. */
  @Post('games/:id/ideas/:ideaId')
  @HttpCode(200)
  editIdea(
    @Headers('x-user-id') userId: string,
    @Param('id') id: string,
    @Param('ideaId', ParseUUIDPipe) ideaId: string,
    @Body() dto: EditIdeaDto
  ) {
    return this.games.editIdea(id, userId, ideaId, dto);
  }

  @Post('games/:id/end')
  @HttpCode(200)
  end(@Headers('x-user-id') userId: string, @Param('id') id: string) {
    return this.games.end(id, userId);
  }

  /** A player's answer to the open question (idempotent by game, question, player). */
  @Post('games/:id/answer')
  @HttpCode(200)
  answer(@Headers('x-user-id') userId: string, @Param('id') id: string, @Body() dto: AnswerDto) {
    return this.games.answer(id, userId, dto.questionIndex, dto.answer);
  }
}
