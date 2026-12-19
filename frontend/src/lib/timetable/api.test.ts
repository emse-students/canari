import { beforeEach, describe, expect, it, vi } from 'vitest';

const socialRequest = vi.hoisted(() => vi.fn());
vi.mock('$lib/posts/api', () => ({ socialRequest }));
// A worker cannot run in this environment: the stand-in runs the SAME job function, in process.
vi.mock('./icsParseClient', async () => {
  const { runParseJob } = await import('./icsParseJob');
  return { parseOffThread: vi.fn(async (job) => runParseJob(job)) };
});

import { fetchTimetableEvents } from './api';

const from = new Date('2026-12-01T00:00:00Z');
const to = new Date('2027-01-01T00:00:00Z');
const ics = (...lines: string[]) =>
  ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', ...lines, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');

describe('fetchTimetableEvents - the server relays, this device parses', () => {
  beforeEach(() => vi.clearAllMocks());

  it('asks for the raw files and answers the events of the window per link', async () => {
    socialRequest.mockResolvedValue({
      links: [
        {
          linkId: 'a',
          status: 'ok',
          ics: ics(
            'UID:1',
            'DTSTART:20261214T080000Z',
            'DTEND:20261214T100000Z',
            'SUMMARY:Algebre'
          ),
        },
        { linkId: 'b', status: 'refused', ics: null },
      ],
    });
    const read = await fetchTimetableEvents(from, to);
    expect(socialRequest).toHaveBeenCalledWith('/api/timetable/feeds');
    expect(read.links[0]).toMatchObject({ linkId: 'a', status: 'ok', truncated: false });
    expect(read.links[0].events.map((e) => e.title)).toEqual(['Algebre']);
    expect(read.links[1]).toEqual({ linkId: 'b', status: 'refused', events: [], truncated: false });
  });

  it('a hostile file ends with its events cut and the link says so, the others still answer', async () => {
    const hostile = Array.from({ length: 3000 }, (_, i) =>
      ics(`UID:h${i}`, 'DTSTART:20260101T080000Z', 'RRULE:FREQ=DAILY;COUNT=100000')
    ).join('\r\n');
    socialRequest.mockResolvedValue({
      links: [
        { linkId: 'bad', status: 'ok', ics: hostile },
        {
          linkId: 'good',
          status: 'ok',
          ics: ics('UID:g', 'DTSTART:20261214T080000Z', 'SUMMARY:Ok'),
        },
      ],
    });
    const read = await fetchTimetableEvents(from, to);
    expect(read.links[0].truncated).toBe(true);
    expect(read.links[1].events).toHaveLength(1);
  });
});
