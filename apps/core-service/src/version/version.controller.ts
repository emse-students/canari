import { Controller, Get, Header } from '@nestjs/common';
import { VersionService, type AppVersionResponse } from './version.service';

/** Public app version endpoint for client update checks. */
@Controller('version')
export class VersionController {
  constructor(private readonly versionService: VersionService) {}

  /**
   * Latest deployed app version and platform gates (maintenance, min client version).
   *
   * `no-cache`, NOT `no-store`: a client may keep the body but must ask before reusing it, and
   * Express's weak ETag (a hash of the body) turns an unchanged answer into a bodiless 304. The
   * body carries no clock field (`version.controller.http.spec.ts` holds it), so an unchanged
   * switch IS an unchanged ETag, and a changed one (a maintenance flip) is a different one and a
   * full 200: nothing is ever served stale. Measured: ~6 reads per client per day, almost all
   * unchanged (backlog `repeated-reads-of-the-same-answer`, item 1).
   */
  @Get()
  @Header('Cache-Control', 'no-cache')
  getVersion(): Promise<AppVersionResponse> {
    return this.versionService.getVersion();
  }
}
