import { formAreaRefusal } from '../common/form-refusal-codes';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { CLIENT_VERSION_HEADER, clientVersionOf } from '../common/client-version';
import { Throttle } from '@nestjs/throttler';
import { UserResourceThrottlerGuard } from '../common/guards/user-resource-throttler.guard';

/** Most forms one `GET /forms/summaries` may name: a feed page holds fewer. */
export const FORM_SUMMARIES_MAX = 50;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `confirm-payment` calls allowed per user and submission per minute (the return poll is 10). */
export const CONFIRM_PAYMENT_PER_MINUTE = 12;
import {
  CreateFormDto,
  DuplicateFormDto,
  EditAnswerDto,
  FormRevisionDto,
  PublishFormRevisionDto,
  SaveFormDraftDto,
  SetClosingDateDto,
  SubmitFormDto,
  ResumePaymentDto,
} from './dto/form.dto';
import { FormsService } from './forms.service';
import { parseExportLabels } from './export-labels';
import { parseExportFormat } from './product-grid-export';
import { AssociationsService } from '../associations/associations.service';
import { withOneEventIcsSig } from '../associations/agenda-signature';
import { PurchaseRecordService } from '../users/purchase-record.service';
import { UserTagService } from '../users/user-tag.service';
import { PricingFactsService } from '../pricing/pricing-facts.service';
import { contentDisposition } from '../common/content-disposition';
import { FORM_FILE_MAX_BYTES, FormFilesService, type UploadedFormFile } from './form-files.service';
import { RouteParams } from '../common/route-params';
import { parseReviewPatch, ReviewSubmissionDto } from './answer-review';

/**
 * Manages form resources including submissions, payment status, XLSX exports, and purchase history.
 *
 * EVERY ID IS VALIDATED AT THE BOUNDARY, by the framework's own pipe. The columns are `uuid`, so an
 * id that is not one reached Postgres and came back as a 500: a promise that the server is broken,
 * for a request that was simply malformed. `GET /api/forms/abc` was the measured case (2026-09-10).
 * The pipe answers 400 before the query layer is asked anything, which is also what stops the noise
 * - a 500 whose reader learns to skip it is the line that hides the next real one.
 */
@RouteParams({ id: 'uuid', fileId: 'uuid', submissionId: 'uuid' })
@Controller('forms')
export class FormsController {
  constructor(
    private readonly service: FormsService,
    private readonly associationsService: AssociationsService,
    private readonly purchaseRecordService: PurchaseRecordService,
    private readonly userTagService: UserTagService,
    private readonly pricingFacts: PricingFactsService,
    private readonly formFiles: FormFilesService
  ) {}

  /** Creates a new form owned by the calling user. */
  @UseGuards(NginxAuthGuard)
  @Post()
  create(
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin: string,
    @Body() dto: CreateFormDto
  ) {
    return this.service.create({ ...dto, ownerId: xUserId }, xGlobalAdmin === 'true');
  }

  /** Returns all forms owned by the calling user. */
  @UseGuards(NginxAuthGuard)
  @Get()
  list(@Headers('x-user-id') xUserId: string) {
    return this.service.list(xUserId);
  }

  /**
   * The cards of the forms a feed page attaches, in ONE request (`?ids=a,b,c`, at most
   * {@link FORM_SUMMARIES_MAX}): replaces a `GET :id` and a `GET :id/check` per form. Declared
   * before `:id` so the literal wins. A form the reader may not read is absent from the answer.
   */
  @UseGuards(NginxAuthGuard)
  @Get('summaries')
  async summaries(
    @Query('ids') ids: unknown,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    // `?ids=a&ids=b` parses to an array: a malformed request is a 400, never a TypeError's 500.
    if (typeof ids !== 'string')
      throw new BadRequestException(
        formAreaRefusal(
          'FORM_SUMMARY_IDS_INVALID',
          `ids must be 1 to ${FORM_SUMMARIES_MAX} comma-separated form ids`
        )
      );
    const list = ids.split(',').filter(Boolean);
    if (
      list.length === 0 ||
      list.length > FORM_SUMMARIES_MAX ||
      !list.every((i) => UUID_RE.test(i))
    )
      throw new BadRequestException(
        formAreaRefusal(
          'FORM_SUMMARY_IDS_INVALID',
          `ids must be 1 to ${FORM_SUMMARIES_MAX} comma-separated form ids`
        )
      );
    return {
      forms: await this.service.summaries(list, {
        userId: xUserId,
        isGlobalAdmin: ga === 'true',
      }),
    };
  }

