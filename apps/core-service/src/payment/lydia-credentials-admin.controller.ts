import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { IsString, MaxLength } from 'class-validator';
import { RouteParams } from '../common/route-params';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import {
  LydiaCredentialsService,
  type BusinessKeyView,
  type LydiaCredentialsOverview,
  type ProviderCredentialView,
} from './lydia-credentials.service';

/** A pasted Provider token. */
export class ProviderValueDto {
  @IsString()
  @MaxLength(512)
  value!: string;
}

/** A pasted Business private key. */
export class BusinessKeyDto {
  @IsString()
  @MaxLength(512)
  key!: string;
}

/**
 * Admin > Plateforme: every Lydia credential (the Provider pair and the Business key of every
 * association's account), global admins only. A pasted value is checked against Lydia before it is
 * taken; nothing returned ever carries a value, only its last four characters and its check.
 */
@RouteParams({ kind: 'opaque', vendorToken: 'opaque' })
@Controller('users/admin/platform/lydia-credentials')
@UseGuards(NginxAuthGuard, GlobalAdminGuard)
export class LydiaCredentialsAdminController {
  constructor(private readonly credentials: LydiaCredentialsService) {}

  /** Every credential's status. */
  @Get()
  overview(): Promise<LydiaCredentialsOverview> {
    return this.credentials.overview();
  }

  /** Replaces the Provider public token (`public`) or private token (`private`). */
  @Put('provider/:kind')
  setProvider(
    @Headers('x-user-id') xUserId: string,
    @Param('kind') kind: string,
    @Body() dto: ProviderValueDto
  ): Promise<ProviderCredentialView> {
    if (kind !== 'public' && kind !== 'private') throw new NotFoundException();
    return this.credentials.setProvider(kind, dto.value, xUserId.trim().toLowerCase());
  }

  /** Replaces the key of the Business `vendorToken`. */
  @Put('business/:vendorToken')
  setBusinessKey(
    @Headers('x-user-id') xUserId: string,
    @Param('vendorToken') vendorToken: string,
    @Body() dto: BusinessKeyDto
  ): Promise<BusinessKeyView> {
    return this.credentials.setBusinessKey(vendorToken, dto.key, xUserId.trim().toLowerCase());
  }

  /** "Tout vérifier maintenant": checks every credential against Lydia, answers the new status. */
  @Post('check')
  @HttpCode(200)
  async check(): Promise<LydiaCredentialsOverview> {
    const checkTally = await this.credentials.checkAll();
    return { ...(await this.credentials.overview()), checkTally };
  }
}
