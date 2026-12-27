import { REVIEW_COHORT_ENV } from '../review-cohort';
import {
  associationVisibleToUserSql,
  associationVisibleToViewerSql,
  campusWideReaderCampus,
  liveVisibleToViewerSql,
  isStaffProfile,
  readerSpaces,
  type SpacePair,
} from './reader-spaces';

/** Every pair the migration seeds (D4 x D6). */
const SPACES: SpacePair[] = (['ICM', 'ISMIN', 'FISA', 'PDIS', 'Autre'] as const).flatMap(
  (formation) => (['saint-etienne', 'gardanne'] as const).map((campus) => ({ formation, campus }))
);

describe('readerSpaces', () => {
  it('is each cursus formation on the reader campus', () => {
    expect(
      readerSpaces(
        {
          campus: 'saint-etienne',
          cursus: [
            { formation: 'ICM', promo: 2022 },
            { formation: 'Autre', promo: 2025 },
          ],
        },
        SPACES
      )
    ).toEqual([
      { formation: 'ICM', campus: 'saint-etienne' },
      { formation: 'Autre', campus: 'saint-etienne' },
    ]);
  });

  it('never crosses to the other campus, whatever the formation', () => {
    expect(
      readerSpaces({ campus: 'gardanne', cursus: [{ formation: 'ICM', promo: 2022 }] }, SPACES)
    ).toEqual([{ formation: 'ICM', campus: 'gardanne' }]);
  });

  it.each([
    ['no campus', { campus: null, cursus: [{ formation: 'ICM', promo: 2022 }] }],
    ['no cursus (staff with a post only)', { campus: 'saint-etienne', cursus: [] }],
    ['a cursus that is not an array', { campus: 'saint-etienne', cursus: { formation: 'ICM' } }],
    ['a formation no space carries', { campus: 'saint-etienne', cursus: [{ formation: 'CMP' }] }],
  ])('is empty with %s', (_label, user) => {
    expect(readerSpaces(user, SPACES)).toEqual([]);
  });
});

describe('readerSpaces, several couples (D6 amended 2026-12-24)', () => {
  const GRID_SPACES: SpacePair[] = [
    { formation: 'ISMIN', campus: 'gardanne' },
    { formation: 'ICM', campus: 'saint-etienne' },
    { formation: 'Autre', campus: 'gardanne' },
    { formation: 'Autre', campus: 'saint-etienne' },
  ];

  it('is the set of the couples, on two campuses', () => {
    expect(
      readerSpaces(
        {
          campus: 'gardanne',
          cursus: [
            { formation: 'ISMIN', promo: 2024, campus: 'gardanne' },
            { formation: 'ICM', promo: 2026, campus: 'saint-etienne' },
          ],
        },
        GRID_SPACES
      )
    ).toEqual([
      { formation: 'ISMIN', campus: 'gardanne' },
      { formation: 'ICM', campus: 'saint-etienne' },
    ]);
  });

  it('an entry carrying its own campus ignores the account campus', () => {
    expect(
      readerSpaces(
        {
          campus: 'gardanne',
          cursus: [{ formation: 'ICM', promo: 2026, campus: 'saint-etienne' }],
        },
        GRID_SPACES
      )
    ).toEqual([{ formation: 'ICM', campus: 'saint-etienne' }]);
  });

  it('a legacy entry with no campus key takes the account campus (shim)', () => {
    expect(
      readerSpaces(
        { campus: 'gardanne', cursus: [{ formation: 'ISMIN', promo: 2024 }] },
        GRID_SPACES
      )
    ).toEqual([{ formation: 'ISMIN', campus: 'gardanne' }]);
  });

  it('an entry with campus null holds nothing, like the SQL twin (an ABSENT key is the only legacy shape)', () => {
    expect(
      readerSpaces(
        { campus: 'gardanne', cursus: [{ formation: 'ISMIN', promo: 2026, campus: null }] },
        GRID_SPACES
      )
    ).toEqual([]);
  });

  it('an outside-grid couple opens no space', () => {
    expect(
      readerSpaces(
        { campus: 'gardanne', cursus: [{ formation: 'ICM', promo: 2026, campus: 'gardanne' }] },
        GRID_SPACES
      )
    ).toEqual([]);
  });
});

