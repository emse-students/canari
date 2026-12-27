import type { UserProfile } from '$lib/stores/user';
import { HELP_IDS } from '$lib/guidance/helpIds';
import { dayAt } from '../clock';
import { DEMO_USER } from '../fixtures/people';
import { demoAccessToken } from '../session';
import { get, post } from '../registry';
import { pinRoutePath } from '$lib/composables/session/pinServer';

/** The estate's `/api/version` answer: everything on that the demo has a screen for. */
export const DEMO_VERSION = {
  version: '1.11.1-alpha.1',
  minClientVersion: '0.0.0',
  maintenance: { enabled: false },
  calls: 'off',
  lives: 'off',
  liveReplays: 'off',
  mail: 'off',
  push: 'full',
  publishQueue: false,
  queuedWrites: false,
  presencePost: true,
};

/** The signed-in student's own profile. */
export const DEMO_PROFILE: UserProfile = {
  id: DEMO_USER.id,
  displayName: DEMO_USER.displayName,
  firstName: DEMO_USER.firstName,
  lastName: DEMO_USER.lastName,
  promo: 2029,
  formation: 'Cycle ingénieur (fictif)',
  avatarMediaId: null,
  bio: DEMO_USER.bio,
  createdAt: dayAt(-120, 8),
};

post('/api/auth/refresh', () => ({ access_token: demoAccessToken() }));
// A native socket asks a single-use ticket before it opens (socketTicket.ts); the demo's socket is
// silent and ignores the URL, but a request with no fixture is a demo gap that fails every shot.
post('/api/auth/socket-ticket', () => ({ ticket: 'demo-socket-ticket', expiresIn: 30 }));
get('/api/version', () => DEMO_VERSION);
get('/api/users/me', () => DEMO_PROFILE);
get('/api/users/me/help-seen', () => ({ seen: [...HELP_IDS], ageSeconds: {} }));
get('/api/users/me/announcement', () => ({ announcement: null }));
get('/api/users/avatar-presence', () => ({ withPhoto: [] }));
get(pinRoutePath('pin-status/:id'), () => ({ registered: true }));
get(pinRoutePath('pin-salt/:id'), () => ({ salt: 'ZGVtby1zYWx0LW5vdC1hLXNlY3JldA==' }));
post(pinRoutePath('pin-check'), () => ({ status: 'ok' }));
