import type {
  ChannelDto,
  ChannelMemberDto,
  WorkspaceDetailDto,
  WorkspaceDto,
} from '$lib/services/ChannelService';
import type { NicknameRecordsAnswer, StateRecordsAnswer } from '$lib/services/ChannelService';
import { DEMO_PEOPLE, DEMO_USER } from '../fixtures/people';
import { DEMO_NOW_MS, minutesAgo } from '../clock';
import { any, get, post } from '../registry';

const wid = 'd6000000-0000-4000-8000-000000000001';
const chan = (n: number, name: string): ChannelDto => ({
  id: `d6100000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  _id: `d6100000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  workspaceId: wid,
  name,
  visibility: 'public',
  viewerHasAccess: true,
  viewerCanWrite: true,
});

/** The one fictional community and its salons. */
const DEMO_WORKSPACE: WorkspaceDto = {
  _id: wid,
  id: wid,
  slug: 'promo-fictive',
  name: 'Promo Fictive 2029',
  createdBy: DEMO_USER.id,
  imageMediaId: null,
  viewerCanManage: false,
  viewerCanModerate: false,
  viewerCanManageChannels: false,
};
const DEMO_CHANNELS: ChannelDto[] = [
  chan(1, 'général'),
  chan(2, 'annonces'),
  chan(3, 'entraide-cours'),
];

const DETAIL: WorkspaceDetailDto = {
  workspace: DEMO_WORKSPACE,
  channels: DEMO_CHANNELS,
  members: DEMO_PEOPLE.map((p) => ({ userId: p.id, roleIds: [] })),
  roles: [],
};

get<WorkspaceDto[]>('/api/channels/workspaces/user/me', () => [DEMO_WORKSPACE]);
get<WorkspaceDetailDto>('/api/channels/workspaces/:id/detail', () => DETAIL);
get('/api/channels/unread-counts', () => ({ asOf: DEMO_NOW_MS, counts: {} }));
get<ChannelDto[]>('/api/channels/workspace/:id/user/me', () => DEMO_CHANNELS);
// The sealed state records (sealed-names): the demo community has none, and says the writer is off.
// WITHOUT this fixture every listing's read is an unhandled request, which the screenshot tool counts
// as a demo gap and fails every shot on.
get<StateRecordsAnswer>('/api/channels/workspace/:id/state-records', () => ({
  writerEnabled: false,
  records: [],
  plainRevs: { community: 0, roles: 0, salons: {} },
}));
// The sealed nickname records (sealed nicknames, N2): none, writer off, like the names' above.
get<NicknameRecordsAnswer>('/api/channels/workspaces/:id/nickname-records', () => ({
  writerEnabled: false,
  records: [],
  myPending: [],
}));
get('/api/channels/workspaces/key-group-versions', () => ({ items: [] }));
get('/api/channels/workspaces/:id/distribution-group', () => ({ groupId: null }));
get('/api/posts/birthdays/today', () => []);
any('/api/auth/sessions/current/device', () => ({ ok: true }));
get('/api/mls/notification-preferences', () => ({}));
get('/api/users/me/notepad-held', () => ({ held: false }));
post('/api/auth/logout', () => ({ ok: true }));
/** The roster of the one community, also the roster of each of its salons. */
const workspaceMembers = (): ChannelMemberDto[] =>
  DEMO_PEOPLE.map((p, i) => ({
    id: `d6200000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    userId: p.id,
    role: 'member',
    joinedAt: minutesAgo(60 * 24 * 30),
    online: false,
    onlineDevices: [],
  }));
get<ChannelMemberDto[]>('/api/channels/workspaces/:id/members', workspaceMembers);
get('/api/channels/:channelId/pins', () => [] as string[]);
get('/api/channels/:channelId/read-marks', () => ({}));
get('/api/channels/:channelId/messages', () => []);
get('/api/channels/workspaces/:id/nicknames', () => []);
get<ChannelMemberDto[]>('/api/channels/:channelId/members', () => workspaceMembers());

// The campus grid the app reads at boot (campuses and the formations attached to them). The demo
// answers the six production couples so every screen that lists a formation has data to show.
get('/api/public/campus-grid', () => ({
  campuses: [
    { slug: 'saint-etienne', label: 'Saint-Étienne' },
    { slug: 'gardanne', label: 'Gardanne' },
  ],
  formations: [
    { slug: 'ICM', label: 'ICM', campuses: ['saint-etienne'] },
    { slug: 'FISA', label: 'FISA', campuses: ['saint-etienne'] },
    { slug: 'PDIS', label: 'PDIS', campuses: ['saint-etienne'] },
    { slug: 'ISMIN', label: 'ISMIN', campuses: ['gardanne'] },
    { slug: 'Autre', label: 'Autre', campuses: ['saint-etienne', 'gardanne'] },
  ],
}));
