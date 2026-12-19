import type {
  TestResult,
  TimetableAccount,
  TimetableEvent,
  TimetableLinkView,
} from '$lib/timetable/api';
import { dayAt } from '../clock';
import { any, get, post } from '../registry';

/**
 * The personal timetable on the demo: two FICTIONAL links (a school timetable and a sports one),
 * switched on, with a week of invented lessons around the frozen Monday 2026-12-14. Nothing here is
 * a real link or a real course; the answers are held in memory, so hiding a link or switching the
 * section off behaves for the length of the visit.
 */
const links: TimetableLinkView[] = [
  {
    id: 'd9000000-0000-4000-8000-000000000001',
    name: 'Emploi du temps',
    color: '#2f6fed',
    hidden: false,
    maskedUrl: 'https://portail.example.invalid/...',
  },
  {
    id: 'd9000000-0000-4000-8000-000000000002',
    name: 'Sport',
    color: '#1a7f5a',
    hidden: false,
    maskedUrl: 'https://sport.example.invalid/...',
  },
];
let enabled = true;

const account = (): TimetableAccount => ({ enabled, links: links.map((l) => ({ ...l })) });

/** A lesson `day` days from the demo Monday, `h1`-`h2` Paris time (winter: UTC+1). */
function lesson(
  uid: string,
  title: string,
  day: number,
  h1: number,
  h2: number,
  extra: Partial<TimetableEvent> = {}
): TimetableEvent {
  return {
    uid,
    occ: '',
    title,
    start: dayAt(day, h1 - 1),
    end: dayAt(day, h2 - 1),
    allDay: false,
    room: null,
    description: null,
    teacher: null,
    ...extra,
  };
}

const SCHOOL: TimetableEvent[] = [
  lesson('s1', 'Algebre lineaire', 0, 8, 10, { room: 'F-204', teacher: 'Anne Exemple' }),
  lesson('s2', 'Probabilites', 0, 10, 12, { room: 'F-110', description: 'Chapitre 4' }),
  lesson('s3', 'Anglais', 0, 14, 16, { room: 'B-012' }),
  lesson('s4', 'Programmation', 1, 8, 12, { room: 'Salle info 2', teacher: 'Paul Modele' }),
  lesson('s5', 'Thermodynamique', 1, 10, 12, { room: 'G-301' }),
  lesson('s6', 'Projet', 2, 9, 17, { room: 'Atelier' }),
  lesson('s7', 'Analyse', 3, 8, 10, { room: 'F-204' }),
  lesson('s8', 'Electronique', 3, 13, 17, { room: 'TP 3' }),
  lesson('s9', 'Gestion', 4, 9, 11, { room: 'B-020' }),
  {
    uid: 's10',
    occ: '',
    title: "Vacances de fin d'annee",
    start: '2026-12-21',
    end: '2027-01-04',
    allDay: true,
    room: null,
    description: null,
    teacher: null,
  },
];
const SPORT: TimetableEvent[] = [
  lesson('p1', 'Basket', 1, 18, 20, { room: 'Gymnase' }),
  lesson('p2', 'Natation', 3, 12, 13, { room: 'Piscine' }),
  lesson('p3', 'Course a pied', 5, 10, 11),
];

get<TimetableAccount>('/api/timetable/settings', () => account());
any<TimetableAccount>('/api/timetable/settings', (req) => {
  if (req.method === 'PUT') enabled = (req.body as { enabled?: boolean }).enabled === true;
  return account();
});
/** A fictional ICS file for a list of events: what the real server would relay. */
function toIcs(events: TimetableEvent[]): string {
  const stamp = (iso: string): string => iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//fiction//demo//EN'];
  for (const e of events) {
    const ref = e.uid;
    lines.push('BEGIN:VEVENT', `UID:${ref}@demo.invalid`);
    if (e.allDay) {
      lines.push(
        `DTSTART;VALUE=DATE:${e.start.replace(/-/g, '')}`,
        `DTEND;VALUE=DATE:${e.end.replace(/-/g, '')}`
      );
    } else {
      lines.push(`DTSTART:${stamp(e.start)}`, `DTEND:${stamp(e.end)}`);
    }
    lines.push(`SUMMARY:${e.title}`);
    if (e.room) lines.push(`LOCATION:${e.room}`);
    if (e.description) lines.push(`DESCRIPTION:${e.description}`);
    if (e.teacher) lines.push(`ORGANIZER;CN="${e.teacher}":mailto:nobody@demo.invalid`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR', '');
  return lines.join('\r\n');
}
get<{ links: { linkId: string; status: 'ok'; ics: string }[] }>('/api/timetable/feeds', () => ({
  links: [SCHOOL, SPORT].map((events, i) => ({
    linkId: links[i].id,
    status: 'ok' as const,
    ics: toIcs(events),
  })),
}));
post<TestResult>('/api/timetable/links/test', () => ({ status: 'ok', eventCount: 9 }));
any<TimetableAccount>('/api/timetable/links/:id', (req, params) => {
  const link = links.find((l) => l.id === params.id);
  if (link && req.method === 'PATCH') Object.assign(link, req.body as Partial<TimetableLinkView>);
  return account();
});
