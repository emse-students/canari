import type { Association } from '$lib/associations/api';
import type { UserProfile } from '$lib/stores/user';
import type { AvatarChoice } from '$lib/avatarChoice/api';
import { dayAt } from '../clock';
import { DEMO_ASSOCIATIONS } from '../fixtures/associations';
import { DEMO_PEOPLE } from '../fixtures/people';
import { get, post } from '../registry';
import { DEMO_PROFILE } from './session';

/** A fictional classmate's public profile. */
export function profileOf(id: string): UserProfile | null {
  if (id === DEMO_PROFILE.id) return DEMO_PROFILE;
  const p = DEMO_PEOPLE.find((x) => x.id === id);
  if (!p) return null;
  return {
    id: p.id,
    displayName: p.displayName,
    firstName: p.firstName,
    lastName: p.lastName,
    promo: 2028,
    formation: 'Cycle ingénieur (fictif)',
    avatarMediaId: null,
    bio: p.bio,
    createdAt: dayAt(-200, 8),
  };
}

get<{ users: UserProfile[]; deleted: string[] }>('/api/users/batch', ({ query }) => {
  const ids = (query.get('ids') ?? '').split(',').filter(Boolean);
  const users = ids.map(profileOf).filter((u): u is UserProfile => u !== null);
  return { users, deleted: [] };
});
get<UserProfile | undefined>('/api/users/:id', (_req, { id }) => profileOf(id) ?? undefined);
get<AvatarChoice>('/api/users/me/avatar-choice', () => ({ mode: 'none' }));
post<{ statuses: Record<string, never> }>('/api/posts/me/follow-statuses', () => ({
  statuses: {},
}));

/** The student is a member of the BDE and of the photo club. */
const MINE: Association[] = DEMO_ASSOCIATIONS.slice(0, 2).map((a, i) => ({
  ...a,
  role: i === 0 ? 'member' : 'member',
  permissions: 0,
  isAdmin: false,
}));
get<Association[]>('/api/associations/me/list', () => MINE);
get<Pick<Association, 'id' | 'name' | 'slug' | 'logoUrl'>[]>('/api/associations/me/following', () =>
  DEMO_ASSOCIATIONS.map(({ id, name, slug, logoUrl }) => ({ id, name, slug, logoUrl }))
);
get('/api/users/me/blocks', () => []);
// Everybody the demo shows is online except the last two people: a few green dots, a few grey.
post('/api/presence', (req) => {
  const users = (req.body as { users?: string[] } | null)?.users ?? [];
  const offline = new Set(DEMO_PEOPLE.slice(-2).map((p) => p.id));
  return Object.fromEntries(users.map((id) => [id, !offline.has(id)]));
});
