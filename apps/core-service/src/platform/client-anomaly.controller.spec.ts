/// <reference types="jest" />

import { Logger } from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ClientAnomalyController, clientAnomalyLine } from './client-anomaly.controller';
import { CLIENT_PLATFORMS, SubmitClientAnomalyDto } from './dto/submit-client-anomaly.dto';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { AccountThrottlerGuard } from '../common/guards/account-throttler.guard';

const GOOD = {
  kind: 'wipe-case-collision',
  version: '1.10.2',
  platform: 'android-app',
  reason: 'deleted',
  twins: 1,
  twinsAlsoOwed: 0,
  ownIdLowerCase: false,
  native: true,
};

describe('ClientAnomalyController', () => {
  beforeEach(() => jest.restoreAllMocks());

  it('logs one ERROR line of typed facts, the reporter shortened and lower-cased', () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const dto = plainToInstance(SubmitClientAnomalyDto, GOOD);
    expect(new ClientAnomalyController().report(' ABCDEF12-0000 ', dto)).toEqual({
      recorded: true,
    });
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toBe(
      '[CLIENT_ANOMALY] kind=wipe-case-collision reporter=abcdef12 app=1.10.2 platform=android-app reason=deleted twins=1 twinsAlsoOwed=0 ownIdLowerCase=false native=true'
    );
    expect(clientAnomalyLine('u', dto)).not.toContain('ABCDEF12');
  });

  it('is guarded, throttled by account, and refuses a kind or a free-text field outside the allowlist', async () => {
    const handler = Object.getOwnPropertyDescriptor(
      ClientAnomalyController.prototype,
      'report'
    )?.value;
    expect(Reflect.getMetadata(PATH_METADATA, ClientAnomalyController)).toBe(
      'users/me/client-anomaly'
    );
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      NginxAuthGuard,
      AccountThrottlerGuard,
    ]);
    const bad = async (patch: object) =>
      (await validate(plainToInstance(SubmitClientAnomalyDto, { ...GOOD, ...patch }))).length;
    expect(await bad({})).toBe(0);
    expect(await bad({ kind: 'anything' })).toBeGreaterThan(0);
    expect(await bad({ reason: 'because' })).toBeGreaterThan(0);
    expect(await bad({ twins: 0 })).toBeGreaterThan(0);
    expect(await bad({ twins: '2' })).toBeGreaterThan(0);
  });

  it('refuses a version or a platform that could forge a log line (a 400 at the pipe)', async () => {
    const bad = async (patch: object) =>
      (await validate(plainToInstance(SubmitClientAnomalyDto, { ...GOOD, ...patch }))).length;
    expect(await bad({ version: 'a\nb' })).toBeGreaterThan(0);
    expect(await bad({ version: '1.0 [CLIENT_ANOMALY] kind=x' })).toBeGreaterThan(0);
    expect(await bad({ version: '1.10.2-alpha.3' })).toBe(0);
    expect(await bad({ platform: 'plan9' })).toBeGreaterThan(0);
    expect(await bad({ platform: 'web\nreporter=x' })).toBeGreaterThan(0);
  });

  it('accepts exactly the platform labels of libs/contracts/client-platforms.json', () => {
    const contract = JSON.parse(
      readFileSync(
        join(__dirname, '..', '..', '..', '..', 'libs', 'contracts', 'client-platforms.json'),
        'utf8'
      )
    ) as { platforms: string[] };
    expect([...CLIENT_PLATFORMS]).toEqual(contract.platforms);
  });
});
