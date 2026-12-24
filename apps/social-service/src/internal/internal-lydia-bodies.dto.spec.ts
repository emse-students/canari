import { ValidationPipe } from '@nestjs/common';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../validation-pipe-options';
import {
  CashierRecordBodyDto,
  HandoverRecordBodyDto,
  LegacyClaimBodyDto,
  LydiaReadinessBodyDto,
  ProfileCorrectionBodyDto,
  ProfileCorrectionFiledBodyDto,
  RecordRevokeBodyDto,
  ResponsableClaimBodyDto,
} from './internal-lydia-bodies.dto';

const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
const run = (metatype: new () => object, value: unknown) =>
  pipe.transform(value, { type: 'body', metatype });

describe('the Lydia, profile and legacy-claim bodies are classes the WAF guard can measure', () => {
  it('keeps every field a handler reads and strips a stray one (the whitelist)', async () => {
    const cases: Array<[new () => object, Record<string, unknown>]> = [
      [
        CashierRecordBodyDto,
        {
          vendorToken: 't',
          userId: 'u',
          phone: 'p',
          role: 'r',
          addedByUserId: 'a',
          confirmed: true,
          cashierId: 'c',
          claimToken: 'k',
        },
      ],
      [
        HandoverRecordBodyDto,
        {
          vendorToken: 't',
          userId: 'u',
          phone: 'p',
          previousResponsableId: 'x',
          actorId: 'a',
          confirmed: false,
          claimToken: 'k',
        },
      ],
      [
        RecordRevokeBodyDto,
        {
          cashierId: 'c',
          number: 'current',
          verified: true,
          actorId: 'a',
          cashierPhone: 'p',
          claimToken: 'k',
        },
      ],
      [LydiaReadinessBodyDto, { vendorToken: 't', ready: true, cause: 'webhook-validated' }],
      [ResponsableClaimBodyDto, { userId: 'u', phone: 'p', mode: 'add', allowNumberChange: true }],
      [ProfileCorrectionFiledBodyDto, { requestId: 'r', requesterId: 'q' }],
      [
        ProfileCorrectionBodyDto,
        { recipientId: 'r', outcome: 'applied', requestId: 'q', note: 'n' },
      ],
      [LegacyClaimBodyDto, { userId: 'u', firstName: 'f', lastName: 'l', promo: 2020 }],
    ];
    for (const [cls, body] of cases) {
      const out = (await run(cls, { ...body, stray: 1 })) as Record<string, unknown>;
      expect(out).toMatchObject(body);
      expect(out).not.toHaveProperty('stray');
    }
  });

  it('lets an empty or mistyped body through, so each handler keeps its typed 400', async () => {
    await expect(run(CashierRecordBodyDto, {})).resolves.toBeDefined();
    await expect(run(RecordRevokeBodyDto, { verified: 'yes', number: 3 })).resolves.toMatchObject({
      verified: 'yes',
    });
  });
});
