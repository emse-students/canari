import { Body, Controller, Headers, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { RouteParams } from '../common/route-params';
import { BioErasureService } from './bio-erasure.service';
import { EraseBioDto, eraseBioPipe } from './dto/erase-bio.dto';

/**
 * A moderator erases a person's bio (owner, 2026-11-15, decision 16; backlog
 * `p2-a-moderator-erases-a-bio`). Its own controller: `UsersController` is constructed positionally
 * by seven specs, and this route shares nothing with its other writers.
 */
@RouteParams({ id: 'opaque' })
@Controller('users')
export class BioErasureController {
  constructor(private readonly erasures: BioErasureService) {}

  /**
   * Empties the bio of `:id`. The platform admin, or a BDE moderator of one of the person's spaces
   * (judged by social-service). The body is `{ reason }` (REQUIRED, recorded with the erased text) and nothing else - any other field is a 400
   * `BIO_ERASURE_TAKES_NO_TEXT`, so the route can never become a rewrite.
   */
  @UseGuards(NginxAuthGuard)
  @Post(':id/bio/erase')
  @HttpCode(204)
  async erase(
    @Param('id') targetId: string,
    @Headers('x-user-id') actorId: string,
    @Headers('x-global-admin') globalAdmin: string | undefined,
    @Body(eraseBioPipe) dto: unknown
  ): Promise<void> {
    // `eraseBioPipe` returns an EraseBioDto; the parameter is `unknown` so the global whitelist pipe
    // skips it (see the pipe) and cannot strip a `bio` before the route refuses it.
    const { reason, reasonShown } = dto as EraseBioDto;
    await this.erasures.erase({
      actorId,
      isGlobalAdmin: globalAdmin === 'true',
      targetId,
      reason,
      reasonShown: reasonShown === true,
    });
  }
}
