import { setLocale } from '$lib/paraglide/runtime';

vi.mock('$lib/associations/api', async (orig) => {
  const actual = await orig<typeof import('$lib/associations/api')>();
  return { ...actual, getAssociation: vi.fn(), getCalendarEventById: vi.fn() };
});
vi.mock('$lib/bookings/api', () => ({ getSpace: vi.fn() }));
vi.mock('$lib/live/api', () => ({ listOpenLives: vi.fn() }));
vi.mock('$lib/minesweeper/api', () => ({
  fetchMinesweeperProfile: vi.fn(),
  fetchMinesweeperReplay: vi.fn(),
  formatDurationMs: () => '1:23.4',
}));
vi.mock('$lib/utils/users/displayName', async (orig) => {
  const actual = await orig<typeof import('$lib/utils/users/displayName')>();
  return {
    ...actual,
    resolveUserDisplayName: vi.fn(),
    getUserDisplayNameSync: (_id: string, fallback: string) => fallback,
  };
});
vi.mock('$lib/stores/user', async (orig) => {
  const actual = await orig<typeof import('$lib/stores/user')>();
  return { ...actual, fetchUserProfile: vi.fn() };
});

const assoApi = (await import('$lib/associations/api')) as unknown as {
  getAssociation: ReturnType<typeof vi.fn>;
  getCalendarEventById: ReturnType<typeof vi.fn>;
};
const bookingsApi = (await import('$lib/bookings/api')) as unknown as {
  getSpace: ReturnType<typeof vi.fn>;
};
const liveApi = (await import('$lib/live/api')) as unknown as {
  listOpenLives: ReturnType<typeof vi.fn>;
};
const mines = (await import('$lib/minesweeper/api')) as unknown as {
  fetchMinesweeperReplay: ReturnType<typeof vi.fn>;
};
const names = (await import('$lib/utils/users/displayName')) as unknown as {
  resolveUserDisplayName: ReturnType<typeof vi.fn>;
};
const users = (await import('$lib/stores/user')) as unknown as {
  fetchUserProfile: ReturnType<typeof vi.fn>;
  UserProfileFetchError: new (status: number) => Error;
};
const { ApiRefusalError } = await import('$lib/utils/apiRefusalError');
const { fetchCanariLinkPreview } = await import('./canariLinkPreview');

const ORIGIN = 'https://canari.emse.fr';
const ID = '00000000-0000-4000-8000-0000000000aa';
/** Every test reads its own address: the card cache is module-wide and must not leak between them. */
let n = 0;
const fresh = (path: string) =>
  `${ORIGIN}${path.replace('ID', `${ID.slice(0, -2)}${String(++n).padStart(2, '0')}`)}`;

