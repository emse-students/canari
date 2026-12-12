import 'reflect-metadata';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { SubmitAppLogDto } from './submit-app-log.dto';

const good = { text: '# log', version: '1.10.0', platform: 'android-app' };
const errorsFor = (body: unknown) => validate(plainToInstance(SubmitAppLogDto, body));

describe('SubmitAppLogDto', () => {
  it('accepts a well-formed body', async () => {
    expect(await errorsFor(good)).toHaveLength(0);
  });

  it.each([
    ['empty text', { ...good, text: '' }, 'text'],
    ['missing version', { ...good, version: undefined }, 'version'],
    ['non-string platform', { ...good, platform: 3 }, 'platform'],
    ['over-long version', { ...good, version: 'v'.repeat(65) }, 'version'],
    ['over-long platform', { ...good, platform: 'p'.repeat(33) }, 'platform'],
  ])('refuses %s', async (_name, body, property) => {
    expect((await errorsFor(body)).map((e) => e.property)).toEqual([property]);
  });
});