  /**
   * Association agenda entry linked to this form, if the reader may see it.
   *
   * SIGNED IN, LIKE THE FORM ITSELF (2026-11-02): the app renders no association page for a
   * signed-out visitor and the public showcase shows no agenda
   * ([anonymous-surface](../../../../docs/wiki/anonymous-surface.md)); the only caller is the form
   * page, which reads the guarded `GET :id` first. The event is filtered by the reader's audience
   * (`findCalendarEventByLinkedForm`), so a reader outside it gets `null`, and it carries `icsSig`
   * like every event this service lists.
   */
  @UseGuards(NginxAuthGuard)
  @Get(':id/calendar-link')
  async getFormCalendarLink(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') xGlobalAdmin?: string
  ) {
    const viewer = { userId: xUserId, isGlobalAdmin: xGlobalAdmin === 'true' };
    // A form this reader may not read (a draft, one of an archived association) answers what an
    // absent form answers - no link - so the id cannot be probed here either (`FormsService.get`).
    if (!(await this.service.mayRead(id, viewer))) return { linkedEvent: null };
    const linkedEvent = await this.associationsService.findCalendarEventByLinkedForm(id, viewer);
    return { linkedEvent: withOneEventIcsSig(linkedEvent) };
  }

  /** Returns a single form by its ID; a DRAFT only to its managers (a 404 to anyone else). */
  @UseGuards(NginxAuthGuard)
  @Get(':id')
  get(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    return this.service.get(id, { userId: xUserId, isGlobalAdmin: ga === 'true' });
  }

  /**
   * The unpublished revision of a form (owner, 2026-11-08): `{ revision, document, savedAt }`,
   * revision 0 and no document when none was ever saved. Managers only, like the edit route.
   */
  @UseGuards(NginxAuthGuard)
  @Get(':id/draft')
  getDraft(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    return this.service.getDraft(id, xUserId, ga === 'true');
  }

  /**
   * The editor's autosave: stores the payload as the revision after `baseRevision`, or answers
   * 409 `FORM_DRAFT_CONFLICT` (with the current revision) when another save moved it first.
   */
  @UseGuards(NginxAuthGuard)
  @Put(':id/draft')
  saveDraft(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Body() dto: SaveFormDraftDto,
    @Headers('x-global-admin') ga?: string
  ) {
    return this.service.saveDraft(
      id,
      dto.baseRevision,
      dto.document,
      dto.saveId ?? null,
      xUserId,
      ga === 'true'
    );
  }

  /**
   * "Publier les modifications" (and "Publier" for a draft form): applies revision `revision` with
   * the edit's rules, atomically. 409 `FORM_DRAFT_CONFLICT` when it moved, `FORM_DRAFT_EMPTY` when a
   * published form holds no unpublished change, `FORM_CHANGED_SINCE_REVISION` when the form was
   * written since the revision started and `overwrite` does not confirm publishing over it, and
   * `FORM_OPENING_NOTIFIES` (with `askers` and `immediate`) when it moves the opening earlier while
   * people asked to be told and `confirmOpeningNotify` is not that count.
   */
  @UseGuards(NginxAuthGuard)
  @Post(':id/draft/publish')
  @HttpCode(200)
  async publishDraft(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Body() dto: PublishFormRevisionDto,
    @Headers('x-global-admin') ga?: string
  ) {
    const published = await this.service.publishChanges(
      id,
      dto.revision,
      xUserId,
      ga === 'true',
      dto.overwrite === true,
      dto.confirmOpeningNotify ?? null
    );
    return published;
  }

