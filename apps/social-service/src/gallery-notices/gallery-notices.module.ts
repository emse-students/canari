import { Module } from '@nestjs/common';
import { GalleryNoticesController } from './gallery-notices.controller';
import { GalleryNoticesService } from './gallery-notices.service';
import { PushService } from '../push/push.service';

/** MiGallery's notice receiver (N1). Switched on by `MIGALLERY_NOTICE_KEY`; absent (404) without it. */
@Module({
  controllers: [GalleryNoticesController],
  providers: [GalleryNoticesService, PushService],
  exports: [GalleryNoticesService],
})
export class GalleryNoticesModule {}
