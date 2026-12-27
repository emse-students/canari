import type { AssociationCalendarEvent } from './entities/association-calendar-event.entity';
import { minute, staleEventFields } from './event-base-compare';

const ev = {
  title: ' Soiree ',
  description: 'Desc',
  startsAt: new Date('2027-01-10T18:00:30Z'),
  endsAt: null,
  kind: 'party' as AssociationCalendarEvent['kind'],
};

describe('staleEventFields', () => {
  it('reads seconds, trimming and null as unchanged', () => {
    expect(
      staleEventFields(ev, {
        title: 'Soiree',
        description: ' Desc ',
        startsAt: '2027-01-10T18:00:00Z',
        endsAt: null,
        kind: 'party',
      })
    ).toEqual([]);
  });

  it('names every field that moved', () => {
    expect(
      staleEventFields(ev, {
        title: 'Other',
        description: 'x',
        startsAt: '2027-01-10T19:00:00Z',
        endsAt: '2027-01-10T20:00:00Z',
        kind: 'talk',
      })
    ).toEqual(['title', 'description', 'startsAt', 'endsAt', 'kind']);
  });

  it('skips absent fields in an edit but compares title and start in a delete', () => {
    expect(staleEventFields(ev, {})).toEqual([]);
    expect(staleEventFields(ev, {}, true)).toEqual(['title', 'startsAt']);
  });

  it('minute is null for a missing or invalid value', () => {
    expect(minute(null)).toBeNull();
    expect(minute('nope')).toBeNull();
  });
});