  /** "Abandonner les modifications": empties revision `revision`; the form stays as published. */
  @UseGuards(NginxAuthGuard)
  @Post(':id/draft/discard')
  @HttpCode(200)
  discardDraft(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Body() dto: FormRevisionDto,
    @Headers('x-global-admin') ga?: string
  ) {
    return this.service.discardDraft(id, dto.revision, xUserId, ga === 'true');
  }

  /** Updates a form's metadata and items. Requires owner, co-owner, or MANAGE_FORMS flag. */
  @UseGuards(NginxAuthGuard)
  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string,
    @Body() dto?: CreateFormDto,
    @Query('confirmOpeningNotify') confirmOpeningNotify?: string
  ) {
    const saved = await this.service.update(
      id,
      dto,
      xUserId,
      ga === 'true',
      undefined,
      confirmedAskersOf(confirmOpeningNotify)
    );
    return saved;
  }

  /**
   * "Dupliquer": a DRAFT copy of the form's questions, prices, grid and settings - no answer, no
   * date, no banner. Requires the same rights as an edit. Returns `{ id }`, the copy's.
   */
  @UseGuards(NginxAuthGuard)
  @Post(':id/duplicate')
  duplicate(
    @Param('id') id: string,
    @Body() dto: DuplicateFormDto,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string,
    @Headers('authorization') authorization?: string
  ) {
    return this.service.duplicate(id, dto, xUserId, ga === 'true', authorization);
  }

  /**
   * "Clore le formulaire": ends the form now. Requires the same rights as an edit (owner of a
   * personal form, MANAGE_FORMS on the association, global admin). Idempotent.
   */
  @UseGuards(NginxAuthGuard)
  @Post(':id/close')
  @HttpCode(200)
  closeForm(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    return this.service.setClosed(id, true, xUserId, ga === 'true');
  }

  /**
   * "Fixer une date" (the question put to a form left open): writes a closing date in the future.
   * Same rights as an edit; a past instant is refused (`FORM_CLOSING_DATE_PAST`).
   */
  @UseGuards(NginxAuthGuard)
  @Post(':id/closing-date')
  @HttpCode(200)
  setClosingDate(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Body() dto: SetClosingDateDto,
    @Headers('x-global-admin') ga?: string
  ) {
    // A missing or malformed `closedAt` never gets here: the body is validated (400), not read as a
    // past date.
    return this.service.setClosingDate(id, new Date(dto.closedAt), xUserId, ga === 'true');
  }

  /** "Garder ouvert": answers the question put to a form left open, leaving the form as it is. */
  @UseGuards(NginxAuthGuard)
  @Post(':id/keep-open')
  @HttpCode(200)
  keepOpen(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    return this.service.keepOpen(id, xUserId, ga === 'true');
  }

  /** "Rouvrir": clears the form's end, whether it is past or still to come. Idempotent. */
  @UseGuards(NginxAuthGuard)
  @Post(':id/reopen')
  @HttpCode(200)
  reopenForm(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    return this.service.setClosed(id, false, xUserId, ga === 'true');
  }

  /** Deletes a form entirely. Requires owner, co-owner, global admin, or MANAGE_FORMS flag. */
  @UseGuards(NginxAuthGuard)
  @Delete(':id')
  deleteForm(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    return this.service.delete(id, xUserId, ga === 'true');
  }

  /**
   * Uploads the image of a question of a form NOT YET CREATED (the create page): recorded unbound,
   * citable only by the caller's next save, which binds it to the form it creates. Declared before
   * `:id/image`, which would read `items` as an id. Returns `{ imageUrl }`.
   */
  @UseGuards(NginxAuthGuard)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 8 * 1024 * 1024 } }))
  @Post('items/image')
  async uploadUnboundItemImage(
    @UploadedFile() file: Express.Multer.File,
    @Headers('x-user-id') xUserId: string,
    @Headers('authorization') authorization?: string
  ): Promise<{ imageUrl: string }> {
    if (!file) throw new BadRequestException(formAreaRefusal('FORM_NO_FILE_PROVIDED'));
    return this.service.uploadItemImage(null, file, xUserId, false, authorization);
  }

  /** Uploads a banner image for a form. Requires owner, co-owner, or MANAGE_FORMS flag. */
  @UseGuards(NginxAuthGuard)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 8 * 1024 * 1024 } }))
  @Post(':id/image')
  uploadImage(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string,
    @Headers('authorization') authorization?: string
  ) {
    if (!file) throw new BadRequestException(formAreaRefusal('FORM_NO_FILE_PROVIDED'));
    return this.service.setImageFromUpload(id, file, xUserId, ga === 'true', authorization);
  }

  /** Uploads the image of a question of form `id` (its managers only). Returns `{ imageUrl }`. */
  @UseGuards(NginxAuthGuard)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 8 * 1024 * 1024 } }))
  @Post(':id/items/image')
  async uploadItemImage(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string,
    @Headers('authorization') authorization?: string
  ): Promise<{ imageUrl: string }> {
    if (!file) throw new BadRequestException(formAreaRefusal('FORM_NO_FILE_PROVIDED'));
    return this.service.uploadItemImage(id, file, xUserId, ga === 'true', authorization);
  }

  /**
   * Uploads the file of one FILE question (`itemId` in the multipart body) before the answer is
   * sent. Only a member the form is OPEN TO may (its audience, as at submit), and the answer may
   * cite the file only if they are its uploader (`FormFilesService.attach`). The interceptor's
   * ceiling is one byte above the cap so the service, not Multer, says what the cap is. Returns
   * `{ fileId, fileName, sizeBytes, contentType }`.
   */
  @UseGuards(NginxAuthGuard)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: FORM_FILE_MAX_BYTES + 1 } }))
  @Post(':id/files')
  async uploadAnswerFile(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @Body('itemId') itemId: string | undefined,
    @Headers('x-user-id') xUserId: string,
    @Headers('authorization') authorization?: string
  ): Promise<UploadedFormFile> {
    if (!file) throw new BadRequestException(formAreaRefusal('FORM_NO_FILE_PROVIDED'));
    await this.service.assertMayUploadAnswerFile(id, xUserId);
    // The member's own token travels on to the media service, which dates the upload from it.
    return this.formFiles.upload(id, itemId, file, xUserId, authorization);
  }

  /**
   * Streams one answer's file to a MANAGER of its form - the only reader a form file has. Its own
   * type and name, `attachment` so a browser saves rather than renders it, and `nosniff` so the type
   * read from the bytes at upload is the type the browser uses. Never through `GET /media/:id`.
   */
  @UseGuards(NginxAuthGuard)
  @Get(':id/files/:fileId')
  async downloadAnswerFile(
    @Param('id') id: string,
    @Param('fileId') fileId: string,
    @Res() res: Response,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    await this.service.assertFormAnswersReader(id, xUserId, ga === 'true');
    const { data, contentType, fileName } = await this.formFiles.download(id, fileId);
    res.set({
      'Content-Type': contentType,
      'Content-Disposition': contentDisposition(fileName, fileId.slice(0, 8)),
      'Content-Length': data.byteLength,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store, private',
    });
    res.send(data);
  }

  /** Removes the banner image from a form. Requires owner, co-owner, or MANAGE_FORMS flag. */
  @UseGuards(NginxAuthGuard)
  @Delete(':id/image')
  deleteImage(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    return this.service.clearImage(id, xUserId, ga === 'true');
  }

  /**
   * Formation values in use, with counts, for the "filtrer par formation" criterion editor.
   *
   * Any authenticated user may read it: it is an aggregate of a field already public on every
   * profile page, and it carries no identity. The counts are there so a manager can see that a
   * criterion reaches three people before building a price around it.
   */
  @UseGuards(NginxAuthGuard)
  @Get('criteria/formations')
  async formations() {
    return this.pricingFacts.listFormations();
  }

  /**
   * Returns whether the calling user has already submitted the specified form, with payment status.
   * `?answers=1` (the fill page) adds the caller's OWN answers, read-only (`myAnswers`; always empty
   * on an anonymous form).
   */
  @UseGuards(NginxAuthGuard)
  @Get(':id/check')
  async checkSubmission(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Query('answers') answers?: string
  ) {
    return this.service.hasSubmission(id, xUserId, answers === '1');
  }

  /**
   * "Reserver ma place": holds one seat of a capped form for the caller for ten minutes
   * (`FormsService.holdSeat`). A second press answers the same hold. Answers the seconds left.
   */
  @UseGuards(NginxAuthGuard)
  @Post(':id/seat-hold')
  @HttpCode(200)
  holdSeat(@Param('id') id: string, @Headers('x-user-id') xUserId: string) {
    return this.service.holdSeat(id, xUserId);
  }

  /** "Liberer ma place": gives the caller's seat hold back (idempotent). */
  @UseGuards(NginxAuthGuard)
  @Delete(':id/seat-hold')
  releaseSeatHold(@Param('id') id: string, @Headers('x-user-id') xUserId: string) {
    return this.service.releaseSeatHold(id, xUserId);
  }

  /** Submits a filled form on behalf of the calling user. */
  @UseGuards(NginxAuthGuard)
  @Post(':id/submit')
  submit(
    @Headers('x-user-id') xUserId: string,
    @Param('id') id: string,
    @Body() dto: SubmitFormDto,
    @Headers(CLIENT_VERSION_HEADER) clientVersion?: string | string[]
  ) {
    // The build the client names: an older one cannot draw the declared questions
    // (`respondent-identity.ts`, `predatesDeclaredFields`).
    return this.service.submit(id, {
      ...dto,
      userId: xUserId,
      clientVersion: clientVersionOf(clientVersion),
    });
  }

  /**
   * The caller's own answers to this form that they may still change (`FormsService.
   * myEditableAnswers`), each with the questions locked because they touch the price. Empty when the
   * form does not allow a change, is anonymous or is not open.
   */
  @UseGuards(NginxAuthGuard)
  @Get(':id/my-answers')
  myAnswers(@Param('id') id: string, @Headers('x-user-id') xUserId: string) {
    return this.service.myEditableAnswers(id, xUserId);
  }

  /**
   * Changes the caller's OWN answer (`FormsService.editAnswer`): the same checks as a submit, the
   * price-affecting questions locked, nothing about payment moved. Another person's answer is a 404.
   */
  @UseGuards(NginxAuthGuard)
  @Put(':id/submissions/:submissionId/answers')
  editAnswer(
    @Param('id') id: string,
    @Param('submissionId') submissionId: string,
    @Headers('x-user-id') xUserId: string,
    @Body() dto: EditAnswerDto
  ) {
    return this.service.editAnswer(id, submissionId, xUserId, dto.answers);
  }

  /**
   * How many answers of an anonymous form wait for their batch (`anonymous-answer-batches.ts`), and
   * the batch size, so the responses screen can say why they are not listed yet. Requires form owner
   * or MANAGE_FORMS flag, like the answers themselves.
   */
  @UseGuards(NginxAuthGuard)
  @Get(':id/held-answers')
  async getHeldAnswers(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    await this.service.assertFormAnswersReader(id, xUserId, ga === 'true');
    return this.service.heldAnswers(id);
  }

  /** Returns all submissions for the specified form. Requires form owner or MANAGE_FORMS flag. */
  @UseGuards(NginxAuthGuard)
  @Get(':id/submissions')
  async getSubmissions(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    await this.service.assertFormAnswersReader(id, xUserId, ga === 'true');
    return this.service.getSubmissions(id);
  }

  /**
   * The accounts that answered a named, internal form, to fill a new group's member picker. The same
   * rule as the answers themselves - `assertFormManager` - and refused `409` on an anonymous or a
   * public form (`form-respondents.ts`).
   */
  @UseGuards(NginxAuthGuard)
  @Get(':id/respondents')
  async getRespondents(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    await this.service.assertFormAnswersReader(id, xUserId, ga === 'true');
    return this.service.respondentsForGroup(id);
  }

  /**
   * The per-question results summary (G-RESULTS): counts, grid totals and scale means, aggregated in
   * SQL. THE SAME RULE AS THE RESPONSES LIST - `assertFormManager`, nobody else, not a respondent.
   */
  @UseGuards(NginxAuthGuard)
  @Get(':id/results')
  async getResults(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    await this.service.assertFormAnswersReader(id, xUserId, ga === 'true');
    return this.service.getResults(id);
  }

  /** Returns a single submission by its ID. Requires the submitter or a form manager. */
  @UseGuards(NginxAuthGuard)
  @Get('submissions/:submissionId')
  async getSubmissionById(
    @Param('submissionId') submissionId: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    await this.service.assertSubmissionAccess(submissionId, xUserId, ga === 'true');
    return this.service.getSubmissionById(submissionId);
  }

  // THERE IS NO PUBLIC `mark-paid`, AND THERE MUST NOT BE ONE. It existed until 2026-08-22 and
  // `assertSubmissionAccess` let the SUBMITTER through it, so any authenticated user could POST
  // their own pending submission id, with no body, and receive: `paymentStatus='paid'`, the form's
  // cotisation tag granted through `grantOrRenew`, and a `purchase_record` written with
  // `paymentMethod:'stripe'`, `status:'paid'` and the full amount - free goods plus revenue in an
  // association's books that no money ever backed. No Stripe call verified anything; the optional
  // `sessionId` was stored unchecked. Nothing in our own client ever called it.
  //
  // The legitimate ways a submission becomes paid all still exist and none of them is this: Lydia,
  // asked server to server about the row's OWN request, answers paid - triggered by the payer's
  // return (`confirm-payment` below) or by a Lydia callback core-service verified with the
  // association's Business key (`POST /api/internal/forms/submissions/:id/provider-confirm`,
  // `X-Internal-Secret`); a form manager takes cash through
  // `POST :id/submissions/:submissionId/validate-cash`, which is scoped to the form they manage;
  // and a free submission is written `'free'` at submit time.

  /**
   * Asks the provider whether a pending online answer was paid and records it if so, then answers
   * the submission like the GET above. Requires the submitter or a form manager. NOT a `mark-paid`
   * (see above): the caller names only the submission, and the payment is Lydia's answer about the
   * request the row itself stored (`FormsService.confirmPayment`).
   *
   * Each call may spend the platform's Lydia tokens on a `request/state`, so it is throttled per
   * user AND submission: `CONFIRM_PAYMENT_PER_MINUTE` covers the return page's poll (10 reads, 3 s
   * apart) and nothing like a loop. A 429 stops the page's poll on "awaiting confirmation".
   */
  @UseGuards(NginxAuthGuard, UserResourceThrottlerGuard)
  @Throttle({ default: { limit: CONFIRM_PAYMENT_PER_MINUTE, ttl: 60_000 } })
  @Post('submissions/:submissionId/confirm-payment')
  @HttpCode(200)
  async confirmPayment(
    @Param('submissionId') submissionId: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    await this.service.assertSubmissionAccess(submissionId, xUserId, ga === 'true');
    return this.service.confirmPayment(submissionId);
  }

  /**
   * PAYS THE CALLER'S OWN RELEASED ANSWER AGAIN ("Reprendre le paiement", `FormsService.
   * resumePayment`): a new Lydia request for the same answer, whose previous one was cancelled,
   * declined or expired. Only the submitter: a manager has nothing to pay, and another person's
   * answer is a 404. Answers what a submit answers (`checkoutUrl`, or `alreadyPaid`).
   */
  @UseGuards(NginxAuthGuard)
  @Post('submissions/:submissionId/resume-payment')
  @HttpCode(200)
  resumePayment(
    @Param('submissionId') submissionId: string,
    @Headers('x-user-id') xUserId: string,
    @Body() dto: ResumePaymentDto
  ) {
    return this.service.resumePayment(submissionId, xUserId, dto);
  }

  /**
   * PAYS THE BALANCE OF THE CALLER'S OWN ANSWER PAID IN TWO TIMES (`FormsService.payBalance`, G-DEPOSIT):
   * a new Lydia request for what remains after the deposit. Only the submitter; another person's
   * answer is a 404. Answers what a submit answers (`checkoutUrl`, or `alreadyPaid`).
   */
  @UseGuards(NginxAuthGuard)
  @Post('submissions/:submissionId/pay-balance')
  @HttpCode(200)
  payBalance(
    @Param('submissionId') submissionId: string,
    @Headers('x-user-id') xUserId: string,
    @Body() dto: ResumePaymentDto
  ) {
    return this.service.payBalance(submissionId, xUserId, dto);
  }

  /**
   * SETTLES THE CALLER'S OWN FAILED CARD PAYMENT IN PERSON INSTEAD ("Payer en direct",
   * `FormsService.switchToCash`, owner decision of 2026-11-23): the same answer, its online request
   * settled at Lydia first, now waits for cash until the form's deadline. Only the submitter: a
   * manager validates or cancels cash, and another person's answer is a 404. Answers
   * `{ submissionId, cashPayment, cashExpiresAt }`, or `alreadyPaid` when the request was paid.
   */
  @UseGuards(NginxAuthGuard)
  @Post('submissions/:submissionId/switch-to-cash')
  @HttpCode(200)
  switchToCash(@Param('submissionId') submissionId: string, @Headers('x-user-id') xUserId: string) {
    return this.service.switchToCash({ kind: 'member', submissionId, userId: xUserId });
  }

  /** Cancels a pending submission. Requires the submitter or a form manager. */
  @UseGuards(NginxAuthGuard)
  @Post('submissions/:submissionId/cancel')
  cancelSubmission(
    @Param('submissionId') submissionId: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    return this.service.cancelSubmission(submissionId, xUserId, ga === 'true');
  }

  /**
   * THE MEMBER LEAVES THE WAITING LIST (`waitlist.ts`): their own waiting answer is deleted. A 409
   * `WAITLIST_ANSWER_NOT_WAITING` when it was promoted meanwhile; another person's answer is a 404.
   */
  @UseGuards(NginxAuthGuard)
  @Post('submissions/:submissionId/leave-waitlist')
  @HttpCode(200)
  leaveWaitlist(
    @Param('submissionId') submissionId: string,
    @Headers('x-user-id') xUserId: string
  ) {
    return this.service.leaveWaitlist(submissionId, xUserId);
  }

  /**
   * A MANAGER PROMOTES ONE WAITING ANSWER BY HAND (`waitlist.ts`), above the capacity if the form is
   * full. Requires form owner or MANAGE_FORMS flag. Removing one from the list is the ordinary
   * delete of a submission.
   */
  @UseGuards(NginxAuthGuard)
  @Post(':id/submissions/:submissionId/promote')
  @HttpCode(200)
  promoteFromWaitlist(
    @Param('id') id: string,
    @Param('submissionId') submissionId: string,
    @Headers('x-user-id') callerId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    return this.service.promoteByHand(id, submissionId, callerId, ga === 'true');
  }

  /**
   * A MANAGER REVIEWS ONE ANSWER (G-REVIEW, `answer-review.ts`): `{ status?, note? }`, a key left
   * out is kept and `null` clears. The same reader as the answers (`assertFormAnswersReader`, run
   * by the service), never a respondent; refused on an anonymous form.
   */
  @UseGuards(NginxAuthGuard)
  @Patch(':id/submissions/:submissionId/review')
  reviewSubmission(
    @Param('id') id: string,
    @Param('submissionId') submissionId: string,
    @Body() body: ReviewSubmissionDto,
    @Headers('x-user-id') callerId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    return this.service.reviewSubmission(
      id,
      submissionId,
      callerId,
      ga === 'true',
      parseReviewPatch(body)
    );
  }

  /** Deletes a submission. Requires form manager access. */
  @UseGuards(NginxAuthGuard)
  @Delete('submissions/:submissionId')
  async deleteSubmission(
    @Param('submissionId') submissionId: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    await this.service.deleteSubmission(submissionId, xUserId, ga === 'true');
    return { ok: true };
  }

  // ── Cash payment admin endpoints ─────────────────────────────────────────

  /** Lists submissions awaiting cash validation. Requires form owner or MANAGE_FORMS flag. */
  @UseGuards(NginxAuthGuard)
  @Get(':id/submissions/pending-cash')
  listPendingCash(
    @Param('id') id: string,
    @Headers('x-user-id') xUserId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    return this.service.listPendingCash(id, xUserId, ga === 'true');
  }

  /** Validates a cash payment. Requires form owner or MANAGE_FORMS flag. */
  @UseGuards(NginxAuthGuard)
  @Post(':id/submissions/:submissionId/validate-cash')
  validateCash(
    @Param('id') id: string,
    @Param('submissionId') submissionId: string,
    @Headers('x-user-id') userId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    return this.service.validateCashPayment(id, submissionId, userId, ga === 'true');
  }

  /** Cancels a pending cash submission. Requires form owner or MANAGE_FORMS flag. */
  @UseGuards(NginxAuthGuard)
  @Post(':id/submissions/:submissionId/cancel-cash')
  cancelCash(
    @Param('id') id: string,
    @Param('submissionId') submissionId: string,
    @Headers('x-user-id') callerId: string,
    @Headers('x-global-admin') ga?: string
  ) {
    return this.service.cancelCashPayment(id, submissionId, callerId, ga === 'true');
  }

  /** Subscribes the calling user to open-time reminders for a form. */
  @UseGuards(NginxAuthGuard)
  @Post(':id/remind')
  subscribeReminder(@Param('id') id: string, @Headers('x-user-id') xUserId: string) {
    return this.service.subscribeReminder(id, xUserId);
  }

  /** Unsubscribes the calling user from reminders for a form. */
  @UseGuards(NginxAuthGuard)
  @Delete(':id/remind')
  unsubscribeReminder(@Param('id') id: string, @Headers('x-user-id') xUserId: string) {
    return this.service.unsubscribeReminder(id, xUserId);
  }

  /** Returns whether the calling user has an active reminder for a form. */
  @UseGuards(NginxAuthGuard)
  @Get(':id/remind')
  checkReminder(@Param('id') id: string, @Headers('x-user-id') xUserId: string) {
    return this.service.checkReminder(id, xUserId);
  }

  /**
   * Returns the calling user's full purchase history: paid form submissions,
   * boutique product purchases, and active cotisation tags.
   */
  @UseGuards(NginxAuthGuard)
  @Get('me/purchases')
  async myPurchases(@Headers('x-user-id') userId: string) {
    const [purchases, activeTags] = await Promise.all([
      this.purchaseRecordService.listByUser(userId),
      this.userTagService.listByUser(userId),
    ]);
    return {
      purchases,
      activeTags,
      cercleTopups: purchases.filter((p) => p.source === 'product'),
    };
  }

  /**
   * Exports all submissions for a form as an XLSX file download - or, with `format`, one of a priced
   * grid's two sheets as CSV (`product-grid-export.ts`). Requires form owner or MANAGE_FORMS flag.
   *
   * `labels` carries every word the file is written with, because this service has none - see
   * `export-labels.ts`. It is REQUIRED: a client that does not send it is refused rather than served
   * the English that was the defect.
   */
  @UseGuards(NginxAuthGuard)
  @Get(':id/export')
  async export(
    @Param('id') id: string,
    @Res() res: Response,
    @Headers('x-user-id') xUserId: string,
    @Query('labels') rawLabels?: string,
    @Headers('x-global-admin') ga?: string,
    @Query('format') rawFormat?: string
  ) {
    await this.service.assertFormAnswersReader(id, xUserId, ga === 'true');
    const { buffer, title, extension } = await this.service.exportSubmissions(
      id,
      parseExportLabels(rawLabels),
      parseExportFormat(rawFormat)
    );

    res.set({
      'Content-Type':
        extension === 'csv'
          ? 'text/csv; charset=utf-8'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': contentDisposition(`${title}.${extension}`, 'export'),
      'Content-Length': buffer.byteLength,
    });

    res.send(Buffer.from(buffer));
  }
}

/** The confirmed count of a `confirmOpeningNotify` query, or null when absent or not a whole count. */
function confirmedAskersOf(raw: string | undefined): number | null {
  const n = Number(raw);
  return raw !== undefined && Number.isInteger(n) && n > 0 ? n : null;
}
