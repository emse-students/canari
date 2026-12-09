import { Body, Controller, Headers, Logger, Post } from '@nestjs/common';
import { assertInternalSecret } from './internal-secret.util';
import { UnclassifiedMediaPass, type PassSummary } from './unclassified-media-pass.service';

/**
 * `POST /api/internal/media/classify-unclassified` - the one-off classification pass (register C6).
 * Internal-only like its neighbours (nginx routes no `/api/internal/` path), `X-Internal-Secret`
 * checked all the same. DRY-RUN BY DEFAULT: only `{"apply": true}` writes.
 */
@Controller('internal/media')
export class UnclassifiedMediaPassController {
  private readonly logger = new Logger(UnclassifiedMediaPassController.name);

  constructor(private readonly pass: UnclassifiedMediaPass) {}

  @Post('classify-unclassified')
  async classify(
    @Body() body: { apply?: unknown; scope?: unknown } | undefined,
    @Headers('x-internal-secret') secret: string | undefined
  ): Promise<PassSummary> {
    assertInternalSecret(secret);
    const apply = body?.apply === true;
    const scope = body?.scope === 'all' ? 'all' : 'recreated';
    this.logger.log(`[MEDIA-CLASS] requested, ${apply ? 'apply' : 'dry-run'}, scope ${scope}`);
    return this.pass.run(apply, Date.now(), scope);
  }
}
