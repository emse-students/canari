/**
 * MediaController
 *
 * Endpoints:
 *   GET  /media/limits  - The one ceiling, so no client has to be built carrying a copy of it
 *   POST /media/upload  - Receive an encrypted blob, store it, return { mediaId }
 *   GET  /media/:id     - Return the encrypted blob (client decrypts it), or one byte range of it
 *                         (206 + Content-Range) - how a segmented video is read while it plays
 *   POST   /media/upload/session            - open a resumable streamed upload (WP-S1)
 *   PUT    /media/upload/session/:id/parts/:index - one raw part, streamed to disk, never over 8 MiB
 *   GET    /media/upload/session/:id        - the parts the server holds (the resume fact)
 *   POST   /media/upload/session/:id/complete - assemble; idempotent
 *   DELETE /media/upload/session/:id        - cancel, release the budget now
 *   POST /media/touch   - Refresh the retention clock for media the client had cached locally
 *   DELETE /media/:id   - Remove a blob (server-to-server only: valid JWT + X-Internal-Secret)
 *   POST /media/internal/retention-class - set an object's retention class (X-Internal-Secret)
 *   GET  /media/internal/unclassified - one page of entries with no class (X-Internal-Secret)
 *   POST /media/internal/reel-claim - claim a CanaReel's blob for its author (X-Internal-Secret)
 *   POST /media/internal/reel-purge - end reels' blobs, per owner, with the reason (X-Internal-Secret)
 *   POST /media/internal/chat-reel-purge - a salon moderator's purge of a sent reel (X-Internal-Secret)
 *   POST /media/chat-reel/:id/hold - the sender's chat hold on a reel file (JWT, owner only)
 *   POST /media/internal/own-archive-delete - a withdrawn queued post's never-cited media, per
 *                         uploader (X-Internal-Secret; social-service checked no row cites them)
 *   POST /media/internal/form-file - store a form answer's file, plaintext, class form-file
 *   POST /media/internal/form-file-purge - delete form files, per uploader (X-Internal-Secret)
 *   GET  /media/internal/form-file/:id - read a form file, and nothing else (X-Internal-Secret)
 *   POST /media/internal/live/:liveId/:name - store one sealed live segment (X-Internal-Secret)
 *   POST /media/internal/live-purge - delete every segment of an ended live (X-Internal-Secret)
 *   POST /media/internal/live-segments-delete - delete named segments behind a RUNNING live's window (X-Internal-Secret)
 *   GET  /media/public/live/:liveId/:name - one sealed live segment, by the name its manifest gave
 *                         (NO JWT: ciphertext, cached by Canari's nginx - WP-L4)
 *   (the three live routes answer 404 unless LIVE_ENABLED=true - docs/wiki/services/lives.md)
 *
 * A `form-file` object is served by `GET /media/internal/form-file/:id` ONLY: `GET /media/:id` and
 * `GET /media/internal/:id` (the push media proxy's) answer 404 for it - neither has a per-object
 * ACL, and the file is plaintext.
 *
 * Authentication: Bearer JWT, ES256 verified with core-service's public key (`access-keys.ts`).
 * The token carries `sub` (userId). Deletion additionally requires the shared
 * X-Internal-Secret so only social-service (which owns association-admin authz) can
 * remove blobs - a logged-in client cannot delete another association's public assets.
 *
 * Size limit: the platform setting `media_max_mb` (migration 049, `/admin/platform`), read per request
 * through social-service's relay (`media-limit.ts`) and published by GET /media/limits so a client
 * never has to carry a build-time copy of it. There is no env var and no code constant.
 * The service never inspects the ciphertext content.
 */
import {
  Controller,
  Post,
  Get,
  Put,
  Delete,
  HttpCode,
  Param,
  Body,
  Res,
  Req,
  Headers,
  Query,
  UseInterceptors,
  UseGuards,
  UploadedFile,
  NotFoundException,
  GoneException,
  ForbiddenException,
  InternalServerErrorException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnauthorizedException,
  BadGatewayException,
  BadRequestException,
  UnprocessableEntityException,
  Logger,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Request, Response } from 'express';
import { pipeline, type Readable } from 'stream';
import {
  MediaService,
  boundedSharp,
  FORM_FILE_MAX_BYTES,
  isRetentionClass,
  CLAIMED_CLASSES,
  PENDING_CLAIM_CLASSES,
  SERVER_READ_ONLY_CLASS,
  type FormFilePurgeOutcome,
  type MediaStorageStats,
  REEL_PURGE_REASONS,
  type ReelPurgeOutcome,
  type ReelPurgeReason,
  type RetentionClass,
} from './media.service';
import { UploadSessionService } from './upload-session.service';
import { UPLOAD_TICKET_HEADER } from './upload-ticket';
import {
  LIVE_SEGMENT_MAX_BYTES,
  LiveSegmentsService,
  isLiveEnabled,
  type LivePurgeResult,
  LIVE_TRIM_MAX_NAMES,
  type LiveTrimResult,
} from './live-segments.service';
import { assertInternalSecret } from './internal-secret.util';
import { datingAccessToken, readAccessToken, type AccessCredential } from './access-token';
import { accessKeys, type AccessKeys } from './access-keys';
import { assertMintableUserId } from './user-id';
import { fetchLivesMode } from './lives-mode';
import { fetchMediaMaxBytes } from './media-limit';
import {
  CalendarSheetClaimBodyDto,
  DeleteLiveSegmentsBodyDto,
  InitChunkedUploadBodyDto,
  InitUploadSessionBodyDto,
  LiveIdBodyDto,
  MediaIdsBodyDto,
  OwnedMediaIdsBodyDto,
  OwnerIdBodyDto,
  PosterClaimBodyDto,
  PublicImageSizeBodyDto,
  PurgeItemsBodyDto,
  PurgeReelsBodyDto,
  ReclaimOrphansBodyDto,
  RemovePublicAssetsBodyDto,
  ReserveAssetDeletesBodyDto,
  CitationPinBodyDto,
  RetentionChangedBodyDto,
  RetentionClassBodyDto,
  SetRetentionClassBodyDto,
} from './internal-bodies.dto';
import { SINGLE_REQUEST_MAX_BYTES, SingleRequestBodyGuard } from './single-request-limit';
import { handedRetention, mediaRetention, type MediaRetentionDays } from './retention-settings';
import { requireUploadedFile, uploadedFileBuffer, uploadedFileMime } from './uploaded-file';
import { RouteParams } from '../common/route-params';
import { parsePublicAssetName, trueExtensionOf } from './public-asset-name';

const CHUNK_MAX_BYTES = 50 * 1024 * 1024;

/** Public branding images (association logos); JWT required for upload only. */
const PUBLIC_LOGO_MAX_BYTES = 2 * 1024 * 1024;
/** Browser cache for versioned logo URLs (`?v=` busts on re-upload); server retention is indefinite. */
const PUBLIC_ASSET_CACHE_MAX_AGE_SEC = 365 * 24 * 60 * 60;
const ALLOWED_PUBLIC_LOGO_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/**
 * The two bounds a public image is stored at. `logo` (the default, every caller before 2026-11-06)
 * is a 256 px badge; `content` is an image READ at the width of a card - a form question's picture -
 * so it keeps the client's own post preset (1600 px, `IMAGE_COMPRESS_PRESETS.post`) and is
 * re-encoded only to drop its metadata. Anything else the body names is the default: an old caller
 * sends nothing, and refusing over it would break a logo upload.
 */
export const PUBLIC_IMAGE_BOUNDS = {
  logo: { side: 256, quality: 90 },
  content: { side: 1600, quality: 85 },
} as const;
export type PublicImageSize = keyof typeof PUBLIC_IMAGE_BOUNDS;

/** The bound a request names, or `logo`. */
export function publicImageSize(value: unknown): PublicImageSize {
  return value === 'content' ? 'content' : 'logo';
}

/** Upper bound on a single POST /media/touch batch; the client batches well below this. */
const TOUCH_MAX_IDS = 500;

/** Upper bound on a single POST /media/internal/retention-class batch; social-service chunks to it. */
const RETENTION_CLASS_MAX_IDS = 500;

/**
 * The class a CLIENT upload names, read from its body.
 *
 * An unrecognised value is ignored rather than refused (an old client sends none, and failing an
 * upload over it would break posting; an unclassified object is KEPT). `form-file` is REFUSED: it is
 * the plaintext class only social-service may create (`POST internal/form-file`), and a client naming
 * it would mint an object nobody tracks, kept for ever and readable by nobody. A CLAIMED poster's
 * class (`poster`, `poster-association`) is refused too: only `internal/poster-claim` sets it, on
 * a `poster-pending` upload, and a client minting `poster-association` would keep its object past
 * its own erasure, bound to no space. A claimed month calendar class (`calendar-sheet`) likewise:
 * only `internal/calendar-sheet-claim` sets it.
 */
export function clientRetentionClass(value: unknown): RetentionClass | undefined {
  if (
    value === SERVER_READ_ONLY_CLASS ||
    (typeof value === 'string' && CLAIMED_CLASSES.has(value))
  ) {
    throw new BadRequestException(`class '${String(value)}' is not a client upload class`);
  }
  return isRetentionClass(value) ? value : undefined;
}

/** The part index and declared length of a part PUT, the same on both of its routes. */
function partRequest(index: string, req: Request) {
  // Digits only: `Number('')` and `Number('0x10')` would otherwise pass for indexes.
  if (!/^[0-9]{1,6}$/.test(index)) throw new BadRequestException('Invalid part index');
  const header = req.headers['content-length'];
  const contentLength =
    typeof header === 'string' && /^[0-9]+$/.test(header) ? Number(header) : undefined;
  return { partIndex: Number(index), contentLength };
}

