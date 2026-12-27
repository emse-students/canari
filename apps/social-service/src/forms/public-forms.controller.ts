import { formAreaRefusal } from '../common/form-refusal-codes';
import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Logger,
  Param,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { clientAddress } from '../common/client-address';
import { CLIENT_VERSION_HEADER, clientVersionOf } from '../common/client-version';
import { ClientIpThrottlerGuard } from '../common/guards/client-ip-throttler.guard';
import { GuestReceiptDto, GuestSubmitFormDto } from './dto/form.dto';
import { CONFIRM_PAYMENT_PER_MINUTE } from './forms.controller';
import { FormsService } from './forms.service';
import type { GuestReceiptView } from './guest-receipt';
import { GuestReceiptThrottlerGuard } from './guest-receipt-throttler.guard';
import { RouteParams } from '../common/route-params';
import { FormFilesService, type UploadedGuestFile } from './form-files.service';
import { GUEST_FILE_MAX_BYTES } from './guest-file-limits';

/**
 * A PUBLIC FORM, ANSWERED WITHOUT AN ACCOUNT (user, 2026-09-30) - the two routes a guest on a
 * shared link calls, under `/api/public/`, where nginx strips every identity header.
 *
 * There is no captcha: the edge that offered one is gone, and the user chose a throttle and a
 * honeypot instead. The throttle counts per visitor, and that visitor is an ADDRESS: a room of
 * guests behind one NAT - a school network at an event - shares it, which is why the limit sits
 * well above what one person types and bounds only what a script can make this service store.
 */
@RouteParams({ id: 'uuid' })
@Controller('public/forms')
export class PublicFormsController {
  private readonly logger = new Logger(PublicFormsController.name);

  constructor(
    private readonly service: FormsService,
    private readonly formFiles: FormFilesService
  ) {}

  /** The questions of a public form. Unthrottled: a database read, as the post preview JSON is. */
  @Get(':id')
  get(@Param('id') id: string) {
    return this.service.getPublic(id);
  }

