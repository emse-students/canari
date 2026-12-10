import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Logger,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { AccountThrottlerGuard } from '../common/guards/account-throttler.guard';
import { RouteParams } from '../common/route-params';
import { SubmitAppLogDto } from './dto/submit-app-log.dto';
import { AppLogService, type AppLogSummary } from './app-log.service';

/** Sending: a member's own account, the signed-in caller only. */
@Controller('users/me/app-log')
export class AppLogSendController {
  constructor(private readonly logs: AppLogService) {}

  /**
   * Stores the log the member chose to send. The durable daily count lives in the service; this
   * per-minute throttle only stops a script hammering the cap check.
   */
  @Post()
  @HttpCode(201)
  @UseGuards(NginxAuthGuard, AccountThrottlerGuard)
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  submit(
    @Headers('x-user-id') xUserId: string,
    @Body() body: SubmitAppLogDto
  ): Promise<{ id: string }> {
    return this.logs.submit(xUserId.trim().toLowerCase(), body);
  }
}

/** Reading: platform administrators only. Every read of a text is logged with the admin's id. */
@RouteParams({ logId: 'uuid' })
@Controller('users/admin/app-logs')
export class AppLogAdminController {
  private readonly logger = new Logger(AppLogAdminController.name);

  constructor(private readonly logs: AppLogService) {}

  /** The logs received in the last 30 days, newest first, without their text. */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Get()
  list(): Promise<AppLogSummary[]> {
    return this.logs.list();
  }

  /** One log as plain text, the same file the member's export would have saved. */
  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Get(':logId')
  @Header('Content-Type', 'text/plain; charset=utf-8')
  async get(@Headers('x-user-id') xUserId: string, @Param('logId') id: string): Promise<string> {
    const row = await this.logs.get(id);
    this.logger.log(`[APP_LOG] ${xUserId.trim().toLowerCase()} read log ${id}`);
    return row.body;
  }
}
