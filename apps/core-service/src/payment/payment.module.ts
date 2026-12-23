import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from '../users/entities/user.entity';
import { LydiaCredentialsService } from './lydia-credentials.service';
import { LydiaCredentialsAdminController } from './lydia-credentials-admin.controller';
import { PaymentController } from './payment.controller';
import { LydiaCashiersController } from './lydia-cashiers.controller';
import { InternalLydiaCashiersController } from './internal-lydia-cashiers.controller';
import { PaymentService } from './payment.service';
import { PaymentWebhookController } from './webhook.controller';
import { RefundController } from './refund.controller';
import { PlatformModule } from '../platform/platform.module';

@Module({
  imports: [PlatformModule, TypeOrmModule.forFeature([User])],
  controllers: [
    PaymentController,
    PaymentWebhookController,
    RefundController,
    LydiaCashiersController,
    InternalLydiaCashiersController,
    LydiaCredentialsAdminController,
  ],
  providers: [PaymentService, LydiaCredentialsService],
  exports: [PaymentService],
})
export class PaymentModule {}
