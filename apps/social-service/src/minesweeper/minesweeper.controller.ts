import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Logger,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CLIENT_VERSION_HEADER, clientVersionOf } from '../common/client-version';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { UserResourceThrottlerGuard } from '../common/guards/user-resource-throttler.guard';
import { BanMinesweeperUserDto } from './dto/ban-minesweeper-user.dto';
import { DeclareAchievementDto } from './dto/declare-achievement.dto';
import { RecordMinesweeperLossDto } from './dto/record-minesweeper-loss.dto';
import { StartMinesweeperDto } from './dto/start-minesweeper.dto';
import { SubmitMinesweeperDto } from './dto/submit-minesweeper.dto';
import { unpackMoves } from './movePacking';
import { DECLARE_EVENTS } from './minesweeper.achievements';
import { describeUnlocked, localeOf } from './minesweeper.achievements.texts';
import { SaveMedalChoiceDto } from './dto/save-medal-choice.dto';
import { MinesweeperMedalsService } from './minesweeper.medals.service';
import { MinesweeperPlayerService } from './minesweeper.player.service';
import { MinesweeperService } from './minesweeper.service';
import { RouteParams } from '../common/route-params';
import { minesweeperAreaRefusal } from '../common/minesweeper-refusal-codes';

/** The events one player may declare a minute: a game sends a handful, a loop is refused. */
const DECLARE_PER_MINUTE = 30;

/** Ranked Minesweeper API - challenges, verified submits, leaderboard. */
@RouteParams({ id: 'uuid', scoreId: 'uuid', userId: 'opaque' })
@Controller('minesweeper')
@UseGuards(NginxAuthGuard)
export class MinesweeperController {
  private readonly logger = new Logger(MinesweeperController.name);

  constructor(
    private readonly minesweeperService: MinesweeperService,
    private readonly playerService: MinesweeperPlayerService,
    private readonly medals: MinesweeperMedalsService
  ) {}

  /** Issues a seeded challenge; server clock starts here. */
  @Post('challenges')
  start(
    @Headers('x-user-id') userId: string,
    @Headers(CLIENT_VERSION_HEADER) clientVersion: string | string[] | undefined,
    @Body() dto?: StartMinesweeperDto
  ) {
    return this.minesweeperService.startChallenge(
      userId,
      dto?.maxGeneratorVersion,
      clientVersionOf(clientVersion)
    );
  }

  /** The client's first dig of a challenge: idempotent, a submit implies it (`played` in the stats). */
  @Post('challenges/:id/started')
  started(@Headers('x-user-id') userId: string, @Param('id') challengeId: string) {
    return this.minesweeperService.markStarted(userId, challengeId);
  }

  /** Replays moves against the challenge seed; stores the claimed time of a verified win. */
  @Post('challenges/:id/submit')
  submit(
    @Headers('x-user-id') userId: string,
    @Param('id') challengeId: string,
    @Body() dto: SubmitMinesweeperDto,
    @Headers('accept-language') acceptLanguage?: string
  ) {
    if (dto.packedMoves !== undefined) {
      const moves = unpackMoves(dto.packedMoves);
      if (!moves)
        throw new BadRequestException(minesweeperAreaRefusal('MINESWEEPER_MOVE_LOG_INVALID'));
      dto.moves = moves;
    } else {
      // The removal condition of docs/wiki/legacy-compatibility.md reads this line at INFO level, which
      // production keeps: it falls silent once no build sends the `moves` array any more.
      this.logger.log(`[LEGACY] submit carries the moves array (${dto.moves?.length ?? 0})`);
    }
    // A secret achievement this win just EARNED carries its name and criterion, in the caller's language: that text
    // lives on the server only (`minesweeper.achievements.texts.ts`).
    const locale = localeOf(acceptLanguage);
    return Promise.resolve(this.minesweeperService.submit(userId, challengeId, dto)).then((out) => {
      const unlocked = (out as { achievements?: unknown } | null | undefined)?.achievements;
      if (!Array.isArray(unlocked)) return out;
      return { ...out, achievements: describeUnlocked(unlocked, locale) };
    });
  }

