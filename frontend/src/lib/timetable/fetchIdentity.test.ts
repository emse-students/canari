import { describe, expect, it } from 'vitest';
import { contentId, readIdentity } from './fetchIdentity';
import { parseIcsEvents } from './icsParser';

const ics = (stamp: string, exportedOn: string, extra = '') =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:a@ade',
    `DTSTAMP:${stamp}`,
    'DTSTART:20261109T080000Z',
    'DTEND:20261109T100000Z',
    'SUMMARY:Maths',
    `DESCRIPTION:Exporté le ${exportedOn}`,
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:b@ade',
    `DTSTAMP:${stamp}`,
    'DTSTART:20261110T080000Z',
    'DTEND:20261110T100000Z',
    'SUMMARY:Physique',
    'END:VEVENT',
    extra,
    'END:VCALENDAR',
  ].join('\r\n');

const parse = (text: string) =>
  parseIcsEvents(text, {
    from: new Date('2026-10-01T00:00:00Z'),
    to: new Date('2027-01-01T00:00:00Z'),
  }).events;

describe('contentId', () => {
  it('is the same for the same text and differs when one character does', () => {
    const a = 'BEGIN:VCALENDAR\nEND:VCALENDAR';
    expect(contentId(a)).toBe(contentId(a));
    expect(contentId(a)).not.toBe(contentId(a.replace('BEGIN', 'BEGIN ')));
  });
});

describe('readIdentity - what a read says, not the bytes of the file', () => {
  it('is ONE identity for two fetches of the same lessons whose export stamps differ', () => {
    const one = parse(ics('20261201T100000Z', '01/12/2026 10:00'));
    const two = parse(ics('20261201T100100Z', '01/12/2026 10:01'));
    expect(one.length).toBe(2);
    expect(readIdentity(one)).toBe(readIdentity(two));
  });

  it('is another identity when a lesson is added, removed or moved', () => {
    const base = parse(ics('20261201T100000Z', 'x'));
    const removed = base.slice(0, 1);
    expect(readIdentity(removed)).not.toBe(readIdentity(base));
    const moved = base.map((e, i) => (i === 0 ? { ...e, start: '2026-11-09T09:00:00.000Z' } : e));
    expect(readIdentity(moved)).not.toBe(readIdentity(base));
  });

  it('does not depend on the order of the events', () => {
    const base = parse(ics('20261201T100000Z', 'x'));
    expect(readIdentity([...base].reverse())).toBe(readIdentity(base));
  });
});
