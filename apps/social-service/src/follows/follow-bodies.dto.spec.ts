import { BadRequestException, ValidationPipe } from '@nestjs/common';
import {
  GALLERY_NOTICE_BODY_RECIPIENTS_MAX,
  GalleryNoticeBodyDto,
} from '../gallery-notices/gallery-notice-bodies.dto';
import {
  ADMIN_QUEUE_SEEN_BODY_IDS_MAX,
  AdminQueueSeenBodyDto,
} from '../admin-queues/admin-queue-bodies.dto';
import { BirthdayBodyDto } from '../birthdays/birthday-body.dto';
import { RefundBodyDto, RefundResolveBodyDto } from '../associations/refunds/refund-bodies.dto';
import {
  PRESENCE_AUDIENCE_BODY_IDS_MAX,
  PresenceAudienceBodyDto,
} from '../internal/internal-bodies.dto';
import { parseGalleryNoticeBody } from '../gallery-notices/gallery-notice-body';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../validation-pipe-options';
import {
  BellLevelBodyDto,
  FOLLOW_STATUS_BODY_IDS_MAX,
  FollowStatusesBodyDto,
  SuggestionDismissBodyDto,
} from './follow-bodies.dto';

const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
const run = (metatype: new () => object, value: unknown) =>
  pipe.transform(value, { type: 'body', metatype });
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
const ids = (n: number) => Array.from({ length: n }, (_, i) => `u${i}`);

describe('the remaining social bodies are classes the WAF guard can measure', () => {
  it('keeps every field a handler reads and strips a stray one (the whitelist)', async () => {
    const cases: Array<[new () => object, Record<string, unknown>]> = [
      [BellLevelBodyDto, { level: 'all' }],
      [FollowStatusesBodyDto, { userIds: ['a'] }],
      [SuggestionDismissBodyDto, { kind: 'user', targetId: 't' }],
      [AdminQueueSeenBodyDto, { ids: ['a'] }],
      [BirthdayBodyDto, { month: 1, day: 2, visibility: 'public' }],
      [RefundBodyDto, { kind: 'total', amountCents: 5, reason: 'r', idempotencyKey: 'k' }],
      [RefundResolveBodyDto, { refunded: true }],
      [PresenceAudienceBodyDto, { viewerId: 'v', userIds: ['a'] }],
    ];
    for (const [cls, body] of cases) {
      const out = await run(cls, { ...body, stray: 'x' });
      expect(plain(out)).toEqual(body);
    }
  });

  it('refuses an array only above its leaf budget, and lets a wrong type reach the handler', async () => {
    const arrays: Array<[new () => object, string, number]> = [
      [FollowStatusesBodyDto, 'userIds', FOLLOW_STATUS_BODY_IDS_MAX],
      [AdminQueueSeenBodyDto, 'ids', ADMIN_QUEUE_SEEN_BODY_IDS_MAX],
      [PresenceAudienceBodyDto, 'userIds', PRESENCE_AUDIENCE_BODY_IDS_MAX],
    ];
    for (const [cls, field, max] of arrays) {
      await expect(run(cls, { [field]: ids(max) })).resolves.toBeDefined();
      await expect(run(cls, { [field]: ids(max + 1) })).rejects.toBeInstanceOf(BadRequestException);
      await expect(run(cls, { [field]: 'nope' })).resolves.toBeDefined();
    }
  });

  it('keeps the presence body at or under the ceiling with its viewerId', () => {
    expect(PRESENCE_AUDIENCE_BODY_IDS_MAX + 1).toBeLessThanOrEqual(1000);
  });

  describe('the gallery notice body stays STRICT (MiGallery drops a batch on any other 4xx)', () => {
    const recipient = { sub: 's', newPhotos: 1, toConfirm: 0 };
    const good = {
      idempotencyKey: '8a1f0b1e-3c4d-4e5f-8a6b-7c8d9e0f1a2b',
      kind: 'x',
      recipients: [recipient],
    };

    it('keeps the declared keys', async () => {
      expect(plain(await run(GalleryNoticeBodyDto, good))).toEqual(good);
    });

    it('refuses a stray key of the body and of a recipient with a 400, never drops it', async () => {
      await expect(run(GalleryNoticeBodyDto, { ...good, extra: 1 })).rejects.toBeInstanceOf(
        BadRequestException
      );
      await expect(
        run(GalleryNoticeBodyDto, { ...good, recipients: [{ ...recipient, extra: 1 }] })
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(() => parseGalleryNoticeBody({ ...good, extra: 1 })).toThrow(BadRequestException);
    });

    it('bounds the recipients under the ceiling, above the parser own 413 bound', async () => {
      const many = (n: number) => Array.from({ length: n }, () => recipient);
      await expect(
        run(GalleryNoticeBodyDto, { ...good, recipients: many(GALLERY_NOTICE_BODY_RECIPIENTS_MAX) })
      ).resolves.toBeDefined();
      await expect(
        run(GalleryNoticeBodyDto, {
          ...good,
          recipients: many(GALLERY_NOTICE_BODY_RECIPIENTS_MAX + 1),
        })
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(2 + 3 * GALLERY_NOTICE_BODY_RECIPIENTS_MAX).toBeLessThanOrEqual(1000);
    });
  });
});
