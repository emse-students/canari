import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  CreateProductDto,
  ReorderMembersDto,
  REORDER_MEMBERS_MAX,
  REQUIRED_TAGS_MAX,
  UpdateProductDto,
} from './association.dto';
import { POSTER_ENTRIES_MAX, SetPosterEntriesDto } from './poster.dto';
import { AddPartnershipCodesDto, PARTNERSHIP_CODES_MAX } from './partnership.dto';
import {
  CreatePostDto,
  POLL_OPTIONS_MAX,
  POST_POLLS_MAX,
  PollInputDto,
  UpdatePostDto,
  VOTE_OPTIONS_MAX,
  VotePollDto,
} from '../../posts/dto/post.dto';
import { POST_ATTACHMENTS_MAX } from '../../posts/post-attachment-cap';
import { InstitutionReachDto } from '../../spaces/institution-reach.dto';
import { MAX_REACH_SPACES } from '../../spaces/institution-reach';
import {
  CreateAssociationCalendarEventDto,
  UpdateAssociationCalendarEventDto,
} from './association.dto';

/**
 * The array bodies the WAF guard (`request-body-leaves.spec.ts`) used to record as unbounded: each
 * now refuses an array over its cap with a 400 from the validator, and accepts one AT the cap.
 */
const strings = (n: number) => Array.from({ length: n }, (_, i) => `v${i}`);
const props = (cls: new () => object, body: object) =>
  validateSync(plainToInstance(cls, body)).map((e) => e.property);

describe.each([
  ['ReorderMembersDto.userIds', ReorderMembersDto, 'userIds', REORDER_MEMBERS_MAX, {}],
  ['AddPartnershipCodesDto.codes', AddPartnershipCodesDto, 'codes', PARTNERSHIP_CODES_MAX, {}],
  ['VotePollDto.optionIds', VotePollDto, 'optionIds', VOTE_OPTIONS_MAX, {}],
  ['UpdateProductDto.requiredTags', UpdateProductDto, 'requiredTags', REQUIRED_TAGS_MAX, {}],
] as const)('%s', (_name, cls, key, max, extra) => {
  it('accepts an array at the cap', () => {
    expect(props(cls as never, { ...extra, [key]: strings(max) })).toEqual([]);
  });
  it('refuses an array one over the cap', () => {
    expect(props(cls as never, { ...extra, [key]: strings(max + 1) })).toContain(key);
  });
});

describe('CreateProductDto.requiredTags', () => {
  it('refuses an array one over the cap', () => {
    const errs = validateSync(
      plainToInstance(CreateProductDto, { requiredTags: strings(REQUIRED_TAGS_MAX + 1) })
    );
    expect(errs.map((e) => e.property)).toContain('requiredTags');
  });
});

const media = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    type: 'image',
    mediaId: `m${i}`,
    key: 'k',
    iv: 'i',
    mimeType: 'image/jpeg',
    size: 1,
  }));
const poll = (options: number) => ({
  question: 'q',
  options: Array.from({ length: options }, (_, i) => ({ label: `o${i}` })),
});
const space = (i: number) => ({ formation: `f${i}`, campus: `c${i}` });

describe.each([CreatePostDto, UpdatePostDto] as const)('%p body arrays', (cls) => {
  const base = { markdown: 'x' };
  it.each(['media', 'images'] as const)(
    '%s: at the attachment cap passes, one over is refused',
    (key) => {
      expect(props(cls as never, { ...base, [key]: media(POST_ATTACHMENTS_MAX) })).toEqual([]);
      expect(props(cls as never, { ...base, [key]: media(POST_ATTACHMENTS_MAX + 1) })).toContain(
        key
      );
    }
  );
  it('polls: at the cap passes, one over is refused', () => {
    expect(props(cls as never, { ...base, polls: Array(POST_POLLS_MAX).fill(poll(2)) })).toEqual(
      []
    );
    expect(
      props(cls as never, { ...base, polls: Array(POST_POLLS_MAX + 1).fill(poll(2)) })
    ).toContain('polls');
  });
  it('reach: at the space cap passes, one over is refused', () => {
    const reach = (n: number) => ({
      spaces: Array.from({ length: n }, (_, i) => space(i)),
      public: 'all',
    });
    expect(props(cls as never, { ...base, reach: reach(MAX_REACH_SPACES) })).toEqual([]);
    expect(props(cls as never, { ...base, reach: reach(MAX_REACH_SPACES + 1) })).toContain('reach');
  });
});

describe('PollInputDto.options', () => {
  it('accepts the cap and refuses one over', () => {
    expect(props(PollInputDto, poll(POLL_OPTIONS_MAX))).toEqual([]);
    expect(props(PollInputDto, poll(POLL_OPTIONS_MAX + 1))).toContain('options');
  });
});

describe('the institution reach on a calendar event', () => {
  const reach = (n: number) => ({
    spaces: Array.from({ length: n }, (_, i) => space(i)),
    public: 'all',
  });
  it.each([CreateAssociationCalendarEventDto, UpdateAssociationCalendarEventDto] as const)(
    '%p refuses a reach of more spaces than the cap',
    (cls) => {
      expect(props(cls as never, { reach: reach(MAX_REACH_SPACES + 1) })).toContain('reach');
      expect(props(cls as never, { reach: reach(MAX_REACH_SPACES) })).not.toContain('reach');
    }
  );
});

describe('InstitutionReachDto leaves the TYPED refusal to the reach resolver', () => {
  it('lets a pair missing a field and an empty spaces list through, to institution_reach_invalid', () => {
    expect(props(InstitutionReachDto, { spaces: [{ formation: 'f' }], public: 'all' })).toEqual([]);
    expect(props(InstitutionReachDto, { spaces: [], public: 'nobody' })).toEqual([]);
  });
});

describe('SetPosterEntriesDto.entries', () => {
  const entries = (n: number) =>
    Array.from({ length: n }, () => ({
      associationId: '00000000-0000-4000-8000-000000000000',
      enabled: true,
      zoneId: '00000000-0000-4000-8000-000000000001',
    }));

  it('accepts a body at the cap, which is under the WAF wall of 1000 leaves', () => {
    expect(props(SetPosterEntriesDto, { entries: entries(POSTER_ENTRIES_MAX) })).toEqual([]);
    expect(POSTER_ENTRIES_MAX * 3).toBeLessThanOrEqual(1000);
  });
  it('refuses a body one over the cap', () => {
    expect(props(SetPosterEntriesDto, { entries: entries(POSTER_ENTRIES_MAX + 1) })).toContain(
      'entries'
    );
    expect((POSTER_ENTRIES_MAX + 1) * 3).toBeGreaterThan(1000);
  });
});
