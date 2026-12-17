import type {
  ChannelDto,
  ChannelMemberDto,
  WorkspaceDetailDto,
  WorkspaceDto,
} from '$lib/services/ChannelService';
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
export const DEMO_WORKSPACE: WorkspaceDto = {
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
export const DEMO_CHANNELS: ChannelDto[] = [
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
get<WorkspaceDetailDto>('/api/channels/workspaces/by-slug/:slug', () => DETAIL);
get('/api/channels/unread-counts', () => ({ asOf: DEMO_NOW_MS, counts: {} }));
get<ChannelDto[]>('/api/channels/workspace/:id/user/me', () => DEMO_CHANNELS);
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
