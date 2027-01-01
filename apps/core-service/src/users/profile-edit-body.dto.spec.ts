import { BadRequestException } from '@nestjs/common';
import { parseBody } from '../testing/bodyPipe';
import { SetProfileBodyDto } from './profile-edit-body.dto';

/** What `saveProfile` (frontend/src/lib/profile/profileEdit.ts) sends, with and without `requestId`. */
const profile = {
  campus: 'Saint-Etienne',
  cursus: [{ formation: 'ISMIN', promo: 2026 }],
  posts: ['EMSE'],
  firstName: 'Ada',
  lastName: 'Lovelace',
};

describe('SetProfileBodyDto (PUT users/:id/profile)', () => {
  it('accepts the profile and the correction request id', async () => {
    const out = await parseBody(SetProfileBodyDto, { ...profile, requestId: 'req-1' });
    expect(JSON.parse(JSON.stringify(out))).toEqual({ ...profile, requestId: 'req-1' });
    await expect(parseBody(SetProfileBodyDto, profile)).resolves.toBeDefined();
  });

  it('accepts a campus on each cursus entry, as the client CursusEntry sends it', async () => {
    const withCampus = {
      ...profile,
      cursus: [
        { formation: 'ISMIN', promo: 2026, campus: 'gardanne' },
        { formation: 'ICM', promo: 2021, campus: 'saint-etienne' },
      ],
    };
    const out = await parseBody(SetProfileBodyDto, withCampus);
    expect(JSON.parse(JSON.stringify(out))).toEqual(withCampus);
    await expect(
      parseBody(SetProfileBodyDto, {
        ...profile,
        cursus: [{ formation: 'ISMIN', promo: 2026, campus: 'x'.repeat(257) }],
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a stray key, also inside a cursus entry', async () => {
    await expect(parseBody(SetProfileBodyDto, { ...profile, admin: true })).rejects.toBeInstanceOf(
      BadRequestException
    );
    await expect(
      parseBody(SetProfileBodyDto, {
        ...profile,
        cursus: [{ formation: 'ISMIN', promo: 2026, x: 1 }],
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('keeps 21 to 50 cursus entries for the handler typed refusal, and caps above', async () => {
    const entries = (n: number) =>
      Array.from({ length: n }, () => ({ formation: 'ISMIN', promo: 2026 }));
    await expect(
      parseBody(SetProfileBodyDto, { ...profile, cursus: entries(21) })
    ).resolves.toBeDefined();
    await expect(
      parseBody(SetProfileBodyDto, { ...profile, cursus: entries(51) })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(SetProfileBodyDto, { ...profile, posts: Array.from({ length: 21 }, () => 'EMSE') })
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