  /** Best verified time per user, sorted ascending; `offset` pages down it, `total` ends it. */
  @Get('leaderboard')
  leaderboard(
    @Headers('x-user-id') userId: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('promo') promo?: string,
    @Headers('x-global-admin') globalAdmin?: string
  ) {
    const n = limit ? Number.parseInt(limit, 10) : undefined;
    const o = offset ? Number.parseInt(offset, 10) : undefined;
    let promoYear: number | undefined;
    if (promo !== undefined && promo !== '') {
      promoYear = Number.parseInt(promo, 10);
      // A promo is an entry year: anything else is a client defect, refused rather than ignored.
      if (!Number.isInteger(promoYear) || promoYear < 1816 || promoYear > 3000) {
        throw new BadRequestException(minesweeperAreaRefusal('MINESWEEPER_PROMO_INVALID'));
      }
    }
    return this.minesweeperService.leaderboard(
      Number.isFinite(n) ? n : undefined,
      userId,
      Number.isFinite(o) ? o : undefined,
      promoYear,
      // A global admin's ranking says which places are worth a read; a member's says nothing of it.
      globalAdmin === 'true'
    );
  }

  /** The promos that have a ranking, and the caller's own, for the per-promo tab. */
  @Get('promos')
  promos(@Headers('x-user-id') userId: string) {
    return this.minesweeperService.promos(userId);
  }

  /**
   * The phone declares an event the server cannot see (only a won game reaches it): the event must be declarable and
   * the ranked challenge, when one is needed, the caller's and started. Returns what was newly earned, a secret one
   * with its name and art in the caller's language, like a submit. Bounded per user: a stuck loop cannot drive it.
   */
  @Post('achievements/declare')
  @UseGuards(UserResourceThrottlerGuard)
  @Throttle({ default: { limit: DECLARE_PER_MINUTE, ttl: 60_000 } })
  async declareAchievement(
    @Headers('x-user-id') userId: string,
    @Body() dto: DeclareAchievementDto,
    @Headers('accept-language') acceptLanguage?: string
  ) {
    const out = await this.minesweeperService.declareAchievement(
      userId,
      DECLARE_EVENTS[dto.event],
      dto.challengeId
    );
    return { achievements: describeUnlocked(out.achievements, localeOf(acceptLanguage)) };
  }

  /**
   * The summary of a ranked game the caller lost or left (owner, 2026-12-26): a duration, the cells opened, the mines
   * found and the flags put - never the moves. Idempotent on the challenge id; bounded per user. It only ever adds to
   * the caller's own totals: no rank, no score and no other member's view reads it.
   */
  @Post('losses')
  @UseGuards(UserResourceThrottlerGuard)
  @Throttle({ default: { limit: DECLARE_PER_MINUTE, ttl: 60_000 } })
  recordLoss(@Headers('x-user-id') userId: string, @Body() dto: RecordMinesweeperLossDto) {
    return this.playerService.recordLoss(userId, dto);
  }

  /** The caller's earned achievements and the COUNT of locked secrets (never their names). */
  @Get('achievements')
  async ownAchievements(
    @Headers('x-user-id') userId: string,
    @Headers('accept-language') acceptLanguage?: string
  ) {
    const view = await this.minesweeperService.ownAchievements(userId, localeOf(acceptLanguage));
    return this.medals.decorate(view, userId, true);
  }