describe('isStaffProfile (owner, 2026-11-24: staff is a post EMSE or ME, and nothing else)', () => {
  const saved = process.env[REVIEW_COHORT_ENV];
  afterEach(() => {
    if (saved === undefined) delete process.env[REVIEW_COHORT_ENV];
    else process.env[REVIEW_COHORT_ENV] = saved;
  });

  it.each([
    ['a post EMSE, no cursus', { campus: 'gardanne', cursus: [], posts: ['EMSE'] }, true],
    ['a post ME, no cursus', { campus: 'gardanne', cursus: [], posts: ['ME'] }, true],
    [
      'a cursus AND a post EMSE (student and staff at once)',
      { campus: 'gardanne', cursus: [{ formation: 'ICM', promo: 2021 }], posts: ['EMSE'] },
      true,
    ],
    [
      'a cursus AND a post ME',
      { campus: 'gardanne', cursus: [{ formation: 'ICM', promo: 2021 }], posts: ['ALUMNI', 'ME'] },
      true,
    ],
    ['ALUMNI only, no cursus', { campus: 'gardanne', cursus: [], posts: ['ALUMNI'] }, false],
    ['no cursus and no post', { campus: 'gardanne', cursus: [], posts: [] }, false],
    ['posts that are not an array', { campus: 'gardanne', cursus: [], posts: 'EMSE' }, false],
  ])('%s -> %s', (_label, user, expected) => {
    expect(isStaffProfile(user)).toBe(expected);
  });

  it('never counts a review account, whatever its posts', () => {
    process.env[REVIEW_COHORT_ENV] = 'reviewer';
    expect(
      isStaffProfile({ id: 'reviewer', campus: 'gardanne', cursus: [], posts: ['EMSE'] })
    ).toBe(false);
    expect(isStaffProfile({ id: 'other', campus: 'gardanne', cursus: [], posts: ['EMSE'] })).toBe(
      true
    );
  });
});

describe('campusWideReaderCampus', () => {
  it('is the campus of a STAFF reader (a post EMSE or ME)', () => {
    expect(campusWideReaderCampus({ campus: 'saint-etienne', cursus: [], posts: ['EMSE'] })).toBe(
      'saint-etienne'
    );
    expect(campusWideReaderCampus({ campus: 'gardanne', cursus: null, posts: ['ME'] })).toBe(
      'gardanne'
    );
  });
  it('is null without a staff post, without a campus, and for a review account', () => {
    expect(campusWideReaderCampus({ campus: 'gardanne', cursus: [], posts: [] })).toBeNull();
    expect(
      campusWideReaderCampus({ campus: 'gardanne', cursus: [], posts: ['ALUMNI'] })
    ).toBeNull();
    expect(campusWideReaderCampus({ campus: null, cursus: [], posts: ['EMSE'] })).toBeNull();
    const saved = process.env[REVIEW_COHORT_ENV];
    process.env[REVIEW_COHORT_ENV] = 'reviewer';
    try {
      expect(
        campusWideReaderCampus({ id: 'reviewer', campus: 'gardanne', cursus: [], posts: ['EMSE'] })
      ).toBeNull();
    } finally {
      if (saved === undefined) delete process.env[REVIEW_COHORT_ENV];
      else process.env[REVIEW_COHORT_ENV] = saved;
    }
  });
});

describe('the institution staff-by-campus door (owner, 2026-11-19)', () => {
  const DOOR = "isc_inst.type = 'institution'";

  it('is on the viewer read paths (directory, shop, partnerships, lives) and nowhere else', () => {
    expect(associationVisibleToViewerSql('a.id', '$1')).toContain(DOOR);
    expect(liveVisibleToViewerSql('l', '$1')).toContain(DOOR);
    // Who is notified and who is suggested an association must not widen.
    expect(associationVisibleToUserSql('a.id', 'u')).not.toContain(DOOR);
    expect(associationVisibleToUserSql('a.id', 'u', { readGrants: true })).not.toContain(DOOR);
  });
});