/** The upload ticket a request presents, or undefined. */
function ticketOf(req: Request): string | undefined {
  const value = req.headers[UPLOAD_TICKET_HEADER];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

@RouteParams({ id: 'opaque', index: 'opaque', liveId: 'opaque', name: 'opaque', userId: 'opaque' })
@Controller('media')
export class MediaController {
  private readonly logger = new Logger(MediaController.name);

  constructor(
    private readonly mediaService: MediaService,
    private readonly uploadSessions: UploadSessionService,
    private readonly liveSegments: LiveSegmentsService
  ) {}

  /**
   * THE DEPLOY LOCK: 404 on every live route while `LIVE_ENABLED` is off - what a route that does
   * not exist answers. Asked first, before anything costs a hop.
   */
  private assertLiveEnabled(): void {
    if (!isLiveEnabled()) {
      this.logger.debug('[LIVE] a live route was called while LIVE_ENABLED is off - 404');
      throw new NotFoundException();
    }
  }

  /**
   * THE RUNTIME KILL SWITCH: 404 while `platform_config.lives_mode` is not `on`, asked of
   * social-service on every call ({@link fetchLivesMode}, which fails closed). Each route asks it
   * AFTER its own cheap refusals (the secret, the canonical path), so a caller that would be refused
   * anyway never makes this service reach social-service.
   */
  private async assertLivesModeOn(): Promise<void> {
    if ((await fetchLivesMode(this.logger)) !== 'on') {
      this.logger.debug('[LIVE] a live route was called while lives_mode is off - 404');
      throw new NotFoundException();
    }
  }

  /**
   * The upload ceiling in force right now, in bytes (the platform setting, read through the relay -
   * `media-limit.ts`). A 503 when it cannot be read: an upload is never bounded by a guess.
   */
  private maxBytes(): Promise<number> {
    return fetchMediaMaxBytes(this.logger);
  }

  // ---------------------------------------------------------------------------
  // Auth helper - reads the account of an ACCESS token (`subjectOfAccessToken`: the signature, an
  // expiry that is there and ahead, the type, the subject - the checks chat-gateway makes)
  // ---------------------------------------------------------------------------
  //
  // EVERY REFUSAL IS LOGGED HERE, with the check that refused. Nest logs no HttpException and this
  // service has no exception filter, so without this line a 401 leaves nothing on the server. The
  // token itself is never written.
  /**
   * The keys an access token is verified with. A misconfigured estate (no public key and no open
   * window) is THIS service's fault, never the caller's: a 500, not a 401 a client would read as its
   * session ending (the same as every guard on an unset secret, 2026-11-12).
   */
  private verificationKeys(): AccessKeys {
    try {
      return accessKeys();
    } catch (err) {
      this.logger.error(
        `[AUTH] the access-token keys are not configured - refusing the request: ${err instanceof Error ? err.message : String(err)}`
      );
      throw new InternalServerErrorException('Access-token keys are not configured');
    }
  }

  private verifyToken(req: Request): string {
    return this.verifyCredential(req).sub;
  }

  /**
   * {@link verifyToken}, answering the token's mint time as well: what an upload route hands the
   * erased-owner record, so a person who came back under an erased id is not refused
   * (`erased-owners.ts`).
   */
  private verifyCredential(req: Request): AccessCredential {
    try {
      const header = req.headers['authorization'] ?? '';
      if (!header.startsWith('Bearer ')) {
        throw new UnauthorizedException('Missing Bearer token');
      }
      return readAccessToken(
        header.slice(7),
        this.verificationKeys(),
        Math.floor(Date.now() / 1000)
      );
    } catch (err) {
      if (err instanceof UnauthorizedException) {
        this.logger.warn(`[auth] request refused, 401: ${err.message}`);
      }
      throw err;
    }
  }

  /**
   * The mint time of the member's own access token that social-service forwards on a form-file
   * store, VERIFIED here (signature, type, and that it names `ownerId`) - never a date another
   * service states. Not its expiry: nginx and core authenticated the request when it arrived, and a
   * large file can outlast the token on the way ({@link datingAccessToken}). `undefined` when there is none, or it does not verify: the upload is then judged
   * old by the erased-owner record, which refuses it only for an erased owner.
   *
   * NO TOKEN IS THE NORMAL CASE FOR A GUEST (2026-12-17): a guest's file on a public form is stored
   * under the synthetic owner `guest-form:<formId>`, social-service forwards no `Authorization`,
   * and the upload is undated on purpose. That owner names no account, so it is never in the
   * erased-owner record and the undated upload cannot be refused by it.
   */
  private formFileIssuedAt(authorization: string | undefined, ownerId: string): number | undefined {
    if (!authorization?.startsWith('Bearer ')) {
      this.logger.debug('[FORM_FILE] no member token forwarded: the upload is undated');
      return undefined;
    }
    const keys = this.verificationKeys();
    let credential: AccessCredential;
    try {
      credential = datingAccessToken(authorization.slice(7), keys, Math.floor(Date.now() / 1000));
    } catch (err) {
      this.logger.warn(
        `[FORM_FILE] the forwarded member token does not verify - the upload is undated: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return undefined;
    }
    if (credential.sub !== ownerId) {
      this.logger.error(
        '[FORM_FILE] the forwarded member token names another account than the uploader - the upload is undated'
      );
      return undefined;
    }
    return credential.issuedAt;
  }

  // ---------------------------------------------------------------------------
  // GET /media/limits
  // ---------------------------------------------------------------------------
  /**
   * The upload ceiling, as ONE fact the client asks for rather than one it is built with.
   *
   * Since 2026-12-14 the number is the platform setting `media_max_mb`, read per request; the
   * `MEDIA_MAX_SIZE_MB` env variable named in the history below no longer exists.
   *
   * ## What was wrong with a build-time number
   *
   * The client refused a file over `VITE_MEDIA_MAX_SIZE_MB`, a Vite variable inlined at BUILD time.
   * Nothing in `build.yml` ever wrote it - it is set only by `scripts/setup-env.sh` on a developer's
   * machine - so every shipped build (web, APK, iOS) used the code default of 100 MB while every
   * server has run on `MEDIA_MAX_SIZE_MB=50`. Measured on the local estate 2026-09-24: 49 MB
   * uploads with `201`, 51 MB is refused with `413 File too large`. A member could therefore pick a
   * 90 MB video, watch the whole of it go up, and be refused at the end - and `client_max_body_size
   * 100m` on nginx, long believed to be the opposing side, never got a say at all.
   *
   * A build-time variable could not have fixed it either, which is the deciding argument: **an
   * installed APK carries whatever value it was built with, and nothing keeps that in step with the
   * box.** Only the box can answer, so the box answers.
   *
   * ## Why no JWT
   *
   * It is global platform configuration, never user-specific - the same shape as
   * `GET /payments/provider`, and declared alongside it in
   * `.github/scripts/tests/auth-request-coverage.test.mjs`. It reveals a number that anybody may
   * discover by attempting one upload.
   *
   * @returns `maxBytes`, measured on the CIPHERTEXT - which is the plaintext plus the 16-byte
   *   AES-GCM tag, the IV travelling beside the blob rather than inside it.
   */
  @Get('limits')
  async limits(): Promise<{ maxBytes: number }> {
    return { maxBytes: await this.maxBytes() };
  }

  // ---------------------------------------------------------------------------
  // POST /media/upload
  // ---------------------------------------------------------------------------
  @Post('upload')
  // A single request is bounded by what the client sends in one (<= 8 MiB) and the host delivers
  // (10 MiB), NOT by the platform ceiling: large files take upload sessions. The guard refuses a
  // declared Content-Length over it before multer buffers.
  @UseGuards(SingleRequestBodyGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: SINGLE_REQUEST_MAX_BYTES },
      // Store entirely in memory - we pass raw bytes to Garage
      storage: undefined,
    })
  )
  async upload(
    @UploadedFile() file: unknown,
    @Body() body: RetentionClassBodyDto,
    @Req() req: Request
  ): Promise<{ mediaId: string }> {
    const { sub: ownerId, issuedAt } = this.verifyCredential(req);
    const maxBytes = await this.maxBytes();

    let upload: ReturnType<typeof requireUploadedFile>;
    try {
      upload = requireUploadedFile(file);
    } catch {
      // NAMES THE CEILING IN FORCE: the one line a caller reads when an upload is refused.
      throw new PayloadTooLargeException(
        `No file provided or file exceeds size limit (${maxBytes} bytes max)`
      );
    }
    if (upload.size > maxBytes) {
      this.logger.warn(`Upload refused for ${ownerId}: ${upload.size} bytes over ${maxBytes}`);
      throw new PayloadTooLargeException(
        `No file provided or file exceeds size limit (${maxBytes} bytes max)`
      );
    }

    // The client names the surface it uploaded from, because it is the only party that knows.
    // Unrecognised values are ignored rather than refused: an old client sends none at all, and
    // failing an upload over it would break posting outright. An object with no class is KEPT -
    // the sweep is an allowlist of `ephemeral` - so a missing hint costs storage, never a file.
    const retentionClass = clientRetentionClass(body?.retentionClass);

    const mediaId = await this.mediaService.upload(
      upload.buffer,
      ownerId,
      retentionClass,
      issuedAt
    );
    this.logger.log(
      `Stored encrypted blob: ${mediaId} (${upload.size} bytes, retention=${retentionClass ?? 'unclassified'})`
    );
    return { mediaId };
  }

  // ---------------------------------------------------------------------------
  // POST /media/upload/public - small public image (not ciphertext)
  // ---------------------------------------------------------------------------
  @Post('upload/public')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: PUBLIC_LOGO_MAX_BYTES },
      storage: undefined,
    })
  )
  async uploadPublic(
    @UploadedFile() file: unknown,
    @Req() req: Request,
    @Body() body?: PublicImageSizeBodyDto
  ): Promise<{ mediaId: string }> {
    const { sub: uploaderId, issuedAt } = this.verifyCredential(req);
    const size = publicImageSize(body?.size);
    const bound = PUBLIC_IMAGE_BOUNDS[size];

    let upload: ReturnType<typeof requireUploadedFile>;
    try {
      upload = requireUploadedFile(file);
    } catch {
      throw new PayloadTooLargeException(
        `No file provided or file exceeds ${PUBLIC_LOGO_MAX_BYTES} bytes`
      );
    }
    const mime = uploadedFileMime(upload);
    if (!ALLOWED_PUBLIC_LOGO_MIMES.has(mime)) {
      throw new BadRequestException('Logo must be JPEG, PNG, or WebP');
    }

    // Resize inside the bound the caller named (256 px for a logo, 1600 px for a content image) and
    // convert to WebP - public, unencrypted, and re-encoded so no EXIF or GPS block survives. The
    // decode is bounded (`boundedSharp`): a small file declaring huge dimensions is a 422, not an
    // allocation of gigabytes in the process that carries every chat medium.
    let compressed: Buffer;
    try {
      compressed = await boundedSharp(upload.buffer)
        .rotate()
        .resize(bound.side, bound.side, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: bound.quality })
        .toBuffer();
    } catch (err) {
      this.logger.warn(
        `Public asset refused: the image does not decode within bounds (${upload.size} bytes): ${err instanceof Error ? err.message : String(err)}`
      );
      throw new UnprocessableEntityException('The image could not be read');
    }

    const mediaId = await this.mediaService.uploadPublicAsset(
      compressed,
      'image/webp',
      uploaderId,
      issuedAt
    );
    this.logger.log(
      `Stored public asset: ${mediaId} (${upload.size} → ${compressed.length} bytes, webp, size=${size})`
    );
    return { mediaId };
  }

  // ---------------------------------------------------------------------------  // POST /media/upload/chunk/init
  // ---------------------------------------------------------------------------
  @Post('upload/chunk/init')
  async initChunkedUpload(
    @Body() body: InitChunkedUploadBodyDto | undefined,
    @Req() req: Request
  ): Promise<{ uploadId: string }> {
    const { sub: ownerId, issuedAt } = this.verifyCredential(req);
    // A `chat-reel` declares its class and total HERE so the daily budget is reserved before any
    // byte is staged; every other caller sends no body and is unchanged.
    const retentionClass = clientRetentionClass(body?.retentionClass);
    const totalBytes = typeof body?.totalBytes === 'number' ? body.totalBytes : undefined;
    const uploadId = await this.uploadSessions.chunkInit(
      ownerId,
      retentionClass,
      totalBytes,
      await this.maxBytes(),
      issuedAt
    );
    // The service logs the opening (one line); the controller adds none.
    return { uploadId };
  }

  // ---------------------------------------------------------------------------
  // POST /media/upload/chunk/:id
  // ---------------------------------------------------------------------------
  @Post('upload/chunk/:id')
  @UseInterceptors(
    FileInterceptor('chunk', {
      limits: { fileSize: CHUNK_MAX_BYTES }, // one LEGACY chunk, never the file: the file's ceiling is the platform setting
      storage: undefined,
    })
  )
  async appendChunk(
    @Param('id') id: string,
    @UploadedFile() file: unknown,
    @Req() req: Request
  ): Promise<{ ok: boolean }> {
    const ownerId = this.verifyToken(req);
    const buffer = uploadedFileBuffer(file);
    await this.uploadSessions.chunkAppend(ownerId, id, buffer, await this.maxBytes());
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // DELETE /media/upload/chunk/:id - a client abandons ITS OWN staged session (cancel, refusal, a
  // stalled attempt it is replacing). Idempotent, owner-checked, 204 either way. LEGACY: retired
  // with the chunk routes (media-streaming-upload WP-S6).
  // ---------------------------------------------------------------------------
  @Delete('upload/chunk/:id')
  @HttpCode(204)
  async abortChunkedUpload(@Param('id') id: string, @Req() req: Request): Promise<void> {
    const ownerId = this.verifyToken(req);
    await this.uploadSessions.chunkAbort(ownerId, id);
  }

  // ---------------------------------------------------------------------------
  // POST /media/upload/chunk/:id/complete
  // ---------------------------------------------------------------------------
  @Post('upload/chunk/:id/complete')
  async completeChunkedUpload(
    @Param('id') id: string,
    @Body() body: RetentionClassBodyDto,
    @Req() req: Request
  ): Promise<{ mediaId: string }> {
    const { sub: ownerId, issuedAt } = this.verifyCredential(req);
    // Same hint as the single-shot upload: a 50 MB+ video posted to the feed is archive too, and
    // the class has to survive the path the file happened to take.
    const retentionClass = clientRetentionClass(body?.retentionClass);
    const mediaId = await this.uploadSessions.chunkComplete(
      ownerId,
      id,
      await this.maxBytes(),
      retentionClass,
      issuedAt
    );
    // The service logs the completion (one line); the controller adds none.
    return { mediaId };
  }

  // ---------------------------------------------------------------------------
  // Upload sessions: streamed, resumable, every request body under 8 MiB.
  // docs/wiki/services/media-streaming-upload.md. NONE of these routes declares a FileInterceptor:
  // a part is the raw request stream, piped to disk, never a buffer of the body.
  // ---------------------------------------------------------------------------
  @Post('upload/session')
  async initUploadSession(@Body() body: InitUploadSessionBodyDto, @Req() req: Request) {
    const { sub: ownerId, issuedAt } = this.verifyCredential(req);
    const retentionClass = clientRetentionClass(body?.retentionClass);
    return this.uploadSessions.init(
      ownerId,
      {
        retentionClass,
        totalBytes: body?.totalBytes,
        partBytes: body?.partBytes,
        header: body?.header,
        encoding: body?.encoding,
        ticket: body?.ticket,
      },
      await this.maxBytes(),
      issuedAt
    );
  }

  @Put('upload/session/:id/parts/:index')
  async putUploadPart(
    @Param('id') id: string,
    @Param('index') index: string,
    @Req() req: Request
  ): Promise<{ index: number; receivedCount: number }> {
    const ownerId = this.verifyToken(req);
    const { partIndex, contentLength } = partRequest(index, req);
    return this.uploadSessions.putPart(ownerId, id, partIndex, req, contentLength);
  }

  // The two doors of an upload TICKET (`upload-ticket.ts`), under their own nginx location with no
  // `auth_request`: a phone whose app was left has no access token to show. No `complete` here.
  @Put('upload/ticket/session/:id/parts/:index')
  async putTicketedUploadPart(
    @Param('id') id: string,
    @Param('index') index: string,
    @Req() req: Request
  ): Promise<{ index: number; receivedCount: number }> {
    const { partIndex, contentLength } = partRequest(index, req);
    return this.uploadSessions.putPartByTicket(ticketOf(req), id, partIndex, req, contentLength);
  }

  @Get('upload/ticket/session/:id')
  async ticketedUploadSessionStatus(@Param('id') id: string, @Req() req: Request) {
    return this.uploadSessions.statusByTicket(ticketOf(req), id);
  }

  @Get('upload/session/:id')
  async uploadSessionStatus(@Param('id') id: string, @Req() req: Request) {
    return this.uploadSessions.status(this.verifyToken(req), id);
  }

  @Post('upload/session/:id/complete')
  async completeUploadSession(
    @Param('id') id: string,
    @Req() req: Request
  ): Promise<{ mediaId: string }> {
    const { sub: ownerId, issuedAt } = this.verifyCredential(req);
    return this.uploadSessions.complete(ownerId, id, issuedAt);
  }

  @Delete('upload/session/:id')
  async cancelUploadSession(
    @Param('id') id: string,
    @Req() req: Request
  ): Promise<{ ok: boolean }> {
    await this.uploadSessions.cancel(this.verifyToken(req), id);
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // GET /media/public/:id - no JWT (nginx should expose only this prefix publicly)
  // ---------------------------------------------------------------------------
  /**
   * Serves a public image under its bare id (`public/<id>`, the old address, kept for installed
   * clients and stored URLs) or under its TRUE name (`public/<id>.webp`): the same object, the same
   * headers. A name that carries the wrong extension is redirected to the right one, never served
   * as spelt ({@link parsePublicAssetName}).
   */
  @Get('public/:id')
  async downloadPublic(
    @Param('id') name: string,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<void> {
    const { id, extension } = parsePublicAssetName(name);
    const result = await this.mediaService.downloadPublic(id);
    if (result.status !== 'ok' || !result.data) {
      throw new NotFoundException('Media not found');
    }
    const truth = trueExtensionOf(result.contentType);
    if (extension !== null && truth !== null && extension !== truth) {
      // BUILT FROM A FIXED PREFIX, never from the request's own path: a trailing slash or any other
      // spelling of the same route would otherwise be copied into the Location and loop for ever.
      // The query (`?v=` buster) is kept; the 301 is as immutable as the 200 it points at.
      const query = req.originalUrl.includes('?')
        ? req.originalUrl.slice(req.originalUrl.indexOf('?'))
        : '';
      this.logger.debug(`public asset ${id} asked as .${extension}, it is .${truth} - redirected`);
      res.setHeader(
        'Cache-Control',
        `public, max-age=${PUBLIC_ASSET_CACHE_MAX_AGE_SEC}, immutable`
      );
      res.redirect(301, `/api/media/public/${id}.${truth}${query}`);
      return;
    }
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Length', result.data.length);
    res.setHeader('Cache-Control', `public, max-age=${PUBLIC_ASSET_CACHE_MAX_AGE_SEC}, immutable`);
    res.send(result.data);
  }

  // ---------------------------------------------------------------------------
  // GET /media/internal/storage-stats - what the bucket holds, and why it is that size
  // ---------------------------------------------------------------------------
  /**
   * Reports the object storage bucket's breakdown to an internal caller (the chat-delivery-service
   * admin storage aggregator, WP-DEVICESTORAGE-1's backend counterpart). Not just a total: the
   * fields separate growth from a retention sweep that has stopped working - see
   * {@link MediaService.getStorageStats}.
   * Declared before `internal/:id` so "storage-stats" is matched as a literal segment, not an id.
   */
  @Get('internal/storage-stats')
  async internalStorageStats(
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<MediaStorageStats> {
    assertInternalSecret(internalSecret);
    return this.mediaService.getStorageStats(await this.liveSegments.listSegments());
  }

  /**
   * The retention durations this process HOLDS and when it read them - what core-service compares
   * with `platform_config` to tell an admin whether a change reached the files
   * (docs/wiki/retention-settings.md). `held` is null before the first successful read.
   */
  @Get('internal/retention')
  retentionHeld(@Headers('x-internal-secret') internalSecret: string | undefined): {
    held: MediaRetentionDays | null;
    readAt: string | null;
  } {
    assertInternalSecret(internalSecret);
    const held = mediaRetention.snapshot();
    this.logger.debug(
      `[RETENTION] asked which durations are held: ${held ? `${held.values.chatReelDays} / ${held.values.idleFileDays} / ${held.values.mediaTombstoneDays} days` : 'none yet'}`
    );
    return {
      held: held?.values ?? null,
      readAt: held ? new Date(held.readAt).toISOString() : null,
    };
  }

  /**
   * THE RETENTION DURATIONS CHANGED, OR MAY HAVE (docs/wiki/retention-settings.md): core-service
   * calls this when an admin moves one (a bare notice), social-service at its boot WITH the two
   * durations it just read. Media-service holds handed values when it holds nothing, and otherwise
   * re-reads them from social-service's relay ({@link MediaRetentionHolder.notice}); a failed re-read
   * keeps the values held (and says so). Answers what is held afterwards, so the caller logs whether
   * its change was taken.
   */
  @Post('internal/retention-changed')
  async retentionChanged(
    @Headers('x-internal-secret') internalSecret: string | undefined,
    @Body() body?: RetentionChangedBodyDto
  ): Promise<{ refreshed: boolean; readAt: string | null }> {
    assertInternalSecret(internalSecret);
    const refreshed = await mediaRetention.notice(handedRetention(body));
    const held = mediaRetention.snapshot();
    return { refreshed, readAt: held ? new Date(held.readAt).toISOString() : null };
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/retention-class - classify or release existing objects
  // ---------------------------------------------------------------------------
  /**
   * Sets the retention class (`'ephemeral'`, `'archive'`, `'association'`) of objects that
   * already exist.
   *
   * Sole consumer: social-service, which owns the post and vault-document rows and is therefore
   * the only party that can say an object is still cited by one. It classifies what was uploaded
   * before the class existed, and releases (`'ephemeral'`) what a deleted post no longer references.
   *
   * X-Internal-Secret and NO user JWT, unlike `POST /media/touch`: the backfill runs at boot with
   * no user in sight, and unlike a touch this can also REMOVE a reason to keep an object - so it
   * is not something a logged-in client may aim at somebody else's id.
   */
  @Post('internal/retention-class')
  async setRetentionClass(
    @Body() body: SetRetentionClassBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{ changed: number }> {
    assertInternalSecret(internalSecret);

    const ids = body?.mediaIds;
    if (!Array.isArray(ids)) {
      throw new BadRequestException('mediaIds must be an array');
    }
    // Bounded like the touch batch, and for the same reason: a body is attacker-controlled even
    // behind the internal secret, and an unbounded loop here holds the metadata lock.
    if (ids.length > RETENTION_CLASS_MAX_IDS) {
      throw new BadRequestException(
        `mediaIds must hold at most ${RETENTION_CLASS_MAX_IDS} entries`
      );
    }

    // A class is REQUIRED, and there is no null: the release is `ephemeral` itself. This used to
    // read an absent key as `null`, the release - so a body that forgot the field silently moved a
    // batch onto the idle clock, the opposite of what its comment promised.
    if (!isRetentionClass(body?.retentionClass)) {
      throw new BadRequestException(
        "retentionClass must be one of 'ephemeral', 'archive', 'association'"
      );
    }
    const retentionClass: RetentionClass = body.retentionClass;
    // `reel` is claimed THROUGH ITS OWNER (`internal/reel-claim`), never set on an id alone: the
    // class is what a reel's purge is attached to, and this route has no idea whose object it names.
    if (retentionClass === 'reel') {
      throw new BadRequestException(
        "class 'reel' is set by POST internal/reel-claim, with an owner"
      );
    }
    // `chat-reel` and `reel-pending` are attached AT UPLOAD, where the owner (and for a chat-reel
    // the size) are known: applying either to an existing id would make that object sweepable by
    // age - a claimed reel's blob deleted under its live post.
    // `form-file` likewise: only `internal/form-file` creates one, with its uploader.
    // The poster classes likewise: `poster-pending` at upload, the claimed ones by
    // `internal/poster-claim` with an owner and a space; the calendar sheet classes the same way.
    if (
      retentionClass === 'chat-reel' ||
      retentionClass === 'reel-pending' ||
      retentionClass === SERVER_READ_ONLY_CLASS ||
      PENDING_CLAIM_CLASSES.has(retentionClass) ||
      CLAIMED_CLASSES.has(retentionClass)
    ) {
      throw new BadRequestException(
        `class '${retentionClass}' is set by the upload that creates the object`
      );
    }

    const changed = await this.mediaService.setRetentionClass(
      ids.filter((id): id is string => typeof id === 'string'),
      retentionClass,
      body?.onlyIfUnclassified === true
    );
    if (changed > 0) {
      this.logger.log(`Retention class ${retentionClass} applied to ${changed} object(s)`);
    }
    return { changed };
  }

  // ---------------------------------------------------------------------------
  // GET /media/internal/unclassified - the entries that carry no retention class
  // ---------------------------------------------------------------------------
  /**
   * One page of live, non-public entries with NO retention class, ordered by id (`after` is the
   * last id of the previous page). Sole consumer: social-service's one-off classification pass,
   * which owns the references and so decides, per id, what class the rules give. Read-only.
   */
  @Get('internal/unclassified')
  async listUnclassified(
    @Query('after') after: string | undefined,
    @Query('limit') limit: string | undefined,
    @Query('scope') scope: string | undefined,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{
    items: Array<{ mediaId: string; createdAt: number; lastAccessAt: number; size?: number }>;
  }> {
    assertInternalSecret(internalSecret);
    const parsed = Number(limit ?? RETENTION_CLASS_MAX_IDS);
    const bounded = Number.isInteger(parsed)
      ? Math.min(Math.max(parsed, 1), RETENTION_CLASS_MAX_IDS)
      : RETENTION_CLASS_MAX_IDS;
    return { items: await this.mediaService.listUnclassified(after, bounded, scope === 'all') };
  }

  // ---------------------------------------------------------------------------
  // GET /media/internal/public-images - the live public images, for the reclaim reconciler
  // ---------------------------------------------------------------------------
  /** One page, ordered by id (`after` is the last id of the previous page). Read-only. */
  @Get('internal/public-images')
  async listPublicImages(
    @Query('after') after: string | undefined,
    @Query('limit') limit: string | undefined,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{ items: Array<{ mediaId: string; createdAt: number }> }> {
    assertInternalSecret(internalSecret);
    const parsed = Number(limit ?? RETENTION_CLASS_MAX_IDS);
    const bounded = Number.isInteger(parsed)
      ? Math.min(Math.max(parsed, 1), RETENTION_CLASS_MAX_IDS)
      : RETENTION_CLASS_MAX_IDS;
    return { items: await this.mediaService.listPublicImages(after, bounded) };
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/public-asset-delete - public images a service no longer cites
  // ---------------------------------------------------------------------------
  /**
   * Deletes the named PUBLIC assets and nothing else ({@link MediaService.removePublicAssets}).
   * Sole consumer: social-service's form question images, released once no form cites them
   * (`form-item-images.service.ts`) and the media delete outbox (`includeVault` adds the
   * associations' vault documents to the allowlist). Secret-gated with no user JWT, because the hourly
   * reconciliation that calls it acts for nobody.
   */
  @Post('internal/public-asset-delete')
  async removePublicAssets(
    @Body() body: RemovePublicAssetsBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{ deleted: string[]; refused: string[]; reservationLost: string[] }> {
    assertInternalSecret(internalSecret);
    const ids = this.boundedIds(body?.mediaIds, 'mediaIds');
    const token = this.reservationToken(body?.token, false);
    const result = await this.mediaService.removePublicAssets(ids, {
      includeVault: body?.includeVault === true,
      ...(token ? { token } : {}),
    });
    this.logger.log(
      `Public assets deleted: ${result.deleted.length}, refused: ${result.refused.length}, reservation lost: ${result.reservationLost.length}`
    );
    return result;
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/public-asset-reservation - the first half of the delete protocol
  // ---------------------------------------------------------------------------
  /**
   * `action: 'reserve'` marks the named ids for the caller's `token` in the index section;
   * `action: 'preview'` answers what `reserve` would and writes nothing (no token);
   * `action: 'release'` drops that token's marks. A reserved id is deleted only by
   * `public-asset-delete` carrying the same token, and a citation (`owned-public`) clears the mark
   * ({@link MediaService.reserveAssetDeletes}). Secret-gated, acts for nobody.
   */
  @Post('internal/public-asset-reservation')
  async reserveAssetDeletes(
    @Body() body: ReserveAssetDeletesBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{
    reserved: string[];
    gone: string[];
    refused: string[];
    pinned: string[];
    released: number;
  }> {
    assertInternalSecret(internalSecret);
    const ids = this.boundedIds(body?.mediaIds, 'mediaIds');
    if (body?.action === 'preview') {
      const preview = await this.mediaService.previewAssetDeletes(ids, {
        includeVault: body?.includeVault === true,
      });
      return { ...preview, released: 0 };
    }
    const token = this.reservationToken(body?.token, true);
    if (body?.action === 'release') {
      const released = await this.mediaService.releaseAssetReservations(ids, token);
      return { reserved: [], gone: [], refused: [], pinned: [], released };
    }
    if (body?.action !== 'reserve')
      throw new BadRequestException('action must be reserve, release or preview');
    const result = await this.mediaService.reserveAssetDeletes(ids, token, {
      includeVault: body?.includeVault === true,
    });
    this.logger.log(
      `Delete reservation: reserved ${result.reserved.length}, gone ${result.gone.length}, refused ${result.refused.length}`
    );
    return { ...result, released: 0 };
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/citation-pin - the writer's half of the avatar protocol
  // ---------------------------------------------------------------------------
  /**
   * `action: 'pin'` (ownership as `owned-public` plus the pin, BEFORE the writer's row write),
   * `action: 'release'` (after the write, or on its failure; answers which pins were really held) and
   * `action: 'list'` (the holder's reaper: pins older than `olderThanMs`). Secret-gated, acts for
   * nobody. A pin is a CITATION CALL: it cancels a standing delete reservation
   * ({@link MediaService.pinPublicAssets}).
   */
  @Post('internal/citation-pin')
  async citationPin(
    @Body() body: CitationPinBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{
    pinned: string[];
    refused: string[];
    released: string[];
    tombstoned: string[];
    pins: Array<{ mediaId: string; token: string; at: number }>;
  }> {
    assertInternalSecret(internalSecret);
    const holder = body?.holder;
    if (typeof holder !== 'string' || !/^[a-z][a-z0-9-]{2,31}$/.test(holder)) {
      throw new BadRequestException('holder must be 3-32 characters of [a-z0-9-]');
    }
    const empty = { pinned: [], refused: [], released: [], tombstoned: [], pins: [] };
    if (body?.action === 'list') {
      const olderThanMs = Number(body?.olderThanMs);
      const limit = Number(body?.limit ?? 200);
      if (!Number.isFinite(olderThanMs) || olderThanMs < 0 || !Number.isInteger(limit)) {
        throw new BadRequestException('olderThanMs and limit must be numbers');
      }
      const pins = await this.mediaService.listCitationPins(
        holder,
        olderThanMs,
        Math.min(Math.max(limit, 1), 500)
      );
      return { ...empty, pins };
    }
    const ids = this.boundedIds(body?.mediaIds, 'mediaIds');
    const token = this.reservationToken(body?.token, true);
    if (body?.action === 'release') {
      const out = await this.mediaService.releaseCitationPins(ids, token);
      this.logger.log(`Citation pins released: ${out.released.length} of ${ids.length}`);
      return { ...empty, ...out };
    }
    if (body?.action !== 'pin') {
      throw new BadRequestException('action must be pin, release or list');
    }
    if (typeof body?.ownerId !== 'string' || body.ownerId.length === 0) {
      throw new BadRequestException('ownerId must be a non-empty string');
    }
    const result = await this.mediaService.pinPublicAssets(ids, body.ownerId, holder, token);
    this.logger.log(
      `Citation pins: pinned ${result.pinned.length}, refused ${result.refused.length}`
    );
    return { ...empty, ...result };
  }

  /** A reservation token: a bounded printable string; absent only where `required` is false. */
  private reservationToken(raw: unknown, required: boolean): string {
    if (raw === undefined && !required) return '';
    if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(raw)) {
      throw new BadRequestException('token must be 8-64 characters of [A-Za-z0-9_-]');
    }
    return raw;
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/reclaim-orphans - objects the index proves nobody owns
  // ---------------------------------------------------------------------------
  /**
   * Reports (default) or acts (`apply: true`) on the stored objects the index does not describe
   * ({@link MediaService.reclaimOrphans}). Secret-gated, acts for nobody; the hourly sweep runs the
   * same thing. `apply: true` is REFUSED while `MEDIA_ORPHAN_RECLAIM_APPLY` is off: the switch is the
   * one place the owner's go-ahead lives, and a manual call does not get around it.
   */
  @Post('internal/reclaim-orphans')
  async reclaimOrphans(
    @Body() body: ReclaimOrphansBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ) {
    assertInternalSecret(internalSecret);
    const asked = body?.apply === true;
    const allowed = process.env.MEDIA_ORPHAN_RECLAIM_APPLY === '1';
    this.logger.log(`reclaim-orphans asked (apply: ${asked}, switch: ${allowed ? 'on' : 'off'})`);
    if (asked && !allowed) {
      throw new BadRequestException(
        'apply is refused while MEDIA_ORPHAN_RECLAIM_APPLY is off; the dry-run report is available'
      );
    }
    return this.mediaService.reclaimOrphans(asked);
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/owned-public - which public images did this member upload (read-only)
  // ---------------------------------------------------------------------------
  /**
   * Consumers: chat-delivery (a group picture) and social-service (the citing writers). It is the
   * CITATION CALL of the delete protocol: an owned id's delete reservation is cleared in the same
   * section ({@link MediaService.ownedPublicBy}); nothing else changes.
   */
  @Post('internal/owned-public')
  ownedPublic(
    @Body() body: OwnedMediaIdsBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{ owned: string[]; refused: string[] }> {
    assertInternalSecret(internalSecret);
    const ids = this.boundedIds(body?.mediaIds, 'mediaIds');
    if (typeof body?.ownerId !== 'string' || body.ownerId.length === 0) {
      throw new BadRequestException('ownerId must be a non-empty string');
    }
    return this.mediaService.ownedPublicBy(ids, body.ownerId);
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/owned - which of these objects did this member upload (read-only)
  // ---------------------------------------------------------------------------
  /**
   * Sole consumer: social-service, before a comment or a post stores the ids it cites. It is a
   * citation call (clears a delete reservation) - the rule is {@link MediaService.ownedBy}.
   */
  @Post('internal/owned')
  owned(
    @Body() body: OwnedMediaIdsBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{ owned: string[]; refused: string[] }> {
    assertInternalSecret(internalSecret);
    const ids = this.boundedIds(body?.mediaIds, 'mediaIds');
    if (typeof body?.ownerId !== 'string' || body.ownerId.length === 0) {
      throw new BadRequestException('ownerId must be a non-empty string');
    }
    return this.mediaService.ownedBy(ids, body.ownerId);
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/reel-claim - a reel's blob is claimed for its author
  // ---------------------------------------------------------------------------
  /**
   * Classifies blobs `reel` on behalf of the member who is publishing a CanaReel.
   *
   * Sole consumer: social-service's `createPost` for `kind: 'reel'`. It exists to PROVE, from the
   * entry's recorded uploader, that the blob a reel cites is the author's - the property the later
   * purge's safety rests on. See {@link MediaService.claimReels}. Same fail-closed secret gate as
   * every internal route; no user JWT, because the caller is a service acting after authenticating
   * the member itself.
   */
  @Post('internal/reel-claim')
  async claimReels(
    @Body() body: OwnedMediaIdsBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{ claimed: string[]; refused: string[]; expired: string[] }> {
    assertInternalSecret(internalSecret);
    const ids = this.boundedIds(body?.mediaIds, 'mediaIds');
    if (typeof body?.ownerId !== 'string' || body.ownerId.length === 0) {
      throw new BadRequestException('ownerId must be a non-empty string');
    }
    return this.mediaService.claimReels(ids, body.ownerId);
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/poster-claim - a booking space's poster, claimed for its uploader
  // ---------------------------------------------------------------------------
  /**
   * Sole consumer: social-service's `BookingPosterMedia.claim`, before a space stores a poster. It
   * PROVES the object is the member's own fresh upload; the rule is {@link MediaService.claimPosters}.
   */
  @Post('internal/poster-claim')
  async claimPosters(
    @Body() body: PosterClaimBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{ claimed: string[]; refused: string[] }> {
    assertInternalSecret(internalSecret);
    const ids = this.boundedIds(body?.mediaIds, 'mediaIds');
    if (typeof body?.ownerId !== 'string' || body.ownerId.length === 0) {
      throw new BadRequestException('ownerId must be a non-empty string');
    }
    if (typeof body.spaceId !== 'string' || body.spaceId.length === 0) {
      throw new BadRequestException('spaceId must be a non-empty string');
    }
    if (body.retentionClass !== 'poster' && body.retentionClass !== 'poster-association') {
      throw new BadRequestException("retentionClass must be 'poster' or 'poster-association'");
    }
    return this.mediaService.claimPosters(ids, body.ownerId, body.spaceId, body.retentionClass);
  }

  /**
   * Releases claimed posters to the idle sweep. Sole consumer: social-service's
   * `releaseUncitedPosters`; the class allowlist is {@link MediaService.releasePosters}.
   */
  @Post('internal/poster-release')
  async releasePosters(
    @Body() body: MediaIdsBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{ released: string[]; refused: string[] }> {
    assertInternalSecret(internalSecret);
    return this.mediaService.releasePosters(this.boundedIds(body?.mediaIds, 'mediaIds'));
  }

  /**
   * Every claimed poster and its space. Sole consumer: social-service's poster reconciliation
   * (`BookingPosterMedia.reconcileOnce`).
   */
  @Get('internal/poster-list')
  async listPosters(@Headers('x-internal-secret') internalSecret: string | undefined): Promise<{
    posters: Array<{ mediaId: string; spaceId: string | null }>;
  }> {
    assertInternalSecret(internalSecret);
    return { posters: await this.mediaService.listPosters() };
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/calendar-sheet-claim|release, GET calendar-sheet-list - month calendars
  // ---------------------------------------------------------------------------
  /**
   * Sole consumer: social-service's `CalendarMonthsService`, inside the transaction that stores a
   * month's photo or publication. PROVES each object is the member's own fresh
   * `calendar-sheet-pending` upload and binds it to the space (`spaceId`); the rule is
   * {@link MediaService.claimCalendarSheets}.
   */
  @Post('internal/calendar-sheet-claim')
  async claimCalendarSheets(
    @Body() body: CalendarSheetClaimBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{ claimed: string[]; refused: string[] }> {
    assertInternalSecret(internalSecret);
    const ids = this.boundedIds(body?.mediaIds, 'mediaIds');
    if (typeof body?.ownerId !== 'string' || body.ownerId.length === 0) {
      throw new BadRequestException('ownerId must be a non-empty string');
    }
    if (typeof body.spaceId !== 'string' || body.spaceId.length === 0) {
      throw new BadRequestException('spaceId must be a non-empty string');
    }
    return this.mediaService.claimCalendarSheets(ids, body.ownerId, body.spaceId);
  }

  /**
   * Releases claimed month calendar objects to the idle sweep. Sole consumer: social-service's
   * `CalendarMonthsService`, once no month cites them; the class allowlist is
   * {@link MediaService.releaseCalendarSheets}.
   */
  @Post('internal/calendar-sheet-release')
  async releaseCalendarSheets(
    @Body() body: MediaIdsBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{ released: string[]; refused: string[] }> {
    assertInternalSecret(internalSecret);
    return this.mediaService.releaseCalendarSheets(this.boundedIds(body?.mediaIds, 'mediaIds'));
  }

  /**
   * Every claimed month calendar object and its space. Sole consumer: social-service's
   * `CalendarMonthsService.reconcileOnce`.
   */
  @Get('internal/calendar-sheet-list')
  async listCalendarSheets(
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{
    sheets: Array<{ mediaId: string; spaceId: string | null }>;
  }> {
    assertInternalSecret(internalSecret);
    return { sheets: await this.mediaService.listCalendarSheets() };
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/reel-purge - delete the blobs of expired or deleted reels
  // ---------------------------------------------------------------------------
  /**
   * Ends reels' blobs on their owner's say-so, for the REASON named, and answers one outcome per id.
   * Sole consumer: social-service's `ReelRetentionScheduler` (`retention`) and the delete of a reel
   * (`author` or `moderation`). `moderation` purges every hold, the other two release the post's alone
   * (reels-in-chat 15.4). An UNKNOWN reason is a 400; an ABSENT one is an older social-service, which
   * every deploy runs beside this build for a while, and gets the old behaviour for a file no chat
   * holds (legacy-compatibility). The allowlist (ownership, never a class) and each outcome are on
   * {@link MediaService.purgeReels}.
   */
  @Post('internal/reel-purge')
  async purgeReels(
    @Body() body: PurgeReelsBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{ results: Record<string, ReelPurgeOutcome> }> {
    assertInternalSecret(internalSecret);
    const raw = body?.reason;
    if (raw !== undefined && (typeof raw !== 'string' || !REEL_PURGE_REASONS.has(raw))) {
      this.logger.warn(
        `Reel purge refused: reason ${JSON.stringify(raw)} is not one of moderation, author, retention`
      );
      throw new BadRequestException("reason must be 'moderation', 'author' or 'retention'");
    }
    const reason = raw as ReelPurgeReason | undefined;
    const items = this.purgeItems(body.items);
    const results = await this.mediaService.purgeReels(items, reason);
    this.logPurgeCounts(`Reel purge (${reason ?? 'no reason'})`, results);
    return { results };
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/chat-reel-purge - a salon moderator's purge of a reel sent there
  // ---------------------------------------------------------------------------
  /**
   * Deletes reel files a moderated salon message names, each for the row's proven author. Sole
   * consumer: social-service's moderator delete of a salon message (reels-in-chat 15.4), which has
   * checked the moderator's permission in THAT salon and that the row declares the id. This side
   * checks the owner and the chat hold: {@link MediaService.purgeChatReels}.
   */
  @Post('internal/chat-reel-purge')
  async purgeChatReels(
    @Body() body: PurgeItemsBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{ results: Record<string, ReelPurgeOutcome> }> {
    assertInternalSecret(internalSecret);
    const results = await this.mediaService.purgeChatReels(this.purgeItems(body?.items));
    this.logPurgeCounts('Chat-reel purge', results);
    return { results };
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/own-archive-delete - a withdrawn queued post's never-cited media
  // ---------------------------------------------------------------------------
  /**
   * Deletes the named `archive` objects of their uploader. Sole consumer: social-service's
   * `POST /posts/:id/withdraw`, the publish queue's Delete, which has checked that NO live post or
   * comment cites them - the one fact this service cannot see, and the reason this is not a user
   * route (review of #3061: an uploader's own `archive` objects include the media of posts already
   * published, an association's among them). Each outcome is on {@link MediaService.removeOwnArchive}.
   */
  @Post('internal/own-archive-delete')
  async removeOwnArchives(
    @Body() body: PurgeItemsBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{ results: Record<string, 'deleted' | 'absent' | 'refused'> }> {
    assertInternalSecret(internalSecret);
    // A Map, not an object: `mediaId` is caller-supplied, so it must never be a property name - the
    // same shape as `purgeReels` (CodeQL js/remote-property-injection).
    const results = new Map<string, 'deleted' | 'absent' | 'refused'>();
    for (const { mediaId, ownerId } of this.purgeItems(body?.items)) {
      results.set(mediaId, await this.mediaService.removeOwnArchive(mediaId, ownerId));
    }
    return { results: Object.fromEntries(results) };
  }

  /** The `{items: [{mediaId, ownerId}]}` body the purges take, bounded and typed - or a 400. */
  private purgeItems(raw: unknown): Array<{ mediaId: string; ownerId: string }> {
    if (!Array.isArray(raw)) {
      throw new BadRequestException('items must be an array');
    }
    if (raw.length > RETENTION_CLASS_MAX_IDS) {
      throw new BadRequestException(`items must hold at most ${RETENTION_CLASS_MAX_IDS} entries`);
    }
    return raw.map((item) => {
      const { mediaId, ownerId } = (item ?? {}) as { mediaId?: unknown; ownerId?: unknown };
      if (typeof mediaId !== 'string' || typeof ownerId !== 'string') {
        throw new BadRequestException('each item needs a string mediaId and ownerId');
      }
      return { mediaId, ownerId };
    });
  }

  /** One summary line per purge that did anything; a run of `absent` only is a retry and silent. */
  private logPurgeCounts(label: string, results: Record<string, ReelPurgeOutcome>): void {
    const counts: Record<ReelPurgeOutcome, number> = {
      deleted: 0,
      released: 0,
      absent: 0,
      refused: 0,
      failed: 0,
    };
    for (const outcome of Object.values(results)) counts[outcome] += 1;
    if (counts.deleted + counts.released + counts.refused + counts.failed > 0) {
      this.logger.log(
        `${label}: ${counts.deleted} deleted, ${counts.released} released, ${counts.absent} absent, ${counts.refused} refused, ${counts.failed} failed`
      );
    }
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/form-file - store the file of a form's FILE question
  // ---------------------------------------------------------------------------
  /**
   * Stores a form answer's file (a CV) as class `form-file`, PLAINTEXT, for the uploader named by
   * `ownerId`: a member, or - for a guest's file on a public form - the synthetic owner
   * `guest-form:<formId>`, with no token. Sole consumer: social-service's `POST /forms/:id/files`, which authenticated the
   * member, checked the form and the question, the size and the type (read from the bytes) before
   * calling. No user JWT: the caller is a service. The object is readable only through
   * `GET internal/form-file/:id` - see `form-file` on {@link RetentionClass}.
   */
  @Post('internal/form-file')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: FORM_FILE_MAX_BYTES + 1 }, storage: undefined })
  )
  async uploadFormFile(
    @UploadedFile() file: unknown,
    @Body() body: OwnerIdBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined,
    @Headers('authorization') authorization: string | undefined
  ): Promise<{ mediaId: string; sizeBytes: number }> {
    assertInternalSecret(internalSecret);
    if (typeof body?.ownerId !== 'string' || body.ownerId.length === 0) {
      throw new BadRequestException('ownerId must be a non-empty string');
    }
    const upload = requireUploadedFile(file);
    // An image is re-encoded without its metadata (EXIF, GPS) before it is stored; `sizeBytes` is
    // what was STORED, never over FORM_FILE_MAX_BYTES. An image that does not decode, exceeds the
    // pixel bound or cannot fit the cap is a 422. An erased owner's old token is a 410 OWNER_ERASED.
    return this.mediaService.uploadFormFile(
      upload.buffer,
      body.ownerId,
      this.formFileIssuedAt(authorization, body.ownerId)
    );
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/form-file-purge - delete form files whose retention ran out
  // ---------------------------------------------------------------------------
  /**
   * Deletes form files on their uploader's name and answers one outcome per id. Sole consumer:
   * social-service's `FormFileRetentionScheduler`. The allowlist (class `form-file` AND the named
   * uploader) and the outcomes are on {@link MediaService.purgeFormFiles}.
   */
  @Post('internal/form-file-purge')
  async purgeFormFiles(
    @Body() body: PurgeItemsBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{ results: Record<string, FormFilePurgeOutcome> }> {
    assertInternalSecret(internalSecret);
    const raw = body?.items;
    if (!Array.isArray(raw)) {
      throw new BadRequestException('items must be an array');
    }
    if (raw.length > RETENTION_CLASS_MAX_IDS) {
      throw new BadRequestException(`items must hold at most ${RETENTION_CLASS_MAX_IDS} entries`);
    }
    const items = raw.map((item) => {
      const { mediaId, ownerId } = (item ?? {}) as { mediaId?: unknown; ownerId?: unknown };
      if (typeof mediaId !== 'string' || typeof ownerId !== 'string') {
        throw new BadRequestException('each item needs a string mediaId and ownerId');
      }
      return { mediaId, ownerId };
    });
    return { results: await this.mediaService.purgeFormFiles(items) };
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/live/:liveId/:name - one sealed live segment, from social-service
  // ---------------------------------------------------------------------------
  /**
   * Stores one sealed segment of a live under `live/<liveId>/<name>`. Sole consumer: social-service's
   * segment ingest (`PUT /api/lives/:id/segments/:index`), which authenticated the broadcaster,
   * holds the live's row, chose the random `name` and bounded the body before calling. The bound is
   * applied here again, as the store's own refusal. See {@link LiveSegmentsService}.
   */
  @Post('internal/live/:liveId/:name')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: LIVE_SEGMENT_MAX_BYTES + 1 },
      storage: undefined,
    })
  )
  async storeLiveSegment(
    @Param('liveId') liveId: string,
    @Param('name') name: string,
    @UploadedFile() file: unknown,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{ ok: true }> {
    this.assertLiveEnabled();
    assertInternalSecret(internalSecret);
    await this.assertLivesModeOn();
    const data = requireUploadedFile(file).buffer;
    if (data.length === 0 || data.length > LIVE_SEGMENT_MAX_BYTES) {
      throw new PayloadTooLargeException(`a live segment is 1 to ${LIVE_SEGMENT_MAX_BYTES} bytes`);
    }
    await this.liveSegments.store(liveId, name, data);
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/live-purge - every segment of an ended live
  // ---------------------------------------------------------------------------
  /**
   * Deletes every object under one live's prefix and answers the deletes, the refusals and a
   * RE-LISTING (`remaining`). Sole consumer: social-service, at a live's end and in its live sweep,
   * which deletes its row only when the answer proves the prefix empty. Runs whatever the switch
   * says: a live started while it was on is still deleted after it is turned off.
   */
  @Post('internal/live-purge')
  async purgeLive(
    @Body() body: LiveIdBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<LivePurgeResult> {
    assertInternalSecret(internalSecret);
    if (typeof body?.liveId !== 'string') throw new BadRequestException('liveId must be a string');
    return this.liveSegments.purge(body.liveId);
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/live-segments-delete - the segments behind a running live's window
  // ---------------------------------------------------------------------------
  /**
   * Deletes the named segments of one live that is still on air (at most {@link LIVE_TRIM_MAX_NAMES}
   * per call). Sole consumer: social-service's trim, which names only segments behind the manifest
   * window plus its margin. Runs whatever the switch says, as the purge does: a live started while
   * it was on is still trimmed.
   */
  @Post('internal/live-segments-delete')
  async deleteLiveSegments(
    @Body() body: DeleteLiveSegmentsBodyDto,
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<LiveTrimResult> {
    assertInternalSecret(internalSecret);
    if (typeof body?.liveId !== 'string') throw new BadRequestException('liveId must be a string');
    const names = body.names;
    if (
      !Array.isArray(names) ||
      names.length === 0 ||
      names.length > LIVE_TRIM_MAX_NAMES ||
      names.some((n) => typeof n !== 'string')
    ) {
      throw new BadRequestException(`names must be 1 to ${LIVE_TRIM_MAX_NAMES} strings`);
    }
    return this.liveSegments.deleteSegments(body.liveId, names as string[]);
  }

  // ---------------------------------------------------------------------------
  // POST /media/internal/live-list - the live ids that have segments in the store
  // ---------------------------------------------------------------------------
  /**
   * One id per `live/<liveId>/` folder. Sole consumer: social-service's orphan reaper, which purges
   * a folder only when no live row is behind it (a store that outlived its timeout and landed after
   * its live's purge). Runs whatever the switch says, as the purge does.
   */
  @Post('internal/live-list')
  @HttpCode(200)
  async listLives(
    @Headers('x-internal-secret') internalSecret: string | undefined
  ): Promise<{ liveIds: string[] }> {
    assertInternalSecret(internalSecret);
    return { liveIds: await this.liveSegments.listLives() };
  }

  /** A string array bounded like every internal batch, ids that are not strings dropped. */
  private boundedIds(value: unknown, field: string): string[] {
    if (!Array.isArray(value)) {
      throw new BadRequestException(`${field} must be an array`);
    }
    if (value.length > RETENTION_CLASS_MAX_IDS) {
      throw new BadRequestException(
        `${field} must hold at most ${RETENTION_CLASS_MAX_IDS} entries`
      );
    }
    return value.filter((id): id is string => typeof id === 'string');
  }

  // ---------------------------------------------------------------------------
  // GET /media/internal/:id - server-to-server ciphertext fetch (X-Internal-Secret)
  // ---------------------------------------------------------------------------
  /**
   * Returns the encrypted blob to an internal caller authenticated by the shared X-Internal-Secret
   * (no user JWT). Sole consumer: chat-delivery-service's `/api/mls/push/media/:id` proxy, which
   * needs the ciphertext to build a rich media notification while the recipient's app is killed
   * (background push has no user token). Same fail-closed secret gate as DELETE. Declared before the
   * catch-all `@Get(':id')` so "internal" is matched as a literal segment, not an id.
   */
  @Get('internal/:id')
  async downloadInternal(
    @Param('id') id: string,
    @Headers('x-internal-secret') internalSecret: string | undefined,
    @Res() res: Response
  ): Promise<void> {
    assertInternalSecret(internalSecret);
    // STREAMED, NEVER BUFFERED: an object can be as large as `media_max_mb` (up to 1000 MB) while the
    // callers accept a few MB, and they refuse on `Content-Length` - which only protects this process
    // if nothing was read before it left. A form file is not served here (`openDownload` answers
    // `not_found`): this route answers the push proxy, which any member's device reaches with an id.
    const result = await this.mediaService.openDownload(id, undefined);
    if (result.status === 'purged') {
      throw new GoneException('Media purged after retention expiry.');
    }
    if (result.status !== 'ok') {
      throw new NotFoundException('Media not found');
    }
    this.assertStoreReadable(result.stream);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', result.length);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    this.sendStoreStream(id, result.stream, res);
  }

  // ---------------------------------------------------------------------------
  // GET /media/internal/form-file/:id - a form answer's file, to social-service only
  // ---------------------------------------------------------------------------
  /**
   * The ONE read of a `form-file` object, for social-service's manager-gated download
   * (`GET /api/forms/:id/files/:fileId`, after `assertFormManager`). It serves form files and nothing
   * else, so this route can never become a second way into ordinary media either.
   */
  @Get('internal/form-file/:id')
  async downloadFormFile(
    @Param('id') id: string,
    @Headers('x-internal-secret') internalSecret: string | undefined,
    @Res() res: Response
  ): Promise<void> {
    assertInternalSecret(internalSecret);
    // Buffered: a form file is refused over FORM_FILE_MAX_BYTES at upload, so it is small.
    const result = await this.mediaService.download(id, true);
    if (result.status === 'purged') {
      throw new GoneException('Media purged after retention expiry.');
    }
    if (result.status !== 'ok' || !result.data) {
      throw new NotFoundException('Media not found');
    }
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', result.data.length);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.send(result.data);
  }

  // ---------------------------------------------------------------------------
  // POST /media/restore/:id - a device holding the ciphertext puts back a media the RETENTION took
  // ---------------------------------------------------------------------------
  /**
   * The client opened a media from its local copy and the download answered `410`: it re-uploads the
   * SAME ciphertext under the SAME id (`MediaService.restoreExpired` holds the allowlist: a tombstone
   * left by time, never a deletion). Single request, so a ciphertext over the single-request ceiling
   * is `413` and stays "unavailable" (a session-based restore is not built). `200` carries
   * `restored: false` when the object was already live, so the caller never counts a second write.
   */
  @Post('restore/:id')
  @UseGuards(SingleRequestBodyGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: SINGLE_REQUEST_MAX_BYTES },
      storage: undefined,
    })
  )
  async restore(
    @Param('id') id: string,
    @UploadedFile() file: unknown,
    @Req() req: Request
  ): Promise<{ restored: boolean }> {
    const { sub: uploaderId, issuedAt } = this.verifyCredential(req);
    let upload: ReturnType<typeof requireUploadedFile>;
    try {
      upload = requireUploadedFile(file);
    } catch {
      this.logger.warn(`[RESTORE] ${id}: refused for ${uploaderId.slice(0, 8)}..., no usable file`);
      throw new PayloadTooLargeException('No file provided or file exceeds size limit');
    }
    const outcome = await this.mediaService.restoreExpired(id, upload.buffer, uploaderId, issuedAt);
    return { restored: outcome === 'restored' };
  }

  // ---------------------------------------------------------------------------
  // POST /media/touch - refresh the retention clock for locally-cached media
  // ---------------------------------------------------------------------------
  /**
   * Marks media as used when the client served them from its own ciphertext cache.
   *
   * Without this the retention clock only ever advanced when a device that did NOT already
   * hold an object downloaded it, so an image everyone looks at daily expired on the same schedule
   * as one nobody ever opened again. See {@link MediaService.touch}.
   *
   * A JWT is required and no more: the body carries only opaque ids, the service holds only
   * ciphertext, and the sole effect is to POSTPONE a deletion. The worst a caller can do with
   * somebody else's id is keep an object alive slightly longer, which is why this does not need -
   * and deliberately does not have - the internal-secret gate that DELETE carries.
   */
  @Post('touch')
  async touch(
    @Body() body: MediaIdsBodyDto,
    @Req() req: Request
  ): Promise<{
    refreshed: number;
    windows: Record<string, number | null>;
    restorable: string[];
  }> {
    this.verifyToken(req);

    const ids = body?.mediaIds;
    if (!Array.isArray(ids)) {
      throw new BadRequestException('mediaIds must be an array');
    }
    // The batch is bounded here rather than trusted from the client: the client's own batching
    // caps it far lower, but a body is attacker-controlled and an unbounded loop over it is a
    // free way to hold the metadata lock.
    if (ids.length > TOUCH_MAX_IDS) {
      throw new BadRequestException(`mediaIds must hold at most ${TOUCH_MAX_IDS} entries`);
    }

    const strings = ids.filter((id): id is string => typeof id === 'string');
    const refreshed = await this.mediaService.touch(strings);
    // Per id, how long the server keeps the object from now (`null`: no sweep takes it), so the
    // client's cache cap compares a copy's confirmation to the window it was really given.
    // `restorable`: the ids the retention took that this device may put back (it re-uploads the copy
    // it holds, `POST /media/restore/:id`).
    return {
      refreshed,
      windows: await this.mediaService.holdWindows(strings),
      restorable: await this.mediaService.restorableIds(strings),
    };
  }

  // ---------------------------------------------------------------------------
  // GET /media/public/live/:liveId/:name - one sealed live segment, no JWT (WP-L4)
  // ---------------------------------------------------------------------------
  /**
   * One sealed segment of a live, by the random name its manifest listed. NO ACCOUNT IS CHECKED,
   * and that is the plan's C9 model (docs/wiki/services/lives-viewers.md, "The segment fetch is the same request for every viewer"): the bytes
   * are ciphertext under the live's key, which only social-service hands out (a removed or blocked
   * viewer is refused it, and the manifest that names the next segment); the names are random
   * uuids chosen by the server at ingest. What an unauthenticated route buys is that the SAME bytes
   * answer every viewer, so Canari's nginx caches them (`proxy_cache`, `live_segments` zone) and a
   * second viewer's fetch never reaches this process: this handler runs about once per segment, not
   * once per viewer.
   *
   * Cache-Control is NOT set here: the nginx location in front owns the header every client sees
   * (and ignores any upstream one for its own cache), so the policy is stated once.
   * Four path segments, so it collides neither with `public/:id` nor with the catch-all `:id`.
   *
   * ONLY THE CANONICAL PATH IS ANSWERED, everything else is a 404 before the store is asked
   * ({@link LiveSegmentsService.isCanonicalSegmentPath}): Express 5 would match an upper-case id, a
   * trailing slash or `/api/media/PUBLIC/...`, and every such spelling is an address nginx neither
   * caches nor rate-limits - a way to reach the store once per request (the review of #2105).
   */
  @Get('public/live/:liveId/:name')
  async downloadLiveSegment(
    @Param('liveId') liveId: string,
    @Param('name') name: string,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<void> {
    this.assertLiveEnabled();
    if (!LiveSegmentsService.isCanonicalSegmentPath(req.originalUrl, liveId, name)) {
      // DEBUG, not warn: an unauthenticated caller reaches this through `/api/media/public/` (any
      // case variant), which no rate applies to - a warn there is noise anybody can force.
      this.logger.debug(
        `[LIVE] segment refused: not the canonical path (${req.originalUrl.slice(0, 200)})`
      );
      throw new NotFoundException('Live segment not found');
    }
    await this.assertLivesModeOn();
    const { stream, size } = await this.liveSegments.read(liveId, name);
    this.logger.debug(`[LIVE] segment ${liveId}/${name} served to the edge cache (${size} B)`);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', size);
    // `pipeline`, not `pipe`: the segment is an open S3 response stream (`LiveSegmentStore.get`), and
    // `pipe` leaves its source open when the edge drops the connection - one socket held per
    // aborted read until a garbage collection closes it. `pipeline` destroys both ends either way.
    pipeline(stream, res, (err) => {
      if (!err) return;
      // The reader hung up (`ERR_STREAM_PREMATURE_CLOSE`): its answer, not a store failure.
      if ((err as NodeJS.ErrnoException).code === 'ERR_STREAM_PREMATURE_CLOSE') {
        this.logger.debug(`[LIVE] segment ${liveId}/${name}: the reader closed before the end`);
        return;
      }
      this.logger.warn(`[LIVE] segment ${liveId}/${name} stream failed: ${String(err)}`);
    });
  }

  // ---------------------------------------------------------------------------  // GET /media/:id
  // ---------------------------------------------------------------------------
  @Get(':id')
  async download(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<void> {
    this.verifyToken(req);

    const result = await this.mediaService.openDownload(id, req.headers.range);
    if (result.status === 'purged') {
      throw new GoneException(
        'Media supprime apres expiration de retention. Merci de demander un renvoi.'
      );
    }
    // Prevent any caching of sensitive encrypted content
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    // Said on every answer, so a client can learn that parts are served without asking for one.
    res.setHeader('Accept-Ranges', 'bytes');
    if (result.status === 'unsatisfiable') {
      res.setHeader('Content-Range', `bytes */${result.size}`);
      res.status(416).send();
      return;
    }
    if (result.status !== 'ok') {
      throw new NotFoundException('Media not found');
    }

    // The store stream failed between its opening and now: nothing has been sent, so this is an
    // honest 502 (the service's listener has already logged the failure) rather than a head that
    // promises a body which can never come.
    this.assertStoreReadable(result.stream);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', result.length);
    if (result.range) {
      res.setHeader(
        'Content-Range',
        `bytes ${result.range.start}-${result.range.end}/${result.size}`
      );
      res.status(206);
    }
    // A HEAD asks for the head only: the store's read is not started to be thrown away.
    if (req.method === 'HEAD') {
      result.stream.destroy();
      res.end();
      return;
    }
    this.sendStoreStream(id, result.stream, res);
  }

  /** A 502 while nothing has been sent, rather than a head promising a body that can never come. */
  private assertStoreReadable(stream: Readable): void {
    if (stream.destroyed || stream.errored) {
      stream.destroy();
      throw new BadGatewayException('The media store could not be read');
    }
  }

  /** Sends an opened store stream as the body of a response whose head is already set. */
  private sendStoreStream(id: string, stream: Readable, res: Response): void {
    // THE HEAD LEAVES NOW, the body follows as the store yields it: the client no longer waits for the
    // server's read of the whole object before it knows the answer (and the status, the length and
    // the range), and no object is held in memory per reader.
    res.flushHeaders();
    // The reader may have hung up while the store was being opened: `pipeline` onto a destroyed
    // response THROWS (`Cannot pipe to a closed or destroyed stream`) before its callback can name
    // it, and Nest's catch-all then printed an ERROR with a stack and no media id. A client going
    // away is expected: say what happened at the level it deserves, release the store read, return.
    if (res.destroyed || res.writableEnded) {
      this.logger.debug(
        `media ${id.slice(0, 8)}: the reader closed before the body started - the store read is stopped`
      );
      stream.destroy();
      return;
    }
    // `pipeline`, not `pipe`, for the reason of the live segments above: when the reader hangs up
    // it destroys BOTH ends, so the store's read (a socket to the object store) is released instead
    // of being left open until the whole object has been pulled for nobody.
    pipeline(stream, res, (err) => {
      if (!err) return;
      if ((err as NodeJS.ErrnoException).code === 'ERR_STREAM_PREMATURE_CLOSE') {
        this.logger.debug(
          `media ${id}: the reader closed before the end - the store read is stopped`
        );
        return;
      }
      this.logger.warn(`media ${id}: the download stream failed after its head: ${String(err)}`);
    });
  }

  // ---------------------------------------------------------------------------
  // DELETE /media/internal/users/:userId - account deletion fan-out (core-service)
  //
  // Declared BEFORE the catch-all `@Delete(':id')` for the same reason `internal/:id` precedes
  // `@Get(':id')`. No JWT: the caller is a service, not a user - the account is already gone by
  // the time the fan-out reaches here, so there is no token left to present. Called by core-service's
  // durable erasure queue, which retries until this answers 2xx: hence 503 while anything failed.
  // ---------------------------------------------------------------------------
  @Delete('internal/users/:userId')
  async removeAllOwnedBy(
    @Param('userId') userId: string,
    @Headers('x-internal-secret') internalSecret?: string
  ): Promise<{ ok: boolean; deleted: number; failed: number }> {
    assertInternalSecret(internalSecret);
    // An id no account could carry is refused before anything is recorded under it.
    assertMintableUserId(userId, this.logger, 'account-erasure');
    // The objects FIRST: this call records the erasure before it reads the index, so from its first
    // synchronous run no session of the owner can register anything, nor a new one open. Ending the
    // sessions before it left a window in which one could open after the cancel and survive it.
    const { deleted, failed } = await this.mediaService.removeAllOwnedBy(userId);
    // Then the sessions, the open ones and the completed ones' memos alike: no device of an erased
    // account can release them, and each sidecar names the owner.
    await this.uploadSessions.cancelAllOwnedBy(userId);
    if (failed > 0) {
      // A 2xx would tell the erasure queue this half is done. It is not: the objects that failed
      // are still stored, and only a retry of this call removes them.
      throw new ServiceUnavailableException({ code: 'ERASURE_INCOMPLETE', deleted, failed });
    }
    return { ok: true, deleted, failed };
  }

  // ---------------------------------------------------------------------------
  // POST /media/chat-reel/:id/hold - the take's chat hold on its file, before its first send
  //
  // A user route (JWT), OWNER-ONLY and IDEMPOTENT (`holdForChat`): a repeat answers the hold that
  // exists. `dueAt` is when the chat hold lapses - never earlier than the hint the take's messages
  // carry, which is computed from the press (reels-in-chat 15.3).
  // ---------------------------------------------------------------------------
  @Post('chat-reel/:id/hold')
  async holdForChat(@Param('id') id: string, @Req() req: Request): Promise<{ dueAt: number }> {
    const ownerId = this.verifyToken(req);
    const outcome = await this.mediaService.holdForChat(id, ownerId);
    switch (outcome.status) {
      case 'held':
        return { dueAt: outcome.dueAt };
      case 'absent':
        throw new NotFoundException('No such reel');
      case 'gone':
        throw new GoneException('This reel is no longer stored');
      case 'refused':
        throw new ForbiddenException('Not a reel you uploaded');
    }
  }

  // ---------------------------------------------------------------------------
  // DELETE /media/chat-reel/:id - the SENDER takes back a reel sent in conversations
  //
  // A user route (JWT, no internal secret), unlike `DELETE /media/:id`: it is safe to expose because
  // the service allows exactly one thing - releasing the caller's OWN chat hold (`removeChatReel`),
  // which deletes the file when no post holds it. No other PERSON's message cites the file: a reel
  // message cannot be forwarded, and a take sent to several conversations is the sender's own
  // fan-out (reels-in-chat 15.7). Two segments, so it never collides with `@Delete(':id')` below.
  // ---------------------------------------------------------------------------
  @Delete('chat-reel/:id')
  async removeChatReel(@Param('id') id: string, @Req() req: Request): Promise<{ ok: boolean }> {
    const ownerId = this.verifyToken(req);
    const outcome = await this.mediaService.removeChatReel(id, ownerId);
    if (outcome === 'refused') {
      throw new ForbiddenException('Not a reel you sent');
    }
    if (outcome === 'failed') {
      throw new InternalServerErrorException('The reel could not be deleted. Try again.');
    }
    this.logger.log(`Chat-reel ${id}: ${outcome} for its sender`);
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // DELETE /media/:id
  // ---------------------------------------------------------------------------
  @Delete(':id')
  async remove(
    @Param('id') id: string,
    @Req() req: Request,
    @Headers('x-internal-secret') internalSecret?: string
  ): Promise<{ ok: boolean }> {
    this.verifyToken(req);
    // Deletion is server-to-server only (social-service cleanup). The shared secret is the
    // authorization gate - the JWT above merely proves an authenticated user triggered it.
    // Blocks a logged-in client from deleting enumerable public media (asso logos, etc.).
    assertInternalSecret(internalSecret);
    await this.mediaService.remove(id);
    return { ok: true };
  }
}
