import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { RouteParams } from '../common/route-params';
import {
  BlobChunkDto,
  BlobChunkRefDto,
  ChallengeDto,
  DepositDto,
  DepositorDto,
  DepositorEntryDto,
  DepositorReadDto,
} from './dto/vss.dto';
import { VssEnabledGuard } from './vss-enabled.guard';
import { hex32OrNotFound } from './vss-params';
import { VssService } from './vss.service';

/**
 * The depositor's side: no account, whoever asks. Everybody files through here, a signed-in member
 * included, so the server cannot tell who has an account. nginx gives `/api/public/vss/` a location
 * of its own that drops the cookie, the authorization and the caller's address, and writes no
 * access line (docs/wiki/protocols/vss-dossiers-anonymous-path.md, "The anonymous path").
 *
 * NO CALL HERE MAY READ THE CLIENT'S ADDRESS, and none is throttled by it: the proof of work is what
 * a deposit costs.
 */
@RouteParams({ id: 'uuid', hash: 'opaque' })
@Controller('public/vss')
@UseGuards(VssEnabledGuard)
export class VssPublicController {
  constructor(private readonly vss: VssService) {}

  /** The schemes open to deposits. A 404 here means the feature is closed on this estate. */
  @Get('dispositifs')
  list() {
    return this.vss.listOpen();
  }

  /** The signed list of referents and the form. */
  @Get('dispositifs/:id')
  open(@Param('id') id: string) {
    return this.vss.open(id);
  }

  /** A form some chain entry published: a dossier keeps the one it was filed under. */
  @Get('dispositifs/:id/documents/:hash')
  document(@Param('id') id: string, @Param('hash') hash: string) {
    return this.vss.document(id, hex32OrNotFound(hash));
  }

  /** The work a deposit owes, for this very report. */
  @Post('dispositifs/:id/challenge')
  @HttpCode(200)
  challenge(@Param('id') id: string, @Body() dto: ChallengeDto) {
    return this.vss.challenge(id, dto.openHash);
  }

  /** Files a report. */
  @Post('dispositifs/:id/dossiers')
  @HttpCode(204)
  deposit(@Param('id') id: string, @Body() dto: DepositDto) {
    return this.vss.deposit(id, dto);
  }

  /** Reads one's own dossier. A POST, because the code's secrets are in the body. */
  @Post('dossier/read')
  @HttpCode(200)
  read(@Body() dto: DepositorReadDto) {
    return this.vss.depositorRead(dto);
  }

  /** Writes in one's own dossier. */
  @Post('dossier/entries')
  @HttpCode(200)
  append(@Body() dto: DepositorEntryDto) {
    return this.vss.depositorAppend(dto);
  }

  // --- Attachments (`vss-blobs.ts`) ---------------------------------------------------------------

  /** Sends one chunk of a file of one's own report. */
  @Post('dossier/blobs/put')
  @HttpCode(204)
  putBlobChunk(@Body() dto: BlobChunkDto) {
    return this.vss.putBlobChunk(dto);
  }

  /** The chunks one's own dossier holds, per file. */
  @Post('dossier/blobs')
  @HttpCode(200)
  heldBlobs(@Body() dto: DepositorDto) {
    return this.vss.heldBlobs(dto);
  }

  /** Reads one chunk of a file of one's own report. */
  @Post('dossier/blobs/get')
  @HttpCode(200)
  blobChunk(@Body() dto: BlobChunkRefDto) {
    return this.vss.depositorBlobChunk(dto);
  }
}
