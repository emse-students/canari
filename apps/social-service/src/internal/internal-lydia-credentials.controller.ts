import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Logger,
  Post,
  Put,
} from '@nestjs/common';
import { IsIn, IsNotEmpty, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import {
  LYDIA_PROVIDER_KINDS,
  LydiaCredentialsService,
  type BusinessKeyStatus,
  type LydiaProviderKind,
  type ProviderCredentialStatus,
} from '../associations/lydia-credentials.service';
import { assertInternalSecret } from './internal-secret.util';

/** Body of the Provider credential write (an admin's paste). */
export class SetProviderCredentialDto {
  @IsIn(LYDIA_PROVIDER_KINDS as unknown as string[])
  kind!: LydiaProviderKind;

  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  value!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  actor!: string;

  /** The check core ran before: `ok`, or absent when the credential cannot be checked. */
  @IsOptional()
  @IsIn(['ok'])
  check?: 'ok';
}

/** Body of the one-time seed of an empty vault from the env pair. */
export class SeedProviderPairDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  publicToken!: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  privateToken?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  actor!: string;
}

/** Body of the completion of a claimed daily check. */
export class DailyCheckClaimDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  claim!: string;
}

/** Body of a question about one vendor token. */
export class VendorTokenDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  vendorToken!: string;
}

/** Body of a recorded check result. */
export class RecordCheckDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  subject!: string;

  @IsIn(['ok', 'refused'])
  result!: 'ok' | 'refused';
}

/** Body of a recorded Business key check: the verdict and the hash of the key it was run on. */
export class RecordBusinessCheckDto extends RecordCheckDto {
  @IsString()
  @Length(64, 64)
  keyHash!: string;
}

/** Body of a received business webhook. */
export class WebhookEventDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  vendorToken!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  event!: string;
}

/** Body of a Business key replacement (core checked the pair with Lydia first). */
export class SetBusinessKeyDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  vendorToken!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  key!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  actor!: string;
}

/**
 * The vault of the platform's Lydia credentials, for core-service only (`X-Internal-Secret`, under
 * `/api/internal/` which nginx does not route, `no-store`). Values travel in BODIES, never paths, and
 * are never logged. Core owns the admin screen's routes and the checks against Lydia; this holds the
 * values and the result of each check.
 */
@Controller('internal/payments/lydia-credentials')
export class InternalLydiaCredentialsController {
  private readonly logger = new Logger(InternalLydiaCredentialsController.name);

  constructor(private readonly credentials: LydiaCredentialsService) {}

  /** The decrypted Provider pair, for the payment provider's calls. */
  @Get('provider-pair')
  @Header('Cache-Control', 'no-store')
  async providerPair(@Headers('x-internal-secret') secret: string) {
    assertInternalSecret(secret);
    return this.credentials.providerPair();
  }

  /** Stores (replaces) a Provider credential an admin pasted. */
  @Put('provider')
  @HttpCode(204)
  async setProvider(
    @Headers('x-internal-secret') secret: string,
    @Body() body: SetProviderCredentialDto
  ): Promise<void> {
    assertInternalSecret(secret);
    await this.credentials.setProvider(body.kind, body.value, body.actor, body.check ?? null);
  }

  /** Seeds an EMPTY vault with the env pair (both or none); never replaces a row. */
  @Post('provider-seed')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async seedProviderPair(
    @Headers('x-internal-secret') secret: string,
    @Body() body: SeedProviderPairDto
  ): Promise<{ written: boolean }> {
    assertInternalSecret(secret);
    return {
      written: await this.credentials.seedProviderPair(
        body.publicToken,
        body.privateToken ?? null,
        body.actor
      ),
    };
  }

  /** Whether an association holds the Business of a vendor token. */
  @Post('business-held')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async businessHeld(
    @Headers('x-internal-secret') secret: string,
    @Body() body: VendorTokenDto
  ): Promise<{ held: boolean }> {
    assertInternalSecret(secret);
    return { held: await this.credentials.holdsBusiness(body.vendorToken) };
  }

