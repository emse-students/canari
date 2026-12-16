import { describe, expect, it } from 'vitest';
import { DEFAULT_EXPORT_OPTIONS } from '$lib/utils/calendarExport';
import { SocialApiError, type AssociationCalendarFeedEvent } from '$lib/associations/api';
import { m } from '$lib/paraglide/messages';
import {
  dateOfMonthKey,
  eventsFingerprint,
  absorbedSheetsLabel,
  keyOfSpaces,
  monthSpacesLabel,
  monthKeyOf,
  monthWriteFailureText,
  photoSourceOf,
  publicationStaleness,
  sameSettings,
  settingsFingerprint,
  sheetSettingsOf,
} from './monthProject';

const event = (over: Partial<AssociationCalendarFeedEvent> = {}): AssociationCalendarFeedEvent =>
  ({
    id: 'e1',
    associationId: 'a1',
    title: 'Soiree',
    description: 'first text',
    startsAt: '2026-12-04T19:00:00.000Z',
    endsAt: null,
    kind: 'event',
    presentation: 'organiser',
    associationName: 'BDE',
    associationSlug: 'bde',
    associationColor: '#123456',
    associationLogoUrl: null,
    coOwners: [],
    ...over,
  }) as unknown as AssociationCalendarFeedEvent;

describe('month keys', () => {
  it('names a month by year and month, and reads it back as its first day', () => {
    expect(monthKeyOf(new Date(2026, 11, 31))).toBe('2026-12');
    expect(dateOfMonthKey('2026-12')?.getMonth()).toBe(11);
    expect(dateOfMonthKey('2026-13')).toBeNull();
  });
});

describe('sheetSettingsOf', () => {
  it('keeps every setting and leaves the photo out', () => {
    const s = sheetSettingsOf({ ...DEFAULT_EXPORT_OPTIONS, bgDataUrl: 'data:image/png;base64,AA' });
    expect(s).not.toHaveProperty('bgDataUrl');
    expect(Object.keys(s).sort()).toEqual(Object.keys(DEFAULT_EXPORT_OPTIONS).sort());
  });

  it('compares a colour without its case', () => {
    const a = sheetSettingsOf(DEFAULT_EXPORT_OPTIONS);
    expect(sameSettings(a, { ...a, accentColor: a.accentColor.toUpperCase() })).toBe(true);
    expect(sameSettings(a, { ...a, bgBlur: a.bgBlur + 1 })).toBe(false);
  });
});

describe('the fingerprints behind "the published sheet is older"', () => {
  const settings = sheetSettingsOf(DEFAULT_EXPORT_OPTIONS);

  it('are stable for the same input and 64 hex characters', async () => {
    const a = await settingsFingerprint(settings, 'photo');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await settingsFingerprint({ ...settings }, 'photo')).toBe(a);
  });

  it('change with the photo or a setting', async () => {
    const a = await settingsFingerprint(settings, 'photo');
    expect(await settingsFingerprint(settings, null)).not.toBe(a);
    expect(await settingsFingerprint({ ...settings, cellBgOpacity: 10 }, 'photo')).not.toBe(a);
  });

  it('ignore the order of the events and a field the sheet does not draw', async () => {
    const one = [event(), event({ id: 'e2', title: 'Gala' })];
    const a = await eventsFingerprint('2026-12', one);
    expect(await eventsFingerprint('2026-12', [...one].reverse())).toBe(a);
    expect(await eventsFingerprint('2026-12', [event({ description: 'edited' }), one[1]])).toBe(a);
  });

  it('change when a drawn field, an event or an organiser changes', async () => {
    const a = await eventsFingerprint('2026-12', [event()]);
    expect(await eventsFingerprint('2026-12', [event({ title: 'Autre' })])).not.toBe(a);
    expect(await eventsFingerprint('2026-12', [])).not.toBe(a);
    expect(await eventsFingerprint('2026-12', [event({ associationName: 'BDS' })])).not.toBe(a);
  });

  it('say which side is older', () => {
    const pub = { settingsFingerprint: 's', eventsFingerprint: 'e' };
    expect(publicationStaleness(pub, pub)).toEqual({ settings: false, events: false });
    expect(publicationStaleness(pub, { ...pub, eventsFingerprint: 'x' })).toEqual({
      settings: false,
      events: true,
    });
  });
});

describe('photoSourceOf', () => {
  it("keeps the month's own photo, drops it, or copies the pre-filled one", () => {
    expect(photoSourceOf({ mediaId: 'p', fromMonth: null })).toBe('current');
    expect(photoSourceOf({ mediaId: null, fromMonth: '2026-11' })).toBe('none');
    expect(photoSourceOf({ mediaId: 'p', fromMonth: '2026-11' })).toBe('2026-11');
  });
});

describe('keyOfSpaces', () => {
  it('is the same key for any order and any duplicate of one set', () => {
    expect(keyOfSpaces(['b', 'a', 'b'])).toBe('a,b');
    expect(keyOfSpaces(['a', 'b'])).toBe(keyOfSpaces(['b', 'a']));
    expect(keyOfSpaces(['a'])).not.toBe(keyOfSpaces(['a', 'b']));
    expect(keyOfSpaces([])).toBe('');
  });
});

describe('monthWriteFailureText', () => {
  it('words the multi-space refusal by its code and leaves the rest generic', () => {
    const refused = (code: string) => new SocialApiError('x', code, 409);
    expect(monthWriteFailureText(refused('CALENDAR_MONTH_SPACES_NOT_SAVED'), 'generic')).toBe(
      m.calendar_month_spaces_not_saved()
    );
    expect(monthWriteFailureText(refused('OTHER'), 'generic')).toBe('generic');
    expect(monthWriteFailureText(new Error('CALENDAR_MONTH_SPACES_NOT_SAVED'), 'generic')).toBe(
      'generic'
    );
  });
});

describe('absorbedSheetsLabel', () => {
  it('names each sheet by its spaces and marks the live ones', () => {
    const icm = { formation: 'ICM', campus: 'saint-etienne' };
    const fise = { formation: 'FISE', campus: 'gardanne' };
    expect(absorbedSheetsLabel([])).toBe('');
    expect(
      absorbedSheetsLabel([
        { spaces: [icm, fise], published: true },
        { spaces: [fise], published: false },
      ])
    ).toBe(
      `${monthSpacesLabel([icm, fise])} (${m.calendar_month_absorbs_live()}); ${monthSpacesLabel([fise])}`
    );
  });
});
