import type { PostEntity } from '$lib/posts/api';
import { minutesAgo } from '../clock';
import { DEMO_ASSOCIATIONS } from './associations';
import { DEMO_PEOPLE } from './people';

const pid = (n: number): string => `d2000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function post(
  n: number,
  ageMinutes: number,
  markdown: string,
  extra: Partial<PostEntity> = {}
): PostEntity {
  const at = minutesAgo(ageMinutes);
  return {
    id: pid(n),
    markdown,
    mentions: [],
    links: [],
    media: [],
    images: [],
    polls: [],
    reactions: {},
    comments: [],
    commentCount: 0,
    canParticipate: true,
    createdAt: at,
    publishedAt: at,
    updatedAt: at,
    ...extra,
  };
}

const bde = DEMO_ASSOCIATIONS[0];
const photo = DEMO_ASSOCIATIONS[1];
const orchestre = DEMO_ASSOCIATIONS[2];
const author = (i: number) => {
  const p = DEMO_PEOPLE[i];
  return {
    authorId: p.id,
    authorDisplayName: p.displayName,
    authorFirstName: p.firstName,
    authorLastName: p.lastName,
  };
};
const asAssociation = (a: (typeof DEMO_ASSOCIATIONS)[number]) => ({
  associationId: a.id,
  association: { id: a.id, name: a.name, slug: a.slug, logoUrl: null, type: a.type },
});

/** The home feed: association and personal posts, newest first. */
export const DEMO_POSTS: PostEntity[] = [
  post(
    1,
    35,
    '**Soirée de rentrée** ce vendredi dès 19 h dans la grande salle (fictive). Venez nombreux !\n\nAu programme : jeux, musique et buffet.',
    { ...asAssociation(bde), commentCount: 2, reactions: { [DEMO_PEOPLE[2].id]: 'like' } }
  ),
  post(2, 95, "Qui a retrouvé un chargeur USB-C dans la salle B12 ? Merci d'avance !", {
    ...author(1),
    commentCount: 1,
  }),
  post(
    3,
    190,
    'Sortie photo **dimanche matin** : on se retrouve devant la gare (imaginaire) à 9 h. Prenez vos appareils.',
    {
      ...asAssociation(photo),
      reactions: { [DEMO_PEOPLE[3].id]: 'like', [DEMO_PEOPLE[4].id]: 'like' },
    }
  ),
  post(
    4,
    420,
    "Répétition ouverte jeudi : on cherche des violons et un hautbois pour le concert de fin d'année.",
    {
      ...asAssociation(orchestre),
    }
  ),
  post(
    5,
    1500,
    'Première semaine terminée. Merci à toutes celles et ceux qui ont aidé à monter le stand !',
    {
      ...author(5),
      commentCount: 3,
    }
  ),
];
