import { Module } from '@nestjs/common';
import { MediaController } from './media.controller';
import { MEDIA_INDEX, MediaService, bootMediaIndex } from './media.service';
import { StorageService } from './storage.service';
import { UploadSessionService } from './upload-session.service';
import { LiveSegmentsService } from './live-segments.service';
import { LiveSegmentStore } from './live-segment-store';
import { RetentionBootstrap } from './retention-settings';

@Module({
  controllers: [MediaController],
  providers: [
    // The index in Postgres, booted before any provider that reads it (media-index.ts).
    { provide: MEDIA_INDEX, useFactory: bootMediaIndex },
    MediaService,
    StorageService,
    UploadSessionService,
    LiveSegmentStore,
    LiveSegmentsService,
    RetentionBootstrap,
  ],
})
export class MediaModule {}
