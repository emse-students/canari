import type { Association } from '$lib/associations/api';
import { DEMO_USER } from './people';

const aid = (n: number): string => `d1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const base = {
  bioMarkdown: null,
  logoUrl: null,
  lydiaOnboardingComplete: false,
  isBDE: false,
  documentQuotaBytes: 0,
  createdBy: DEMO_USER.id,
  type: 'association' as const,
  archived: false,
  createdAt: '2026-06-01T08:00:00.000Z',
  updatedAt: '2026-06-01T08:00:00.000Z',
};

/** The fictional associations of the demo (`Fictive` or `Exemple` in the name, never a real club). */
export const DEMO_ASSOCIATIONS: Association[] = [
  {
    ...base,
    id: aid(1),
    name: 'Bureau des Élèves Fictif',
    slug: 'bde-fictif',
    description: 'Le bureau des élèves, pour la démonstration.',
    isBDE: true,
    memberCount: 42,
    color: '#f5b301',
  },
  {
    ...base,
    id: aid(2),
    name: 'Club Photo Exemple',
    slug: 'club-photo-exemple',
    description: 'Sorties et ateliers photo, club imaginaire.',
    memberCount: 18,
    color: '#2f6fed',
  },
  {
    ...base,
    id: aid(3),
    name: 'Orchestre Fictif',
    slug: 'orchestre-fictif',
    description: 'Répétitions du jeudi soir, dans un amphi imaginaire.',
    memberCount: 27,
    color: '#c2410c',
  },
];