describe('the cards of the entities a link can name', () => {
  beforeEach(() => {
    setLocale('fr', { reload: false });
    vi.clearAllMocks();
  });

  it('draws a minesweeper player with their name, their photo and the game', async () => {
    users.fetchUserProfile.mockResolvedValue({ firstName: 'Camille', lastName: 'D' });
    const card = await fetchCanariLinkPreview(fresh('/games/player/ID'));
    expect(card).toMatchObject({
      kind: 'game',
      title: 'Camille D',
      categoryLabel: 'Démineur',
      icon: 'gamepad',
    });
    expect(card?.avatarUserId).toBeTruthy();
  });

  it('draws the SAME page card, with no photo, for a refused, an absent and a nameless player', async () => {
    users.fetchUserProfile.mockRejectedValueOnce(new users.UserProfileFetchError(403));
    const refused = await fetchCanariLinkPreview(fresh('/games/player/ID'));
    users.fetchUserProfile.mockRejectedValueOnce(new users.UserProfileFetchError(404));
    const unknown = await fetchCanariLinkPreview(fresh('/games/player/ID'));
    users.fetchUserProfile.mockResolvedValueOnce({ firstName: '', lastName: null });
    const nameless = await fetchCanariLinkPreview(fresh('/games/player/ID'));
    expect(refused).toEqual(unknown);
    expect(refused).toEqual(nameless);
    expect(refused).toMatchObject({ kind: 'route', title: 'Démineur', icon: 'gamepad' });
    expect(refused?.imageUrl ?? null).toBeNull();
    expect(JSON.stringify(refused)).not.toContain('nconnu');
  });

  it('does not cache a player card as unreadable when the network failed: the next card asks again', async () => {
    users.fetchUserProfile.mockRejectedValueOnce(new TypeError('offline'));
    const href = fresh('/games/player/ID');
    expect(await fetchCanariLinkPreview(href)).toMatchObject({ kind: 'route' });
    users.fetchUserProfile.mockResolvedValueOnce({ firstName: 'Camille', lastName: 'D' });
    expect(await fetchCanariLinkPreview(href)).toMatchObject({ kind: 'game', title: 'Camille D' });
  });

  it('caches a player card that the server answered unreadable', async () => {
    users.fetchUserProfile.mockRejectedValueOnce(new users.UserProfileFetchError(404));
    const href = fresh('/games/player/ID');
    await fetchCanariLinkPreview(href);
    users.fetchUserProfile.mockResolvedValue({ firstName: 'Camille', lastName: 'D' });
    expect(await fetchCanariLinkPreview(href)).toMatchObject({ kind: 'route' });
    expect(users.fetchUserProfile).toHaveBeenCalledTimes(1);
  });

  it('draws a replay only when the viewer may read it', async () => {
    mines.fetchMinesweeperReplay.mockResolvedValueOnce({
      userId: 'u1',
      displayName: 'Alex',
      durationMs: 83400,
    });
    expect(await fetchCanariLinkPreview(fresh('/games/replay/ID'))).toMatchObject({
      kind: 'game',
      title: 'Alex',
      avatarUserId: 'u1',
    });
    mines.fetchMinesweeperReplay.mockRejectedValueOnce(
      new ApiRefusalError(403, null, 'admin only')
    );
    expect(await fetchCanariLinkPreview(fresh('/games/replay/ID'))).toMatchObject({
      kind: 'route',
      title: 'Démineur',
    });
  });

  it('draws an agenda event: title, date and association, and none for a masked owner', async () => {
    assoApi.getCalendarEventById.mockResolvedValueOnce({
      title: 'Maraude',
      startsAt: '2099-01-02T18:30:00.000Z',
      associationName: "Humani'Mines",
      associationLogoUrl: null,
    });
    const card = await fetchCanariLinkPreview(fresh('/calendar?event=ID'));
    expect(card).toMatchObject({ kind: 'event', title: 'Maraude', icon: 'calendar' });
    expect(card?.subtitle).toContain("Humani'Mines");
    assoApi.getCalendarEventById.mockResolvedValueOnce({
      title: 'Soirée',
      startsAt: '2099-01-02T18:30:00.000Z',
      associationName: '',
      associationLogoUrl: null,
    });
    const masked = await fetchCanariLinkPreview(fresh('/calendar?event=ID'));
    expect(masked?.subtitle).not.toContain('·');
  });

  it('draws the agenda page card for an event the server shows nobody, and remembers the answer', async () => {
    assoApi.getCalendarEventById.mockRejectedValue(
      new ApiRefusalError(404, null, 'Event not found')
    );
    const href = fresh('/calendar?event=ID');
    const card = await fetchCanariLinkPreview(href);
    expect(card).toMatchObject({ kind: 'route', title: 'Événements', icon: 'calendar' });
    await fetchCanariLinkPreview(href);
    expect(assoApi.getCalendarEventById).toHaveBeenCalledTimes(1);
  });

  it('asks once for a link drawn twice at the same moment, and once for the open lives of several', async () => {
    assoApi.getCalendarEventById.mockResolvedValue({
      title: 'Maraude',
      startsAt: '2099-01-02T18:30:00.000Z',
      associationName: 'A',
      associationLogoUrl: null,
    });
    const href = fresh('/calendar?event=ID');
    await Promise.all([fetchCanariLinkPreview(href), fetchCanariLinkPreview(href)]);
    expect(assoApi.getCalendarEventById).toHaveBeenCalledTimes(1);

    const a = fresh('/lives/ID');
    const b = fresh('/lives/ID');
    liveApi.listOpenLives.mockResolvedValue([]);
    await Promise.all([fetchCanariLinkPreview(a), fetchCanariLinkPreview(b)]);
    expect(liveApi.listOpenLives).toHaveBeenCalledTimes(1);
  });

  it('names a live from the open lives, and draws the page card for one that is not there', async () => {
    const liveId = `${ID.slice(0, -2)}77`;
    liveApi.listOpenLives.mockResolvedValue([
      { id: liveId, broadcasterId: 'u1', associationId: null, startedAt: 'x', title: 'Gala' },
    ]);
    names.resolveUserDisplayName.mockResolvedValue('Sam');
    expect(await fetchCanariLinkPreview(`${ORIGIN}/lives/${liveId}`)).toMatchObject({
      kind: 'live',
      title: 'Gala',
      subtitle: 'Sam',
      // No association logo: the thumbnail is the broadcaster's photo.
      avatarUserId: 'u1',
    });
    expect(await fetchCanariLinkPreview(fresh('/lives/ID'))).toMatchObject({
      kind: 'route',
      title: 'Directs',
      icon: 'radio',
    });
  });

  it('names a booking space, and falls to the page card when the read is refused', async () => {
    bookingsApi.getSpace.mockResolvedValueOnce({
      name: 'Salle B',
      description: null,
      associationId: null,
    });
    expect(await fetchCanariLinkPreview(fresh('/bookings/spaces/ID'))).toMatchObject({
      kind: 'space',
      title: 'Salle B',
    });
    bookingsApi.getSpace.mockRejectedValueOnce(new ApiRefusalError(404, null, 'space-not-found'));
    expect(await fetchCanariLinkPreview(fresh('/bookings/spaces/ID'))).toMatchObject({
      kind: 'route',
      title: 'Réservations',
    });
  });

  it('does not remember a transport failure: the next card asks again', async () => {
    assoApi.getCalendarEventById.mockRejectedValueOnce(new TypeError('offline'));
    const href = fresh('/calendar?event=ID');
    const first = await fetchCanariLinkPreview(href);
    expect(first).toMatchObject({ kind: 'route' });
    assoApi.getCalendarEventById.mockResolvedValueOnce({
      title: 'Maraude',
      startsAt: '2099-01-02T18:30:00.000Z',
      associationName: 'A',
      associationLogoUrl: null,
    });
    expect(await fetchCanariLinkPreview(href)).toMatchObject({ kind: 'event' });
  });
});
