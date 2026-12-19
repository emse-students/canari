import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  VssChainEntryRow,
  VssDossierBlobRow,
  VssDispositifRow,
  VssDocumentRow,
  VssDossierEntryRow,
  VssDossierReaderRow,
  VssDossierRow,
} from './entities/vss.entity';
import { VssPublicController } from './vss-public.controller';
import { VssController } from './vss.controller';
import { VssService } from './vss.service';

/** The VSS reporting scheme, behind `VSS_ENABLED`; docs/wiki/vss-reporting.md. */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      VssDispositifRow,
      VssChainEntryRow,
      VssDocumentRow,
      VssDossierRow,
      VssDossierEntryRow,
      VssDossierReaderRow,
      VssDossierBlobRow,
    ]),
  ],
  controllers: [VssController, VssPublicController],
  providers: [VssService],
})
export class VssModule {}
