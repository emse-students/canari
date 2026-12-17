import type { Form } from '$lib/forms/api';
import { minutesAgo } from '../clock';
import { get } from '../registry';

const at = minutesAgo;

/** Two fictional forms: a free sign-up sheet and a paid one, enough to fill the list. */
export const DEMO_FORMS: Form[] = [
  {
    id: 'd7000000-0000-4000-8000-000000000001',
    title: 'Inscription à la soirée d’intégration',
    description: 'Une soir\u00e9e fictive pour la promo fictive.',
    basePrice: 0,
    currency: 'EUR',
    items: [
      { id: 'q1', label: 'Ton pr\u00e9nom', required: true, type: 'text' },
      { id: 'q2', label: 'Tu viens avec quelqu’un ?', required: false, type: 'text' },
    ],
    createdAt: at(60 * 24 * 6),
    updatedAt: at(60 * 24 * 2),
    associationName: 'Bureau des Élèves Fictif',
    status: 'published',
    canRewrite: false,
    windowState: 'open',
    submissionCount: 12,
  },
  {
    id: 'd7000000-0000-4000-8000-000000000002',
    title: 'Sortie du Club Photo Exemple',
    description: 'Une sortie fictive, places limit\u00e9es.',
    basePrice: 500,
    currency: 'EUR',
    items: [{ id: 'q1', label: 'Ton nom', required: true, type: 'text' }],
    createdAt: at(60 * 24 * 4),
    updatedAt: at(60 * 24),
    associationName: 'Club Photo Exemple',
    status: 'published',
    canRewrite: false,
    windowState: 'open',
    submissionCount: 7,
    requiresPayment: true,
  },
];

get('/api/forms', () => DEMO_FORMS);