  /** Claims the daily check of the credentials (true once per period, across instances). */
  @Post('daily-check-claim')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async claimDailyCheck(
    @Headers('x-internal-secret') secret: string
  ): Promise<{ claim: string | null }> {
    assertInternalSecret(secret);
    return { claim: await this.credentials.claimDailyCheck() };
  }

  /** Marks the claimed daily check completed, while the claim is still the caller's. */
  @Post('daily-check-complete')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async completeDailyCheck(
    @Headers('x-internal-secret') secret: string,
    @Body() body: DailyCheckClaimDto
  ): Promise<{ completed: boolean }> {
    assertInternalSecret(secret);
    return { completed: await this.credentials.completeDailyCheck(body.claim) };
  }

  /** The decrypted key of a Business for a check, with the hash of the sealed key it came from. */
  @Post('business-check-key')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async businessCheckKey(
    @Headers('x-internal-secret') secret: string,
    @Body() body: VendorTokenDto
  ): Promise<{ key: string | null; keyHash: string | null }> {
    assertInternalSecret(secret);
    const found = await this.credentials.businessKeyForCheck(body.vendorToken);
    return { key: found?.key ?? null, keyHash: found?.keyHash ?? null };
  }

  /** Records the result of a Provider credential check (`subject` is the kind). */
  @Post('provider-check')
  @HttpCode(204)
  async providerCheck(
    @Headers('x-internal-secret') secret: string,
    @Body() body: RecordCheckDto
  ): Promise<void> {
    assertInternalSecret(secret);
    if (!(LYDIA_PROVIDER_KINDS as readonly string[]).includes(body.subject)) {
      this.logger.warn('[LYDIA-CREDENTIALS] provider check with an unknown kind - ignored');
      return;
    }
    await this.credentials.recordProviderCheck(body.subject as LydiaProviderKind, body.result);
  }

  /** The whole overview the admin screen draws (Provider rows and every Business). */
  @Get('overview')
  @Header('Cache-Control', 'no-store')
  async overview(
    @Headers('x-internal-secret') secret: string
  ): Promise<{ provider: ProviderCredentialStatus[]; businesses: BusinessKeyStatus[] }> {
    assertInternalSecret(secret);
    return {
      provider: await this.credentials.providerStatuses(),
      businesses: await this.credentials.businessStatuses(),
    };
  }

  /** Replaces a Business key. */
  @Put('business-key')
  @HttpCode(204)
  async setBusinessKey(
    @Headers('x-internal-secret') secret: string,
    @Body() body: SetBusinessKeyDto
  ): Promise<void> {
    assertInternalSecret(secret);
    await this.credentials.setBusinessKey(body.vendorToken, body.key, body.actor);
  }

  /** Journals a business webhook received by core (`subject` is the vendor token, `result` the event). */
  @Post('webhook-event')
  @HttpCode(204)
  async webhookEvent(
    @Headers('x-internal-secret') secret: string,
    @Body() body: WebhookEventDto
  ): Promise<void> {
    assertInternalSecret(secret);
    await this.credentials.recordWebhook(body.vendorToken, body.event);
  }

  /** The vendor tokens whose key the daily check covers. */
  @Get('business-tokens')
  @Header('Cache-Control', 'no-store')
  async businessTokens(
    @Headers('x-internal-secret') secret: string
  ): Promise<{ vendorTokens: string[] }> {
    assertInternalSecret(secret);
    return { vendorTokens: await this.credentials.businessesToCheck() };
  }

  /** Records the result of a Business key check (`subject` is the vendor token). */
  @Post('business-check')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async businessCheck(
    @Headers('x-internal-secret') secret: string,
    @Body() body: RecordBusinessCheckDto
  ): Promise<{ recorded: boolean }> {
    assertInternalSecret(secret);
    return {
      recorded: await this.credentials.recordBusinessCheck(body.subject, body.result, body.keyHash),
    };
  }
}
