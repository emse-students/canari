import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
import { dayAt } from '../clock';
import { DEMO_ASSOCIATIONS } from './associations';
import { DEMO_USER } from './people';

const eid = (n: number): string => `d7000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function event(
  n: number,
  assoc: number,
  title: string,
  description: string,
  day: number,
  hour: number,
  hours = 2
): AssociationCalendarFeedEvent {
  const a = DEMO_ASSOCIATIONS[assoc];
  return {
    id: eid(n),
    associationId: a.id,
    title,
    description,
    startsAt: dayAt(day, hour),
    endsAt: dayAt(day, hour + hours),
    createdBy: DEMO_USER.id,
    createdAt: dayAt(-10, 9),
    kind: 'event',
    presentation: 'association',
    status: 'validated',
    validatedAt: dayAt(-9, 9),
    validatedBy: DEMO_USER.id,
    rejectedAt: null,
    rejectedBy: null,
    rejectionReason: null,
    linkedFormId: null,
    imageUrl: null,
    coOwners: [],
    associationName: a.name,
    associationSlug: a.slug,
    associationColor: a.color ?? null,
    associationLogoUrl: null,
  };
}

/** The fictional agenda around the demo's "today" (Monday 14 December 2026). */
export const DEMO_EVENTS: AssociationCalendarFeedEvent[] = [
  event(
    1,
    0,
    'Soirée de rentrée',
    'Jeux, musique et buffet dans la grande salle (fictive).',
    4,
    17,
    5
  ),
  event(2, 1, 'Sortie photo', 'Rendez-vous devant la gare imaginaire.', 6, 8),
  event(3, 2, 'Répétition de l’orchestre', 'Salle de musique fictive.', 3, 18),
  event(4, 0, 'Assemblée générale', 'Ouverte à toutes et tous.', 10, 12, 1),
  event(5, 1, 'Atelier tirage argentique', 'Matériel fourni, places limitées.', 12, 14, 3),
  event(6, 2, 'Concert de fin d’année', 'Entrée libre, amphi fictif.', 16, 19, 2),
];
