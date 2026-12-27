import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { BindDeviceBodyDto, OidcCallbackBodyDto } from '../auth/auth-bodies.dto';
import {
  CancelRequestBodyDto,
  CashierErasureRevokeBodyDto,
  OnboardingBodyDto,
  RequestStateBodyDto,
} from '../payment/payment-bodies.dto';
import { CANAQUIZ_CHARACTER_INVALID, validateCharacter } from './canaquiz-character';
import {
  AlumniAccountCreatedBodyDto,
  AlumniMergePushBodyDto,
  CanaquizCharacterBodyDto,
  MAIL_SENDERS_BODY_ADDRESSES_MAX,
  MailSendersBodyDto,
  MergeAlumniDuplicateBodyDto,
  ProfileCorrectionRefuseBodyDto,
  ProfileCorrectionRequestBodyDto,
} from './users-bodies.dto';

const pipe = new ValidationPipe({ whitelist: true, transform: true });
const run = (metatype: new () => object, value: unknown) =>
  pipe.transform(value, { type: 'body', metatype });
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));

const CHARACTER = {
  skin: 1,
  hair: 2,
  hairColor: 3,
  hat: 4,
  outfit: 5,
  outfitColor: 1,
  accessory: 0,
};

describe('the core-service bodies are classes the WAF guard can measure', () => {
  it('keeps every field a handler reads and strips a stray one (the whitelist)', async () => {
    const legal = {
      name: 'n',
      address: 'a',
      zipcode: 'z',
      city: 'c',
      country: 'FR',
      businessEmail: 'e',
      businessPhone: 'p',
    };
    const cases: Array<[new () => object, Record<string, unknown>]> = [
      [MailSendersBodyDto, { addresses: ['a@b.c'] }],
      [AlumniAccountCreatedBodyDto, { accountUuid: 'u' }],
      [
        AlumniMergePushBodyDto,
        {
          duplicateUuid: 'a',
          targetUuid: 'b',
          mergeId: 'm',
          duplicateSubject: 's',
          targetSubject: 't',
        },
      ],
      [MergeAlumniDuplicateBodyDto, { targetUuid: 't', reason: 'r' }],
      [ProfileCorrectionRefuseBodyDto, { note: 'n' }],
      [ProfileCorrectionRequestBodyDto, { message: 'm' }],
      [OidcCallbackBodyDto, { code: 'c', redirect_uri: 'u', code_verifier: 'v', visitor: true }],
      [BindDeviceBodyDto, { deviceId: 'd' }],
      [CancelRequestBodyDto, { requestId: '1', connectAccountId: 'c' }],
      [
        RequestStateBodyDto,
        { sessionId: 's', orderRef: 'o', connectAccountId: 'c', expectedAmountCents: 5 },
      ],
      [
        CashierErasureRevokeBodyDto,
        {
          associationId: 'a',
          vendorToken: 'v',
          contextPhone: 'p',
          cashierPhone: 'q',
          reason: 'erasure',
          claimToken: 'k',
        },
      ],
      [
        OnboardingBodyDto,
        {
          associationId: 'a',
          existingAccountId: 'e',
          returnUrl: 'r',
          refreshUrl: 'f',
          legalProfile: legal,
        },
      ],
    ];
    for (const [cls, body] of cases) {
      const out = await run(cls, { ...body, stray: 'x' });
      expect(plain(out)).toEqual(body);
    }
  });

  it('strips a stray key of the nested legal profile', async () => {
    const out = (await run(OnboardingBodyDto, {
      associationId: 'a',
      legalProfile: { name: 'n', evil: 1 },
    })) as OnboardingBodyDto;
    expect(plain(out.legalProfile)).toEqual({ name: 'n' });
  });

  it('refuses the sender addresses only above the ceiling, and lets a wrong type reach the handler', async () => {
    const ok = Array.from({ length: MAIL_SENDERS_BODY_ADDRESSES_MAX }, (_, i) => `a${i}@b.c`);
    await expect(run(MailSendersBodyDto, { addresses: ok })).resolves.toBeDefined();
    await expect(run(MailSendersBodyDto, { addresses: [...ok, 'x'] })).rejects.toBeInstanceOf(
      BadRequestException
    );
    await expect(run(MailSendersBodyDto, { addresses: 'a@b.c' })).resolves.toBeDefined();
  });

  it('keeps a character strict: a stray key is refused with the typed code, never dropped', async () => {
    expect(plain(await run(CanaquizCharacterBodyDto, CHARACTER))).toEqual(CHARACTER);
    const refused = run(CanaquizCharacterBodyDto, { ...CHARACTER, admin: true });
    await expect(refused).rejects.toBeInstanceOf(BadRequestException);
    await expect(refused).rejects.toMatchObject({
      response: { code: CANAQUIZ_CHARACTER_INVALID, reason: 'unknown_field' },
    });
    expect(validateCharacter({ ...CHARACTER, admin: true }).ok).toBe(false);
  });
});
