import type {
  Association,
  AssociationCalendarFeedEvent,
  BdeReach,
  PublishedMonthSheet,
} from '$lib/associations/api';
import { DEMO_ASSOCIATIONS } from '../fixtures/associations';
import { DEMO_EVENTS } from '../fixtures/events';
import { DEMO_POSTS } from '../fixtures/posts';
import { get } from '../registry';

get<PublishedMonthSheet[]>('/api/associations/calendar-months/published', () => []);
get<AssociationCalendarFeedEvent[]>('/api/associations/calendar/feed', ({ query }) => {
  const from = Date.parse(query.get('from') ?? '');
  const to = Date.parse(query.get('to') ?? '');
  return DEMO_EVENTS.filter((e) => {
    const t = Date.parse(e.startsAt);
    return (Number.isNaN(from) || t >= from) && (Number.isNaN(to) || t <= to);
  });
});
get<{ formation: string; campus: string }[]>('/api/associations/calendar/spaces', () => []);
get<BdeReach>('/api/associations/me/bde-reach', () => ({ validateEvents: [], manageAsso: [] }));
get<Association[]>('/api/associations', () => DEMO_ASSOCIATIONS);
get<Association | undefined>('/api/associations/slug/:slug', (_req, { slug }) =>
  DEMO_ASSOCIATIONS.find((a) => a.slug === slug)
);
get('/api/associations/slug/:slug/page', (_req, { slug }) => {
  const association = DEMO_ASSOCIATIONS.find((a) => a.slug === slug);
  if (!association) return undefined;
  return { association, members: [], products: [], partnerships: [], following: true };
});
get('/api/associations/:id/members', () => []);
get('/api/associations/:id/follow-status', () => ({ following: true }));
get('/api/posts/published-by', ({ query }) =>
  DEMO_POSTS.filter((p) => p.associationId === query.get('associationId'))
);
get('/api/associations/:id/products', () => []);
get('/api/associations/:id/partnerships', () => []);
get('/api/posts/me/bells/:kind/:targetId', () => ({ level: 'all' }));
get('/api/posts/me/bells', () => []);
