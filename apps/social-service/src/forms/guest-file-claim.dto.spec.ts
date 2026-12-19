import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { GUEST_FILE_CLAIMS_MAX, GuestSubmitFormDto } from './dto/form.dto';

/** The claims a guest's answer quotes are a BOUNDED list of well-shaped pairs, judged before the service. */
const FILE_ID = '11111111-1111-4111-8111-111111111111';
const CLAIM = 'a'.repeat(32);

const errorsOf = async (fileClaims: unknown) =>
  validate(plainToInstance(GuestSubmitFormDto, { answers: {}, fileClaims }));

describe('GuestSubmitFormDto.fileClaims', () => {
  it('takes no claim, one claim, and a well-shaped list', async () => {
    expect(await errorsOf(undefined)).toHaveLength(0);
    expect(await errorsOf([{ fileId: FILE_ID, claim: CLAIM }])).toHaveLength(0);
  });

  // Control: the `@Matches` and `@IsUUID` removed -> each of these passes validation.
  it.each([
    ['a claim that is not 32 hex digits', [{ fileId: FILE_ID, claim: 'nope' }]],
    ['a file id that is not a uuid', [{ fileId: 'x', claim: CLAIM }]],
    ['a claim that is not a string', [{ fileId: FILE_ID, claim: { $ne: 1 } }]],
    ['a map instead of a list', { [FILE_ID]: CLAIM }],
  ])('refuses %s', async (_name, value) => {
    expect((await errorsOf(value)).length).toBeGreaterThan(0);
  });

  it(`refuses more than ${GUEST_FILE_CLAIMS_MAX} claims, which also keeps the body inside its leaf budget`, async () => {
    const claims = (n: number) =>
      Array.from({ length: n }, () => ({ fileId: FILE_ID, claim: CLAIM }));
    expect(await errorsOf(claims(GUEST_FILE_CLAIMS_MAX))).toHaveLength(0);
    expect((await errorsOf(claims(GUEST_FILE_CLAIMS_MAX + 1))).length).toBeGreaterThan(0);
  });
});
