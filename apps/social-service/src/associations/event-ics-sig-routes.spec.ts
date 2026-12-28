import { AssociationsController } from './associations.controller';
import type { AssociationsService } from './associations.service';
import { signEventIcs } from './agenda-signature';
import { FormsController } from '../forms/forms.controller';
import { PostsController } from '../posts/posts.controller';
import { testGridService } from '../grid/grid.fixture';

/**
 * EVERY ROUTE THAT SERVES A VALIDATED EVENT SERVES ITS `icsSig` (2026-11-02): the client builds the
 * "add to my calendar" link from it and builds none without it, so a route that forgets the wrap
 * silently loses the link for every event it opens. One case per route that answers events -
 * the aggregated feed, one association's events, a post's linked event and a form's - each with the
 * service mocked, so removing `withEventIcsSig` / `withOneEventIcsSig` from any of them fails here.
 */
describe('the routes that serve an event serve its .ics signature', () => {
  const KEY = 'agenda-test-key-0123456789abcdef0123456789';
  const previousKey = process.env.AGENDA_SIGNING_KEY;
  beforeAll(() => {
    process.env.AGENDA_SIGNING_KEY = KEY;
  });
  afterAll(() => {
    if (previousKey === undefined) delete process.env.AGENDA_SIGNING_KEY;
    else process.env.AGENDA_SIGNING_KEY = previousKey;
  });

  const POST = '00000000-0000-4000-8000-000000000001';
  const FORM = '00000000-0000-4000-8000-000000000002';
  const validated = { id: 'ev-validated', status: 'validated', title: 'Soiree' };
  const pending = { id: 'ev-pending', status: 'pending', title: 'Projet' };

  function associationsController(service: Record<string, jest.Mock>) {
    return new AssociationsController(
      service as unknown as AssociationsService,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      testGridService()
    );
  }

  it('GET /calendar/feed', async () => {
    const controller = associationsController({
      listAggregatedCalendarFeed: jest.fn(() => Promise.resolve([validated, pending])),
    });
    const rows = (await controller.aggregatedCalendarFeed(
      undefined,
      undefined,
      undefined,
      undefined,
      'reader'
    )) as Array<{ id: string; icsSig?: string }>;
    expect(rows[0].icsSig).toBe(signEventIcs('ev-validated'));
    expect(rows[1].icsSig).toBeUndefined();
  });

  it('GET /calendar/events/:eventId serves one event as the agenda would, 404 otherwise', async () => {
    const find = jest.fn(() => Promise.resolve(validated));
    const controller = associationsController({
      findCalendarEventForViewer: find,
      canViewPendingCalendarEvents: jest.fn(() => Promise.resolve(false)),
      isUserBdeAdmin: jest.fn(() => Promise.resolve(false)),
    });
    const row = (await controller.calendarEventById(POST, 'reader')) as { icsSig?: string };
    expect(row.icsSig).toBe(signEventIcs('ev-validated'));
    expect(find).toHaveBeenCalledWith(
      POST,
      { includePending: false, viewer: { userId: 'reader', isGlobalAdmin: false } },
      undefined
    );
    // A notification names its session of a series: the key is passed through untouched.
    await controller.calendarEventById(POST, 'reader', undefined, ' t1793030400000 ');
    expect(find).toHaveBeenLastCalledWith(POST, expect.anything(), 't1793030400000');
    find.mockResolvedValueOnce(null as never);
    await expect(controller.calendarEventById(POST, 'reader')).rejects.toThrow('Event not found');
  });

  it('GET /associations/:id/events', async () => {
    const controller = associationsController({
      listCalendarEvents: jest.fn(() => Promise.resolve([validated, pending])),
    });
    const rows = (await controller.listCalendarEvents(
      'asso',
      undefined,
      undefined,
      undefined,
      undefined,
      'reader'
    )) as Array<{ id: string; icsSig?: string }>;
    expect(rows[0].icsSig).toBe(signEventIcs('ev-validated'));
    expect(rows[1].icsSig).toBeUndefined();
  });

  it('GET /posts/:postId/calendar-link', async () => {
    const controller = new PostsController(
      { assertVisible: jest.fn(() => Promise.resolve()) } as never,
      {} as never,
      {} as never,
      { findCalendarEventByLinkedPost: jest.fn(() => Promise.resolve(validated)) } as never,
      {} as never
    );
    const { linkedEvent } = await controller.getPostCalendarLink(POST, 'reader');
    expect(linkedEvent?.icsSig).toBe(signEventIcs('ev-validated'));
  });

  it('GET /forms/:id/calendar-link, for a reader the event reaches', async () => {
    const findCalendarEventByLinkedForm = jest.fn(() => Promise.resolve(validated));
    const controller = new FormsController(
      { mayRead: () => Promise.resolve(true) } as never,
      { findCalendarEventByLinkedForm } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    const { linkedEvent } = await controller.getFormCalendarLink(FORM, 'reader');
    expect(linkedEvent?.icsSig).toBe(signEventIcs('ev-validated'));
    // The audience is the service's to apply, so the controller hands it the reader.
    expect(findCalendarEventByLinkedForm).toHaveBeenCalledWith(FORM, {
      userId: 'reader',
      isGlobalAdmin: false,
    });
  });

  it('GET /forms/:id/calendar-link answers null for a reader outside the audience', async () => {
    const controller = new FormsController(
      { mayRead: () => Promise.resolve(true) } as never,
      { findCalendarEventByLinkedForm: jest.fn(() => Promise.resolve(null)) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    await expect(controller.getFormCalendarLink(FORM, 'outsider')).resolves.toEqual({
      linkedEvent: null,
    });
  });

  // A form the reader may not read (a draft, one of an archived association) answers what an absent
  // one answers, and its event is never looked up: the form read decides first.
  it('GET /forms/:id/calendar-link answers null for a form the reader may not read', async () => {
    const findCalendarEventByLinkedForm = jest.fn(() => Promise.resolve(validated));
    const controller = new FormsController(
      { mayRead: () => Promise.resolve(false) } as never,
      { findCalendarEventByLinkedForm } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    await expect(controller.getFormCalendarLink(FORM, 'reader')).resolves.toEqual({
      linkedEvent: null,
    });
    expect(findCalendarEventByLinkedForm).not.toHaveBeenCalled();
  });
});
