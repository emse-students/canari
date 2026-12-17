/**
 * The fictional people of the demo. Every name is invented and obviously so (the surname of each is
 * `Fictif` or `Exemple`), every id is a fixed `d0000000-...` UUID, and no address is real.
 */
export interface DemoPerson {
  id: string;
  displayName: string;
  firstName: string;
  lastName: string;
  bio: string;
}

const id = (n: number): string => `d0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const DEMO_USER: DemoPerson = {
  id: id(1),
  displayName: 'Camille Fictif',
  firstName: 'Camille',
  lastName: 'Fictif',
  bio: 'Étudiante fictive en première année, uniquement pour la démonstration.',
};

export const DEMO_PEOPLE: DemoPerson[] = [
  DEMO_USER,
  ...(
    [
      ['Alex', 'Exemple'],
      ['Sasha', 'Fictif'],
      ['Noa', 'Exemple'],
      ['Louison', 'Fictif'],
      ['Maya', 'Exemple'],
      ['Ilan', 'Fictif'],
      ['Jade', 'Exemple'],
    ] as const
  ).map(([firstName, lastName], i) => ({
    id: id(i + 2),
    displayName: `${firstName} ${lastName}`,
    firstName,
    lastName,
    bio: 'Personne fictive, uniquement pour la démonstration.',
  })),
];
