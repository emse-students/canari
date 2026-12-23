import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  VssChainEntryRow,
  VssDossierBlobRow,
  VssDispositifRow,
  VssDocumentRow,
  VssDossierEntryRow,
  VssDossierNoteRow,
  VssDossierReaderRow,
  VssDossierRevocationRow,
  VssDossierRow,
  VssDossierTombstoneDeviceRow,
  VssDossierTombstoneRow,
} from './entities/vss.entity';
import { PushService } from '../push/push.service';
import { VssActivityService } from './vss-activity';
import { VssLifeScheduler, VssLifeService } from './vss-life.service';
import { VssPairingController } from './vss-pairing.controller';
import { VssPairingService } from './vss-pairing.service';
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
      VssDossierNoteRow,
      VssDossierReaderRow,
      VssDossierBlobRow,
      VssDossierTombstoneRow,
      VssDossierTombstoneDeviceRow,
      VssDossierRevocationRow,
    ]),
  ],
  controllers: [VssController, VssPublicController, VssPairingController],
  providers: [
    VssService,
    VssActivityService,
    VssLifeService,
    VssLifeScheduler,
    VssPairingService,
    PushService,
  ],
})
export class VssModule {}