  /**
   * The player's choice of medals: the five of the profile strip (null = the five rarest they hold) and the ones hidden
   * from the other members. Only medals they hold can be named. Bounded per user.
   */
  @Put('achievements/choice')
  @UseGuards(UserResourceThrottlerGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async saveMedalChoice(
    @Headers('x-user-id') userId: string,
    @Body() dto: SaveMedalChoiceDto,
    @Headers('accept-language') acceptLanguage?: string
  ) {
    const view = await this.minesweeperService.ownAchievements(userId, localeOf(acceptLanguage));
    await this.medals.save(
      userId,
      view.earned.map((e) => e.id),
      dto.strip ?? null,
      dto.masked
    );
    return this.medals.decorate(view, userId, true);
  }

  /**
   * A player's public achievements: earned only, nothing about losses. Like the caller's own list, this route is
   * open to every signed-in account on purpose (it matches `users/:userId`, the profile read it sits beside): what it
   * hides is decided by the service (a banned player, the other side of the review cohort), not by a gate here.
   */
  @Get('users/:userId/achievements')
  async userAchievements(
    @Headers('x-user-id') viewerId: string,
    @Param('userId') targetUserId: string,
    @Headers('accept-language') acceptLanguage?: string
  ) {
    const view = await this.minesweeperService.userAchievements(
      targetUserId,
      viewerId,
      localeOf(acceptLanguage)
    );
    return this.medals.decorate(view, targetUserId, viewerId === targetUserId);
  }

  /**
   * A player's profile (owner, 2026-12-17): what they ACHIEVED in ranked games. Open to every signed-in account on the
   * ranking's own terms; `self` is decided by the caller's id, never by a parameter. Another member's answer has no
   * defeat, no games played and no rate (`shapeProfile`).
   */
  @Get('users/:userId/profile')
  playerProfile(@Headers('x-user-id') viewerId: string, @Param('userId') targetUserId: string) {
    return this.playerService.profile(targetUserId, viewerId);
  }

  /** Caller's personal best + rank, if any. */
  @Get('me')
  me(@Headers('x-user-id') userId: string) {
    return this.minesweeperService.me(userId);
  }

  /**
   * Public standing for a profile badge: personal best + rank, or null body fields
   * when the user has never submitted a verified clear.
   */
  @Get('users/:userId')
  async userStanding(
    @Headers('x-user-id') viewerId: string,
    @Param('userId') targetUserId: string
  ) {
    const standing = await this.minesweeperService.userStanding(targetUserId, viewerId);
    if (!standing) {
      return { personalBestMs: null as number | null, rank: null as number | null };
    }
    return standing;
  }

  /**
   * The timed move log and board of one verified win, to watch it back. OPEN TO EVERY SIGNED-IN
   * MEMBER (owner, 2026-11-18): a score on the ranking is already public, and so is how it was
   * played. A global admin additionally sees what the ranking hides (a banned player's games).
   */
  @Get('scores/:scoreId/replay')
  replay(
    @Headers('x-user-id') viewerId: string,
    @Headers('x-global-admin') globalAdmin: string | undefined,
    @Param('scoreId') scoreId: string
  ) {
    return this.minesweeperService.replay(scoreId, viewerId, globalAdmin === 'true');
  }

  // ---- Moderation: global admins only (`X-Global-Admin`, set by nginx from the JWT claim) ----

  /**
   * The rhythm of one game against the same player's others and everybody else's, for a moderator judging a cheat
   * (owner, 2026-12-09). Global admins only: it is evidence about a person.
   */
  @Get('scores/:scoreId/profile')
  @UseGuards(GlobalAdminGuard)
  profile(@Headers('x-user-id') adminId: string, @Param('scoreId') scoreId: string) {
    return this.minesweeperService.profile(scoreId, adminId);
  }

  /** Removes one verified score. The player keeps their others. */
  @Delete('scores/:scoreId')
  @UseGuards(GlobalAdminGuard)
  removeScore(@Headers('x-user-id') adminId: string, @Param('scoreId') scoreId: string) {
    return this.minesweeperService.removeScore(scoreId, adminId);
  }

  /** Everyone banned from the ranked game. */
  @Get('bans')
  @UseGuards(GlobalAdminGuard)
  listBans() {
    return this.minesweeperService.listBans();
  }

  /** Bans a user from the ranked game; their scores are kept, hidden, until the ban is lifted. */
  @Post('bans')
  @UseGuards(GlobalAdminGuard)
  ban(@Headers('x-user-id') adminId: string, @Body() dto: BanMinesweeperUserDto) {
    return this.minesweeperService.ban(dto.userId, dto.reason, adminId);
  }

  /** Lifts a ban. */
  @Delete('bans/:userId')
  @UseGuards(GlobalAdminGuard)
  unban(@Headers('x-user-id') adminId: string, @Param('userId') userId: string) {
    return this.minesweeperService.unban(userId, adminId);
  }
}
