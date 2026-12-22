import { Controller, Get, Logger, UseGuards } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import {
  httpProbe,
  peerHealthUrls,
  readServiceHealth,
  type ServiceHealthReading,
} from './service-health';

/**
 * `GET /api/users/admin/service-health`: one reading per backend service for `/admin/status`, for the
 * PLATFORM ADMINS ONLY. A reading is a health probe made NOW (core-service asks its own database,
 * the others answer their liveness route over the Docker network); nothing is stored and no account
 * is named (charter principle 3: the admin observes the system, never a person).
 */
@Controller('users')
export class ServiceHealthController {
  private readonly logger = new Logger(ServiceHealthController.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  @UseGuards(NginxAuthGuard, GlobalAdminGuard)
  @Get('admin/service-health')
  async serviceHealth(): Promise<{ services: ServiceHealthReading[] }> {
    this.logger.debug('[HEALTH] service health read');
    const peers = peerHealthUrls();
    const services = await readServiceHealth(
      {
        core: () => this.dataSource.query('SELECT 1'),
        social: httpProbe(peers.social),
        'chat-delivery': httpProbe(peers['chat-delivery']),
        media: httpProbe(peers.media),
      },
      () => Date.now(),
      this.logger
    );
    return { services };
  }
}
