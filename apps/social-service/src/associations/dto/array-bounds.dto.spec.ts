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
import { AddPartnershipCodesDto, PARTNERSHIP_CODES_MAX } from './partnership.dto';
import { VOTE_OPTIONS_MAX, VotePollDto } from '../../posts/dto/post.dto';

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
