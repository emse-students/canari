import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { RouteParams } from '../common/route-params';
import {
  AckDestroyedDto,
  ChainEntryDto,
  CreateDispositifDto,
  DossierEntryDto,
  RestoreEntriesDto,
} from './dto/vss.dto';
import { VssEnabledGuard } from './vss-enabled.guard';
import { hex16OrNotFound, hex32OrNotFound } from './vss-params';
import { VssService } from './vss.service';

/**
 * The referents' side, signed in. The account says whose devices ask; what they may read is decided
 * by the signed chain and the dossier's own log. A global administrator creates a scheme and gets
 * nothing else here: no route of this controller shows them a dossier.
 */
@RouteParams({ id: 'uuid', dossier: 'opaque', blob: 'opaque', index: 'opaque', signer: 'opaque' })
@Controller('vss')
@UseGuards(VssEnabledGuard, NginxAuthGuard)
export class VssController {
  constructor(private readonly vss: VssService) {}

  /** The schemes this account serves. */
  @Get('dispositifs')
  mine(@Headers('x-user-id') userId: string) {
    return this.vss.listMine(userId);
  }

  /** Creates a scheme, whose root referent must then sign its first entry. */
  @Post('dispositifs')
  @UseGuards(GlobalAdminGuard)
  create(@Headers('x-user-id') userId: string, @Body() dto: CreateDispositifDto) {
    return this.vss.create(userId, dto);
  }

  /** Appends a signed act to the list of referents. */
  @Post('dispositifs/:id/chain')
  @HttpCode(200)
  act(@Headers('x-user-id') userId: string, @Param('id') id: string, @Body() dto: ChainEntryDto) {
    return this.vss.appendChain(userId, id, dto);
  }

  /** Hands back to a restored server the chain entries it lost. */
  @Post('dispositifs/:id/chain/restore')
  @HttpCode(200)
  restoreChain(
    @Headers('x-user-id') userId: string,
    @Param('id') id: string,
    @Body() dto: RestoreEntriesDto
  ) {
    return this.vss.restoreChain(userId, id, dto.entries);
  }

  /** The dossiers this account reads. */
  @Get('dispositifs/:id/dossiers')
  dossiers(@Headers('x-user-id') userId: string, @Param('id') id: string) {
    return this.vss.listDossiers(userId, id);
  }

  /** The dossiers destroyed that this device has not yet confirmed: opaque ids, nothing more. */
  @Get('dispositifs/:id/destroyed')
  destroyed(
    @Headers('x-user-id') userId: string,
    @Param('id') id: string,
    @Query('device') device: string,
    @Query('after') after?: string
  ) {
    return this.vss.listDestroyed(
      userId,
      id,
      hex32OrNotFound(device),
      after ? hex32OrNotFound(after) : ''
    );
  }

  /** Whether THIS device still reads a dossier: 200, 410 destroyed (it owes the confirmation) or 404. */
  @Get('dispositifs/:id/dossiers/:dossier/reader')
  reader(
    @Headers('x-user-id') userId: string,
    @Param('id') id: string,
    @Param('dossier') dossier: string,
    @Query('device') device: string
  ) {
    return this.vss.readerProbe(userId, id, hex32OrNotFound(dossier), hex32OrNotFound(device));
  }

  /** A device confirms it forgot dossiers; idempotent. */
  @Post('dispositifs/:id/destroyed/ack')
  @HttpCode(200)
  ackDestroyed(
    @Headers('x-user-id') userId: string,
    @Param('id') id: string,
    @Body() dto: AckDestroyedDto
  ) {
    return this.vss.ackDestroyed(userId, id, dto.device, dto.dossiers);
  }

  /** One dossier's log, from entry `from`. */
  @Get('dossiers/:dossier/entries')
  read(
    @Headers('x-user-id') userId: string,
    @Param('dossier') dossier: string,
    @Query('from', new DefaultValuePipe(0), ParseIntPipe) from: number
  ) {
    return this.vss.referentRead(userId, hex32OrNotFound(dossier), from);
  }

  /** The name of the account a signed report of this dossier names: unlogged, see the service. */
  @Get('dossiers/:dossier/names/:signer')
  signerName(
    @Headers('x-user-id') userId: string,
    @Param('dossier') dossier: string,
    @Param('signer') signer: string
  ) {
    return this.vss.signerName(userId, hex32OrNotFound(dossier), signer);
  }

  /** Hands back to a restored server the entries of a dossier it lost. */
  @Post('dossiers/:dossier/restore')
  @HttpCode(200)
  restoreDossier(
    @Headers('x-user-id') userId: string,
    @Param('dossier') dossier: string,
    @Body() dto: RestoreEntriesDto
  ) {
    return this.vss.restoreDossier(userId, hex32OrNotFound(dossier), dto.entries);
  }

  /** A dossier's notes, from entry `from`: the referents' alone, never served to the depositor. */
  @Get('dossiers/:dossier/notes')
  readNotes(
    @Headers('x-user-id') userId: string,
    @Param('dossier') dossier: string,
    @Query('from', new DefaultValuePipe(0), ParseIntPipe) from: number
  ) {
    return this.vss.notesRead(userId, hex32OrNotFound(dossier), from);
  }

  /** Writes in a dossier's notes. */
  @Post('dossiers/:dossier/notes')
  @HttpCode(200)
  appendNote(
    @Headers('x-user-id') userId: string,
    @Param('dossier') dossier: string,
    @Body() dto: DossierEntryDto
  ) {
    return this.vss.notesAppend(userId, hex32OrNotFound(dossier), dto.entry);
  }

  /** Hands back to a restored server the notes it lost. */
  @Post('dossiers/:dossier/notes/restore')
  @HttpCode(200)
  restoreNotes(
    @Headers('x-user-id') userId: string,
    @Param('dossier') dossier: string,
    @Body() dto: RestoreEntriesDto
  ) {
    return this.vss.restoreNotes(userId, hex32OrNotFound(dossier), dto.entries);
  }

  /** Writes in a dossier. */
  @Post('dossiers/:dossier/entries')
  @HttpCode(200)
  append(
    @Headers('x-user-id') userId: string,
    @Param('dossier') dossier: string,
    @Body() dto: DossierEntryDto
  ) {
    return this.vss.referentAppend(userId, hex32OrNotFound(dossier), dto.entry);
  }

  // --- Attachments (`vss-blobs.ts`) ---------------------------------------------------------------

  /** The files of a dossier, and the chunks the server holds of each. */
  @Get('dossiers/:dossier/blobs')
  blobs(@Headers('x-user-id') userId: string, @Param('dossier') dossier: string) {
    return this.vss.referentBlobs(userId, hex32OrNotFound(dossier));
  }

  /** One chunk of a file of a dossier. */
  @Get('dossiers/:dossier/blobs/:blob/:index')
  blobChunk(
    @Headers('x-user-id') userId: string,
    @Param('dossier') dossier: string,
    @Param('blob') blob: string,
    @Param('index', ParseIntPipe) index: number
  ) {
    return this.vss.referentBlobChunk(
      userId,
      hex32OrNotFound(dossier),
      hex16OrNotFound(blob),
      index
    );
  }
}
