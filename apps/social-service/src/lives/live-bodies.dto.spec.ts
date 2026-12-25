import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../validation-pipe-options';
import { parseReactionBurstInput } from './live-chat.service';
import {
  LIVE_CHAT_MENTIONS_BODY_MAX,
  LIVE_MENTION_AUDIENCE_IDS_MAX,
  LiveChatPostBodyDto,
  LiveMentionAudienceBodyDto,
  LiveModerationNoteBodyDto,
  LiveReactionBodyDto,
  LiveRemoveViewerBodyDto,
  LiveStartBodyDto,
  LiveTitleBodyDto,
} from './live-bodies.dto';

const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
const run = (metatype: new () => object, value: unknown) =>
  pipe.transform(value, { type: 'body', metatype });

describe('the live bodies are classes the WAF guard can measure', () => {
  it('keeps every field a handler reads and strips a stray one (the whitelist)', async () => {
    const cases: Array<[new () => object, Record<string, unknown>]> = [
      [LiveModerationNoteBodyDto, { reason: 'r', details: 'd' }],
      [
        LiveStartBodyDto,
        { key: 'k', associationId: 'a', acceptedRulesVersion: 1, title: 't', replay: true },
      ],
      [LiveTitleBodyDto, { title: 't' }],
      [LiveRemoveViewerBodyDto, { viewerId: 'v' }],
      [LiveChatPostBodyDto, { clientId: 'c', sealed: 's', mentions: ['a'], replayNotice: true }],
      [LiveMentionAudienceBodyDto, { ids: ['a'] }],
      [LiveReactionBodyDto, { burstId: 'b', counts: { like: 1 } }],
    ];
    for (const [cls, body] of cases) {
      const out = (await run(cls, { ...body, stray: 'x' })) as Record<string, unknown>;
      expect(out).not.toHaveProperty('stray');
      expect(JSON.parse(JSON.stringify(out))).toEqual(body);
    }
  });

  it('lets a wrong type through to the handler, which answers its own typed code', async () => {
    await expect(run(LiveChatPostBodyDto, { mentions: 'not-an-array' })).resolves.toBeDefined();
    await expect(run(LiveMentionAudienceBodyDto, { ids: { a: 1 } })).resolves.toBeDefined();
    await expect(run(LiveReactionBodyDto, { counts: 7 })).resolves.toBeDefined();
  });

  it('refuses the mentions of a line only above the leaf budget, never at the handler bound', async () => {
    const ok = Array.from({ length: LIVE_CHAT_MENTIONS_BODY_MAX }, (_, i) => `u${i}`);
    await expect(run(LiveChatPostBodyDto, { mentions: ok })).resolves.toBeDefined();
    await expect(
      run(LiveChatPostBodyDto, { mentions: [...ok, 'one-more'] })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses the ids of a mention-audience question only above the ceiling', async () => {
    const ok = Array.from({ length: LIVE_MENTION_AUDIENCE_IDS_MAX }, (_, i) => `u${i}`);
    await expect(run(LiveMentionAudienceBodyDto, { ids: ok })).resolves.toBeDefined();
    await expect(run(LiveMentionAudienceBodyDto, { ids: [...ok, 'x'] })).rejects.toBeInstanceOf(
      BadRequestException
    );
  });

  it('refuses an unknown reaction kind with the typed code, never drops it', async () => {
    const refused = run(LiveReactionBodyDto, { burstId: 'b', counts: { like: 2, bogus: 9 } });
    await expect(refused).rejects.toBeInstanceOf(BadRequestException);
    await expect(refused).rejects.toMatchObject({
      response: { code: 'LIVE_REACTION_INVALID', field: 'counts' },
    });
    await expect(run(LiveReactionBodyDto, { counts: { bogus: 1 } })).rejects.toBeInstanceOf(
      BadRequestException
    );
    const ok = (await run(LiveReactionBodyDto, {
      burstId: '8a1f0b1e-3c4d-4e5f-8a6b-7c8d9e0f1a2b',
      counts: { like: 2 },
    })) as LiveReactionBodyDto;
    expect(parseReactionBurstInput(ok).taps).toBe(2);
  });
});
