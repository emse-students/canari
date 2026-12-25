import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../validation-pipe-options';
import {
  CalendarFeedSelectionBodyDto,
  LydiaAccountBodyDto,
  PurchaseCompletedBodyDto,
  ShopCheckoutBodyDto,
} from './association-bodies.dto';
import {
  CALENDAR_MONTH_SPACE_IDS_BODY_MAX,
  PublishCalendarMonthBodyDto,
  SaveCalendarMonthBodyDto,
  UnpublishCalendarMonthBodyDto,
} from './calendar-month-bodies.dto';
import { sanitizeSheetSettings } from './calendar-month-rules';

const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
const run = (metatype: new () => object, value: unknown) =>
  pipe.transform(value, { type: 'body', metatype });
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));

const SETTINGS = {
  bgOpacity: 50,
  scrimOpacity: 40,
  vignetteOpacity: 10,
  bgBlur: 4,
  cellBgOpacity: 60,
  logoOpacity: 80,
  textColor: '#ffffff',
  accentColor: '#ffcc00',
  cellBg: '#000000',
  cellBorderWidth: 1,
  cellBorderColor: 'dark',
};
const MEDIA_REF = {
  mediaId: '8a1f0b1e-3c4d-4e5f-8a6b-7c8d9e0f1a2b',
  key: 'a'.repeat(64),
  iv: 'b'.repeat(24),
  mimeType: 'image/png',
  size: 10,
};

describe('the association and calendar-month bodies are classes the WAF guard can measure', () => {
  it('keeps every field a handler reads and strips a stray one (the whitelist)', async () => {
    const cases: Array<[new () => object, Record<string, unknown>]> = [
      [CalendarFeedSelectionBodyDto, { campus: 'c', formation: 'f', associationId: 'a' }],
      [
        ShopCheckoutBodyDto,
        { customAmountCents: 500, successUrl: 's', cancelUrl: 'c', payerEmail: 'e' },
      ],
      [
        LydiaAccountBodyDto,
        { lydiaAccountId: 'a', lydiaDashboardUrl: 'u', businessPrivateToken: 't' },
      ],
      [PurchaseCompletedBodyDto, { checkoutId: 'c', requestId: '1', vendorToken: 'v' }],
      [
        SaveCalendarMonthBodyDto,
        { spaceIds: ['a'], month: '2026-12', settings: SETTINGS, photoSource: 'current' },
      ],
      [
        PublishCalendarMonthBodyDto,
        {
          spaceIds: ['a'],
          month: '2026-12',
          pdf: { ...MEDIA_REF, mimeType: 'application/pdf' },
          png: MEDIA_REF,
          settingsFingerprint: 's',
          eventsFingerprint: 'e',
        },
      ],
      [UnpublishCalendarMonthBodyDto, { spaceIds: ['a'], month: '2026-12' }],
    ];
    for (const [cls, body] of cases) {
      const out = await run(cls, { ...body, stray: 'x' });
      expect(plain(out)).toEqual(body);
    }
  });

  it('strips a stray key of the nested settings, as sanitizeSheetSettings drops it anyway', async () => {
    const out = (await run(SaveCalendarMonthBodyDto, {
      spaceIds: ['a'],
      settings: { ...SETTINGS, evil: 'x' },
    })) as SaveCalendarMonthBodyDto;
    expect(plain(out.settings)).toEqual(SETTINGS);
    expect(sanitizeSheetSettings(out.settings)).toEqual(SETTINGS);
  });

  it('lets a wrong type through to the parsers, which answer their own typed codes', async () => {
    await expect(
      run(SaveCalendarMonthBodyDto, { spaceIds: 'a,b', settings: 3 })
    ).resolves.toBeDefined();
    await expect(run(PublishCalendarMonthBodyDto, { pdf: 'x', png: null })).resolves.toBeDefined();
    await expect(run(UnpublishCalendarMonthBodyDto, { spaceIds: { a: 1 } })).resolves.toBeDefined();
  });

  it('refuses the space ids of every month body only above the leaf budget', async () => {
    const ok = Array.from({ length: CALENDAR_MONTH_SPACE_IDS_BODY_MAX }, (_, i) => `s${i}`);
    for (const cls of [
      SaveCalendarMonthBodyDto,
      PublishCalendarMonthBodyDto,
      UnpublishCalendarMonthBodyDto,
    ]) {
      await expect(run(cls, { spaceIds: ok })).resolves.toBeDefined();
      await expect(run(cls, { spaceIds: [...ok, 'one-more'] })).rejects.toBeInstanceOf(
        BadRequestException
      );
    }
  });

  it('keeps the widest month body at or under the WAF ceiling', () => {
    const publishOthers = 1 + 5 + 5 + 2;
    expect(CALENDAR_MONTH_SPACE_IDS_BODY_MAX + publishOthers + 1).toBeLessThanOrEqual(1000);
    const saveOthers = 1 + Object.keys(SETTINGS).length + 1;
    expect(CALENDAR_MONTH_SPACE_IDS_BODY_MAX + saveOthers).toBeLessThanOrEqual(1000);
  });
});
