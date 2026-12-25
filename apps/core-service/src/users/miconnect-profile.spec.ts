import { createHmac } from 'node:crypto';
import { Logger } from '@nestjs/common';
import {
  cursusViewsOf,
  parseProfileClaims as parseWithGrid,
  PROFILE_CURSUS_BEHIND,
  sameCursus,
} from './miconnect-profile';
import type { MiconnectClaims } from './miconnect-profile';
import { TEST_GRID } from './grid.fixture';

/** `parseProfileClaims` against the six-couple test grid. */
const parseProfileClaims = (claims: MiconnectClaims, who?: string, granted?: boolean) =>
  parseWithGrid(claims, TEST_GRID, who, granted);

describe('parseProfileClaims', () => {
  it('reads a student on a campus', () => {
    expect(
      parseProfileClaims({
        miconnect_uuid: 'u-1',
        campus: 'gardanne',
        cursus: [{ formation: 'ISMIN', promo: 2025 }],
        posts: [],
      })
    ).toEqual({
      miconnectUuid: 'u-1',
      campus: 'gardanne',
      cursus: [{ formation: 'ISMIN', promo: 2025, campus: 'gardanne' }],
      posts: [],
      alumniLinked: null,
    });
  });

  it('keeps each entry its own campus, and fills a missing one from the claim (D6 amended)', () => {
    const p = parseProfileClaims({
      campus: 'gardanne',
      cursus: [
        { formation: 'ICM', promo: 2021, campus: 'saint-etienne' },
        { formation: 'ISMIN', promo: 2024 },
      ],
    });
    expect(p.campus).toBe('gardanne');
    expect(p.cursus).toEqual([
      { formation: 'ICM', promo: 2021, campus: 'saint-etienne' },
      { formation: 'ISMIN', promo: 2024, campus: 'gardanne' },
    ]);
  });

  it('keeps a couple the grid does not attach, and accuses it: the account opens no space for it', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      // ISMIN exists, but it is not attached to saint-etienne (owner, 2026-12-24).
      const p = parseProfileClaims(
        { campus: 'saint-etienne', cursus: [{ formation: 'ISMIN', promo: 2023 }] },
        'abcd1234'
      );
      expect(p.cursus).toEqual([{ formation: 'ISMIN', promo: 2023, campus: 'saint-etienne' }]);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('[OUTSIDE_GRID] abcd1234: cursus couple ISMIN:saint-etienne')
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('reads cumulative cursus and posts, de-duplicating posts', () => {
    const p = parseProfileClaims({
      campus: 'saint-etienne',
      cursus: [{ formation: 'ICM', promo: 2020 }],
      posts: ['ALUMNI', 'ALUMNI', 'EMSE'],
    });
    expect(p.posts).toEqual(['ALUMNI', 'EMSE']);
  });

  it('turns an absent claim into the empty value, so a vanished claim clears', () => {
    expect(parseProfileClaims({})).toEqual({
      miconnectUuid: null,
      campus: null,
      cursus: [],
      posts: [],
      alumniLinked: null,
    });
  });

  it('drops malformed entries instead of guessing', () => {
    const p = parseProfileClaims({
      campus: 'paris',
      cursus: [{ formation: 'ICM', promo: '2024' }, { formation: '', promo: 2024 }, null],
      posts: ['BOSS'],
    });
    expect(p).toEqual({
      miconnectUuid: null,
      campus: null,
      cursus: [],
      posts: [],
      alumniLinked: null,
    });
  });

  it('keeps the CLASS of the school address, never the address, and absent as not offered', () => {
    const granted = (claims: object) => parseProfileClaims(claims, 'abcd1234', true);
    const profile = granted({ school_mail: 'jane.doe@etu.emse.fr' });
    expect(profile.mailClass).toBe('student');
    expect(JSON.stringify(profile)).not.toContain('jane.doe');
    expect(granted({ school_mail: 'john.roe@emse.fr' }).mailClass).toBe('staff');
    // Granted and no claim (an Alumni-created account): it can NEVER have one - distinct from NULL.
    expect(granted({}).mailClass).toBe('none');
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    for (const refused of ['x@example.org', 'a@b@etu.emse.fr', 'jane doe@etu.emse.fr']) {
      expect(granted({ school_mail: refused }).mailClass).toBe('none');
    }
    expect(warn.mock.calls.flat().join(' ')).not.toContain('example.org');
    warn.mockRestore();
  });

  describe('the keyed digest of the school address (D13)', () => {
    const key = 'k'.repeat(40);
    let saved: string | undefined;
    beforeEach(() => {
      saved = process.env.SCHOOL_MAIL_DIGEST_KEY;
      process.env.SCHOOL_MAIL_DIGEST_KEY = key;
    });
    afterEach(() => {
      if (saved === undefined) delete process.env.SCHOOL_MAIL_DIGEST_KEY;
      else process.env.SCHOOL_MAIL_DIGEST_KEY = saved;
    });
    const granted = (claims: object) => parseProfileClaims(claims, 'abcd1234', true);

    it('is the HMAC of the NORMALISED address, and the profile never holds the address', () => {
      const profile = granted({ school_mail: ' Jane.Doe@ETU.emse.fr ' });
      expect(profile.schoolMailDigest).toBe(
        createHmac('sha256', key).update('canari-school-mail-v1|jane.doe@etu.emse.fr').digest('hex')
      );
      expect(JSON.stringify(profile).toLowerCase()).not.toContain('jane.doe');
    });

    it('is cleared by a granted sign-in with no school address, and absent when not granted', () => {
      expect(granted({}).schoolMailDigest).toBeNull();
      expect(parseProfileClaims({ school_mail: 'jane.doe@etu.emse.fr' })).not.toHaveProperty(
        'schoolMailDigest'
      );
    });

    it('is ABSENT, never null, when this process has no key: a lost key clears nothing', () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      process.env.SCHOOL_MAIL_DIGEST_KEY = 'short';
      const profile = granted({ school_mail: 'jane.doe@etu.emse.fr' });
      expect(profile.mailClass).toBe('student');
      expect(profile).not.toHaveProperty('schoolMailDigest');
      warn.mockRestore();
    });
  });

  it('a sign-in NOT granted school_mail carries no class at all, so it cannot clear one', () => {
    // An older client does not ask for the scope: even a claim present is ignored.
    expect(parseProfileClaims({ school_mail: 'jane.doe@etu.emse.fr' })).not.toHaveProperty(
      'mailClass'
    );
    expect(parseProfileClaims({}, 'abcd1234', false)).not.toHaveProperty('mailClass');
  });

  it('reads alumni_linked as a boolean, and anything else as UNKNOWN (D44)', () => {
    expect(parseProfileClaims({ alumni_linked: true }).alumniLinked).toBe(true);
    expect(parseProfileClaims({ alumni_linked: false }).alumniLinked).toBe(false);
    // Absent is unknown, never "not linked": a provider without the claim shows no banner.
    expect(parseProfileClaims({}).alumniLinked).toBeNull();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      expect(parseProfileClaims({ alumni_linked: 'false' }).alumniLinked).toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('alumni_linked is not a boolean'));
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps a formation no space names, and says so: the person must never become staff', () => {
    // Staff is "a campus and an EMPTY cursus". Dropping the one entry of a student whose formation
    // Canari does not know would hand them the staff public and the whole campus agenda.
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const p = parseProfileClaims(
        { campus: 'saint-etienne', cursus: [{ formation: 'icm', promo: 2023 }] },
        'abcd1234'
      );
      expect(p.cursus).toEqual([{ formation: 'icm', promo: 2023, campus: 'saint-etienne' }]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('[UNKNOWN_FORMATION] abcd1234'));
      warn.mockClear();
      // A known formation is not said.
      parseProfileClaims({
        campus: 'saint-etienne',
        cursus: [{ formation: 'PDIS', promo: 2025 }],
      });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

/**
 * D32 ONLY EVER ADDS: the views a person is priced through are every well-formed cursus entry PLUS
 * the legacy `promo`/`formation` pair when no entry carries it - so somebody the WP3 backfill has not
 * reached is priced exactly as before (`legacy-compatibility.md`).
 */
describe('cursusViewsOf', () => {
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());
  const behind = () =>
    warn.mock.calls.filter(([line]) => String(line).startsWith(PROFILE_CURSUS_BEHIND));

  it('an empty cursus with a legacy pair is ONE view, the pair priced before D32', () => {
    expect(cursusViewsOf({ id: 'aaaaaaaa-1', cursus: [], promo: 2023, formation: 'ICM' })).toEqual([
      { promo: 2023, formation: 'ICM' },
    ]);
    expect(behind()).toHaveLength(1);
    expect(String(behind()[0][0])).toContain('user=aaaaaaaa ');
  });

  it('a promo-less entry is dropped and the legacy pair is the view', () => {
    expect(
      cursusViewsOf({
        id: 'bbbbbbbb-2',
        cursus: [{ formation: 'ICM' }],
        promo: 2024,
        formation: 'ICM',
      })
    ).toEqual([{ promo: 2024, formation: 'ICM' }]);
    expect(warn.mock.calls.some(([l]) => String(l).includes('malformed cursus entry'))).toBe(true);
    expect(behind()).toHaveLength(1);
  });

  it('a legacy pair equal to an entry adds no duplicate and logs nothing', () => {
    expect(
      cursusViewsOf({
        id: 'cccccccc-3',
        cursus: [
          { formation: 'ICM', promo: 2021 },
          { formation: 'ISMIN', promo: 2024 },
        ],
        promo: 2021,
        formation: 'ICM',
      })
    ).toEqual([
      { promo: 2021, formation: 'ICM' },
      { promo: 2024, formation: 'ISMIN' },
    ]);
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('nothing at all is no view (NO_CURSUS on the reading side), silently', () => {
    expect(cursusViewsOf({ id: 'dddddddd-4', cursus: [], promo: null, formation: null })).toEqual(
      []
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it('a cursus that is not a list is no entry, logged at ERROR', () => {
    expect(cursusViewsOf({ id: 'eeeeeeee-5', cursus: null, promo: null, formation: null })).toEqual(
      []
    );
    expect(cursusViewsOf({ id: 'eeeeeeee-6', cursus: { formation: 'ICM' } })).toEqual([]);
    expect(error).toHaveBeenCalledTimes(2);
  });

  it('a legacy pair the entries do not carry is ADDED after them', () => {
    expect(
      cursusViewsOf({
        id: 'ffffffff-7',
        cursus: [{ formation: 'ICM', promo: 2024 }],
        promo: 2022,
        formation: 'ISMIN',
      })
    ).toEqual([
      { promo: 2024, formation: 'ICM' },
      { promo: 2022, formation: 'ISMIN' },
    ]);
  });
});

describe('sameCursus (WP-D1b, a legacy entry carries no campus key)', () => {
  it('a stored entry with no campus key equals the incoming entry on the account campus: no change', () => {
    expect(
      sameCursus(
        [{ formation: 'ICM', promo: 2026 }],
        [{ formation: 'ICM', promo: 2026, campus: 'saint-etienne' }],
        'saint-etienne'
      )
    ).toBe(true);
  });

  it('a stored entry with no campus key differs when the incoming campus is another one', () => {
    expect(
      sameCursus(
        [{ formation: 'ICM', promo: 2026 }],
        [{ formation: 'ICM', promo: 2026, campus: 'gardanne' }],
        'saint-etienne'
      )
    ).toBe(false);
  });

  it('an entry carrying its own campus is compared on it, whatever the account campus', () => {
    expect(
      sameCursus(
        [{ formation: 'ICM', promo: 2026, campus: 'gardanne' }],
        [{ formation: 'ICM', promo: 2026, campus: 'saint-etienne' }],
        'gardanne'
      )
    ).toBe(false);
  });
});