  /**
   * The file of one FILE question, before the answer is sent (decision of 2026-12-17). Six a minute
   * per address: an upload is up to 5 MB, and the paid answer's 30 is far too high for one. The
   * interceptor's ceiling is one byte above the cap so the service, not Multer, says what the cap is.
   * Answers `{ fileId, claim, fileName, sizeBytes, contentType }`: the claim is shown ONCE and the
   * answer must quote it (`fileClaims`), or the file attaches to nothing.
   */
  @UseGuards(ClientIpThrottlerGuard)
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: GUEST_FILE_MAX_BYTES + 1 } }))
  @Post(':id/files')
  async uploadFile(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @Body('itemId') itemId: string | undefined,
    @Req() req: Request
  ): Promise<UploadedGuestFile> {
    if (!file) throw new BadRequestException(formAreaRefusal('FORM_NO_FILE_PROVIDED'));
    return this.formFiles.uploadGuest(id, itemId, file, clientAddress(req));
  }

  /**
   * One guest answer. The reply is an ALLOWLIST (`toGuestSubmitReply`): that it was taken and, when
   * the form charges, where to pay (Lydia's payer page) or that cash is owed. Never a submission id
   * or anything else the service answers beside it.
   */
  @UseGuards(ClientIpThrottlerGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post(':id/submit')
  @HttpCode(200)
  async submit(@Param('id') id: string, @Body() dto: GuestSubmitFormDto, @Req() req: Request) {
    // A filled honeypot is answered like a FREE answer, stored nowhere, and logged, so a rise in
    // them is seen rather than guessed. On a paid form a bot can tell it from a real reply (no payer
    // page): an identical one would need a real Lydia request for the bot (forms.md, WP-P3).
    if (dto.website) {
      this.logger.warn(`[FORMS] guest answer dropped by the honeypot form=${id.slice(0, 8)}`);
      return { ok: true };
    }
    const result = await this.service.submit(
      id,
      {
        answers: dto.answers,
        // The seats and the other guests' names (`seats-and-early-bird.ts`), judged by `submit`.
        seats: dto.seats,
        seatNames: dto.seatNames,
        payerEmail: dto.payerEmail,
        paymentMethod: dto.paymentMethod,
        // Only what the form asks is kept; `submit` refuses the rest (`guest-identity.ts`).
        guestLastName: dto.guestLastName,
        guestFirstName: dto.guestFirstName,
        guestEmail: dto.guestEmail,
        // The claims of the files the answer cites (`FormFilesService.attachGuest`).
        ...(dto.fileClaims?.length
          ? { fileClaims: Object.fromEntries(dto.fileClaims.map((c) => [c.fileId, c.claim])) }
          : {}),
        // What the form asks a guest to declare (`respondent-identity.ts`), judged the same way.
        declaredFormation: dto.declaredFormation,
        declaredPromo: dto.declaredPromo,
        declaredStatus: dto.declaredStatus,
        declaredCampus: dto.declaredCampus,
        // The build the page names: an older one cannot draw the declared questions.
        clientVersion: clientVersionOf(req.headers[CLIENT_VERSION_HEADER]),
      },
      'guest',
      // The visitor a paid answer is counted against (PP5): the address the throttle counts too.
      clientAddress(req)
    );
    const reply = toGuestSubmitReply(result);
    this.logger.log(
      `[FORMS] guest answer stored form=${id.slice(0, 8)} ` +
        (reply.checkoutUrl ? 'online payment issued' : reply.cashPayment ? 'cash owed' : 'free')
    );
    return reply;
  }

  /**
   * THE GUEST RETURN PAGE (WP-P2): where a paid guest answer stands, confirmed at Lydia server to
   * server, for whoever holds its RECEIPT - the proof a guest has instead of a session
   * (`guest-receipt.ts`). The receipt travels in the body, so it stays out of the access logs. An
   * unknown receipt and a malformed one are the same 404. Throttled per receipt
   * (`GuestReceiptThrottlerGuard`) at the member's own confirmation rate: the page polls ten times,
   * three seconds apart, and each read of a pending answer spends one Lydia call.
   */
  @UseGuards(GuestReceiptThrottlerGuard)
  @Throttle({ default: { limit: CONFIRM_PAYMENT_PER_MINUTE, ttl: 60_000 } })
  @Post('receipts/confirm')
  @HttpCode(200)
  confirmReceipt(@Body() dto: GuestReceiptDto): Promise<GuestReceiptView> {
    return this.service.confirmGuestReceipt(dto.receipt);
  }

  /**
   * "PAYER EN DIRECT" FROM THE GUEST RETURN PAGE (owner decision of 2026-11-23): the answer the
   * RECEIPT proves, whose card payment failed, now waits for cash (`FormsService.switchToCash`) -
   * by the rules of a direct guest cash answer (a cash deadline, the visitor's ceiling counted on
   * this address). Answers the receipt's own view (`GuestReceiptView`), never an id. Throttled per
   * receipt like the confirmation: each switch may ask Lydia to settle the request.
   */
  @UseGuards(GuestReceiptThrottlerGuard)
  @Throttle({ default: { limit: CONFIRM_PAYMENT_PER_MINUTE, ttl: 60_000 } })
  @Post('receipts/switch-to-cash')
  @HttpCode(200)
  switchToCash(@Body() dto: GuestReceiptDto, @Req() req: Request): Promise<GuestReceiptView> {
    return this.service.switchGuestToCash(dto.receipt, clientAddress(req));
  }
}

/** What a guest is answered after a submit: these fields and nothing else. */
export interface GuestSubmitReply {
  ok: true;
  /** Lydia's payer page, when the answer is paid online. */
  checkoutUrl?: string;
  /** The answer is recorded and its price is owed in cash to the organiser. */
  cashPayment?: true;
  /** With `cashPayment`: the reference the guest gives the organiser (`guestReference`). */
  reference?: string;
}

/**
 * Picks the guest's reply out of `FormsService.submit`'s result. A paid answer whose request was
 * not issued (`submit` answers a `message` and has released the row) was NOT taken: it is a 502,
 * rather than a guest reading that an answer nobody can pay for was recorded.
 */
export function toGuestSubmitReply(result: {
  /** Read by nobody here: named so every shape `submit` answers is one this accepts. */
  submissionId?: string;
  /** An anonymous answer held for its batch (`anonymous-answer-batches.ts`): a free answer here. */
  held?: boolean;
  checkoutUrl?: string;
  cashPayment?: boolean;
  reference?: string;
  message?: string;
}): GuestSubmitReply {
  if (result.message && !result.checkoutUrl) {
    throw new BadGatewayException(formAreaRefusal('FORM_PAYMENT_REQUEST_FAILED'));
  }
  return {
    ok: true,
    ...(result.checkoutUrl ? { checkoutUrl: result.checkoutUrl } : {}),
    ...(result.cashPayment
      ? { cashPayment: true as const, ...(result.reference ? { reference: result.reference } : {}) }
      : {}),
  };
}
