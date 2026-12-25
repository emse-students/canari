import { describe, expect, it } from 'vitest';
import {
  blankEventFormValues,
  eventFormValuesFrom,
  toCreatePayload,
  toUpdatePayload,
  validateEventForm,
  withCoOrganiserStates,
  loadCoOrganiserFields,
  loadRegistrationFields,
  registrationPayload,
  withdrawalCoOwnerIds,
  offersReach,
  reachBlocksSave,
  type EventFormValues,
} from './eventForm';
import { emptyReachDraft } from '$lib/posts/institutionReach';
import { blankRecurrenceDraft } from './recurrence';
import { toDatetimeLocalValue } from '$lib/utils/dates';

/**
 * WHAT A SURFACE MAY DECIDE IS A CAPABILITY, AND THE PAYLOAD IS WHERE IT BECOMES REAL.
 *
 * Four modals became one component. The risk that fusion introduces is not a missing input - that
 * is visible - it is a field the merged form HOLDS and sends from a surface that never offered it.
 * `linkedFormId: null` detaches a registration form; sending it from the global agenda, whose form
 * has no such input and therefore holds `''`, would silently clear a link the association's own
 * page had set. These cases pin that an unseen field is never written.
 */
const BASE: EventFormValues = {
  title: '  Gala  ',
  description: '  a night  ',
  start: '2026-10-06T18:00',
  end: '2026-10-06T23:00',
  kind: 'break',
  presentation: 'association',
  linkedFormId: 'form-1',
  coOwnerIds: ['asso-2'],
  coOwnersLoad: 'ready',
  coOwnerStates: [],
  targetAssociationId: 'asso-1',
  writeSide: 'organiser',
  reach: emptyReachDraft(),
  reachRequired: true,
  reachTouched: false,
  recurrence: blankRecurrenceDraft(),
  registrationMode: 'none',
  registrationLimit: '',
  registrationLoad: 'ready',
};

const SIDE_ORGANISER = () => Promise.resolve({ side: 'organiser' as const });

describe('validateEventForm', () => {
  it('asks for an association first, but only where one is chosen', () => {
    const noTarget = { ...BASE, targetAssociationId: '' };

    expect(validateEventForm(noTarget, { canTargetAnotherAssociation: true }).ok).toBe(false);
    // The association page files under itself; an empty target there is not a refusal.
    expect(validateEventForm(noTarget, {}).ok).toBe(true);
  });

  it('refuses an empty title and an empty start', () => {
    expect(validateEventForm({ ...BASE, title: '   ' }, {}).ok).toBe(false);
    expect(validateEventForm({ ...BASE, start: '' }, {}).ok).toBe(false);
  });

  it('accepts a complete form', () => {
    expect(validateEventForm(BASE, { canTargetAnotherAssociation: true }).ok).toBe(true);
  });
});

describe('toCreatePayload', () => {
  it('omits kind and linkedFormId for a surface that offers neither', () => {
    const payload = toCreatePayload(BASE, {});

    expect('kind' in payload).toBe(false);
    expect('linkedFormId' in payload).toBe(false);
  });

  it('carries them for a surface that does', () => {
    const payload = toCreatePayload(BASE, { canSetKind: true, canLinkForm: true });

    expect(payload.kind).toBe('break');
    expect(payload.linkedFormId).toBe('form-1');
  });

  it('trims, and sends no end when the field is blank', () => {
    const payload = toCreatePayload({ ...BASE, end: '   ' }, {});

    expect(payload.title).toBe('Gala');
    expect(payload.description).toBe('a night');
    expect(payload.endsAt).toBeUndefined();
    expect(payload.startsAt).toBe(new Date('2026-10-06T18:00').toISOString());
  });
});

describe('toUpdatePayload', () => {
  it('NEVER sends linkedFormId from a surface that cannot see it', () => {
    // The regression this whole file exists for: `null` here detaches a registration form.
    const payload = toUpdatePayload({ ...BASE, linkedFormId: '' }, {});

    expect('linkedFormId' in payload).toBe(false);
  });

  it('detaches when the owning surface clears the field', () => {
    const payload = toUpdatePayload({ ...BASE, linkedFormId: '' }, { canLinkForm: true });

    expect(payload.linkedFormId).toBeNull();
  });

  // The form link is the organiser's: a partner's save carries text only, even on a surface that
  // may link forms, or a partner saving a typo would resend (and the server would refuse) the link.
  it('sends the linked form for the organiser only', () => {
    const caps = { canLinkForm: true };
    expect(toUpdatePayload({ ...BASE, linkedFormId: 'f-1' }, caps).linkedFormId).toBe('f-1');
    for (const writeSide of ['partner', 'unknown'] as const) {
      expect(
        'linkedFormId' in toUpdatePayload({ ...BASE, linkedFormId: 'f-1', writeSide }, caps)
      ).toBe(false);
    }
  });

  it('leaves kind alone for a surface that cannot set it', () => {
    // Harmless today, since the server gates on the value CHANGING rather than being sent - but a
    // surface with no kind control resending one is a claim it has no business making.
    expect('kind' in toUpdatePayload(BASE, {})).toBe(false);
    expect(toUpdatePayload(BASE, { canSetKind: true }).kind).toBe('break');
  });

  // D39: the event's payload names only ACCEPTED co-organisers. Sending a list seeded from it
  // before the states arrive would withdraw every pending proposal the form never knew about.
  it('sends the co-organiser list only once its states were read', () => {
    expect(toUpdatePayload(BASE, {}).coOwnerIds).toEqual(['asso-2']);
    expect('coOwnerIds' in toUpdatePayload({ ...BASE, coOwnersLoad: 'loading' }, {})).toBe(false);
    expect('coOwnerIds' in toUpdatePayload({ ...BASE, coOwnersLoad: 'failed' }, {})).toBe(false);
  });

  // E2: the date and the partner list are the organiser's. For a partner, or a viewer whose side
  // never arrived, they are UNSENT, so the save is text and cannot be refused.
  it('sends the date and the partner list for the organiser only', () => {
    const organiser = toUpdatePayload(BASE, {});
    expect(organiser.startsAt).toBeDefined();
    expect(organiser.coOwnerIds).toEqual(['asso-2']);
    for (const writeSide of ['partner', 'unknown'] as const) {
      const payload = toUpdatePayload({ ...BASE, writeSide }, {});
      expect(payload.title).toBe('Gala');
      expect('startsAt' in payload).toBe(false);
      expect('endsAt' in payload).toBe(false);
      expect('coOwnerIds' in payload).toBe(false);
    }
  });
});

describe('withdrawalCoOwnerIds', () => {
  const st = (associationId: string, status: 'accepted' | 'pending' | 'refused') => ({
    associationId,
    name: associationId,
    slug: associationId,
    color: null,
    logoUrl: null,
    status,
    proposalId: null,
  });

  it('keeps the other partners, pending included, drops the refused and the viewer itself', () => {
    expect(
      withdrawalCoOwnerIds(
        [st('me', 'accepted'), st('a2', 'accepted'), st('a3', 'pending'), st('a4', 'refused')],
        'me'
      )
    ).toEqual(['a2', 'a3']);
  });
});

describe('withCoOrganiserStates', () => {
  const state = (associationId: string, status: 'accepted' | 'pending' | 'refused') => ({
    associationId,
    name: associationId,
    slug: associationId,
    color: null,
    logoUrl: null,
    status,
    proposalId: `p-${associationId}`,
  });

  it('names the accepted and pending ones, keeps the refused one shown but unsent, and unlocks', () => {
    const seeded = withCoOrganiserStates({ ...BASE, coOwnerIds: ['a1'], coOwnersLoad: 'loading' }, [
      state('a1', 'accepted'),
      state('a2', 'pending'),
      state('a3', 'refused'),
    ]);

    expect(seeded.coOwnerIds).toEqual(['a1', 'a2']);
    expect(seeded.coOwnerStates.map((s) => s.status)).toEqual(['accepted', 'pending', 'refused']);
    expect(seeded.coOwnersLoad).toBe('ready');
    expect(toUpdatePayload(seeded, {}).coOwnerIds).toEqual(['a1', 'a2']);
  });

  it('a failed read leaves the list unsent rather than guessed', async () => {
    const values = { ...BASE, coOwnersLoad: 'loading' as const };
    const fields = await loadCoOrganiserFields(
      values,
      () => Promise.reject(new Error('503')),
      SIDE_ORGANISER
    );
    expect(fields.coOwnersLoad).toBe('failed');
    expect(fields.writeSide).toBe('unknown');
    expect('coOwnerIds' in toUpdatePayload({ ...values, ...fields }, {})).toBe(false);
    const ok = await loadCoOrganiserFields(
      values,
      () => Promise.resolve([state('a2', 'pending')]),
      SIDE_ORGANISER
    );
    expect(ok).toMatchObject({ coOwnerIds: ['a2'], coOwnersLoad: 'ready', writeSide: 'organiser' });
  });

  it('a failed side read is a failed load: the side stays unknown, never guessed', async () => {
    const values = { ...BASE, coOwnersLoad: 'loading' as const, writeSide: 'unknown' as const };
    const fields = await loadCoOrganiserFields(
      values,
      () => Promise.resolve([state('a2', 'pending')]),
      () => Promise.reject(new Error('503'))
    );
    expect(fields).toMatchObject({ coOwnersLoad: 'failed', writeSide: 'unknown' });
  });

  it('carries the partner side the server named', async () => {
    const fields = await loadCoOrganiserFields(
      { ...BASE, coOwnersLoad: 'loading', writeSide: 'unknown' },
      () => Promise.resolve([]),
      () => Promise.resolve({ side: 'partner' })
    );
    expect(fields.writeSide).toBe('partner');
  });
});

describe('toDatetimeLocalValue', () => {
  it("renders an instant in the viewer's own zone, zero-padded", () => {
    // Both surfaces carried this, so both could have drifted. It is the viewer's LOCAL clock that
    // an input shows, which is why the expectation is built from the same Date rather than written
    // as a literal - a literal would assert the runner's timezone, which is not the rule.
    const d = new Date(2026, 8, 3, 7, 5);

    expect(toDatetimeLocalValue(d.toISOString())).toBe('2026-09-03T07:05');
  });
});

describe('blankEventFormValues', () => {
  it('opens on a whole hour with nothing else decided', () => {
    const v = blankEventFormValues();

    expect(v.start.endsWith(':00')).toBe(true);
    expect(v).toMatchObject({
      title: '',
      description: '',
      end: '',
      kind: 'event',
      linkedFormId: '',
      coOwnerIds: [],
      targetAssociationId: '',
    });
  });
});

describe('eventFormValuesFrom', () => {
  const EVENT = {
    associationId: 'asso-1',
    title: 'Gala',
    description: null,
    startsAt: new Date(2026, 9, 6, 18, 30).toISOString(),
    endsAt: null,
    kind: 'break' as const,
    linkedFormId: 'form-9',
    coOwners: [{ associationId: 'asso-2' }],
  };

  it('seeds EVERY field, including ones this surface will not render', () => {
    // A capability decides what is SHOWN and what is SENT. Neither is a reason to forget what the
    // event already holds: the agenda edits an event whose `kind` is `break` without offering the
    // control, and dropping the value here is how an unseen field comes back wrong.
    const v = eventFormValuesFrom(EVENT);

    expect(v).toMatchObject({
      title: 'Gala',
      description: '',
      start: '2026-10-06T18:30',
      end: '',
      kind: 'break',
      linkedFormId: 'form-9',
      coOwnerIds: ['asso-2'],
      // Not sendable until the states are read (D39).
      coOwnersLoad: 'loading',
      targetAssociationId: 'asso-1',
      // An existing event's side is the server's to say (E2).
      writeSide: 'unknown',
    });
  });

  it('names the owning association, which is what keeps it out of its own co-owner list', () => {
    expect(eventFormValuesFrom(EVENT).targetAssociationId).toBe('asso-1');
  });
});

/**
 * AN INSTITUTION'S EVENT CHOOSES ITS REACH (owner, 2026-11-13): no default, "Déposer" disabled until
 * the spaces and the public are chosen, an edit sends a reach only once the author touched it, and a
 * partner (or any non-institution) never sends one - the server refuses it there.
 */
describe('the reach of an institution event', () => {
  const SPACE = { formation: 'ICM', campus: 'SE' };
  const COMPLETE = { spaces: [SPACE], public: 'students' as const };
  const CAPS = { canSetReach: true };

  it('is offered only to an institution, from the organiser side', () => {
    expect(offersReach(BASE, CAPS)).toBe(true);
    expect(offersReach(BASE, {})).toBe(false);
    expect(offersReach({ ...BASE, writeSide: 'partner' }, CAPS)).toBe(false);
    expect(offersReach({ ...BASE, writeSide: 'unknown' }, CAPS)).toBe(false);
  });

  it('blocks the save until both the spaces and the public are chosen', () => {
    expect(reachBlocksSave(BASE, CAPS)).toBe(true);
    expect(reachBlocksSave({ ...BASE, reach: { spaces: [SPACE], public: null } }, CAPS)).toBe(true);
    expect(reachBlocksSave({ ...BASE, reach: { spaces: [], public: 'all' } }, CAPS)).toBe(true);
    expect(reachBlocksSave({ ...BASE, reach: COMPLETE }, CAPS)).toBe(false);
    expect(validateEventForm(BASE, CAPS).ok).toBe(false);
    expect(validateEventForm({ ...BASE, reach: COMPLETE }, CAPS).ok).toBe(true);
  });

  it('never blocks a legacy event filed before the reach existed, nor a non-institution', () => {
    expect(reachBlocksSave({ ...BASE, reachRequired: false }, CAPS)).toBe(false);
    expect(reachBlocksSave(BASE, {})).toBe(false);
  });

  it('a new event carries the reach, as plain data; nothing when not offered', () => {
    expect(toCreatePayload({ ...BASE, reach: COMPLETE }, CAPS)).toMatchObject({ reach: COMPLETE });
    expect(toCreatePayload({ ...BASE, reach: COMPLETE }, {})).not.toHaveProperty('reach');
  });

  it('an edit sends the reach only once touched, and never from the partner side', () => {
    const edited = { ...BASE, reach: COMPLETE, reachRequired: true };

    expect(toUpdatePayload(edited, CAPS)).not.toHaveProperty('reach');
    expect(toUpdatePayload({ ...edited, reachTouched: true }, CAPS)).toMatchObject({
      reach: COMPLETE,
    });
    expect(
      toUpdatePayload({ ...edited, reachTouched: true, writeSide: 'partner' }, CAPS)
    ).not.toHaveProperty('reach');
  });

  it('seeds a new event empty and required, an existing one from its served reach', () => {
    const blank = blankEventFormValues();
    expect(blank.reach).toEqual({ spaces: [], public: null });
    expect(blank.reachRequired).toBe(true);

    const legacy = eventFormValuesFrom({
      associationId: 'asso-1',
      title: 'Gala',
      description: null,
      startsAt: new Date(2026, 9, 6, 18, 30).toISOString(),
      endsAt: null,
      kind: 'event',
      linkedFormId: null,
      reach: null,
    });
    expect(legacy.reachRequired).toBe(false);

    const reached = eventFormValuesFrom({
      associationId: 'asso-1',
      title: 'Gala',
      description: null,
      startsAt: new Date(2026, 9, 6, 18, 30).toISOString(),
      endsAt: null,
      kind: 'event',
      linkedFormId: null,
      reach: COMPLETE,
    });
    expect(reached.reach).toEqual(COMPLETE);
    expect(reached.reachRequired).toBe(true);
    expect(reached.reachTouched).toBe(false);
  });
});

describe('the organiser\'s "Inscription" (owner, 2026-12-24)', () => {
  const simple = { ...BASE, registrationMode: 'simple' as const, registrationLimit: '25' };

  it('a new event carries the mode and the limit only when a registration is chosen', () => {
    expect(toCreatePayload(BASE, {})).not.toHaveProperty('participationMode');
    expect(toCreatePayload(simple, {})).toMatchObject({
      participationMode: 'simple',
      participantLimit: 25,
    });
    expect(toCreatePayload({ ...simple, registrationLimit: '' }, {})).toMatchObject({
      participationMode: 'simple',
      participantLimit: null,
    });
    // "Par formulaire" has no limit of its own: the form's is the event's.
    const viaForm = toCreatePayload(
      { ...BASE, registrationMode: 'form', registrationLimit: '9' },
      {}
    );
    expect(viaForm).toMatchObject({ participationMode: 'form' });
    expect(viaForm).not.toHaveProperty('participantLimit');
  });

  it('an edit sends it only from the organiser side AND once the current setting was read', () => {
    expect(toUpdatePayload(simple, {})).toMatchObject({
      participationMode: 'simple',
      participantLimit: 25,
    });
    // An older client, a partner, a setting that never loaded: the field is ABSENT, never a reset.
    for (const values of [
      { ...simple, writeSide: 'partner' as const },
      { ...simple, writeSide: 'unknown' as const },
      { ...simple, registrationLoad: 'loading' as const },
      { ...simple, registrationLoad: 'failed' as const },
    ]) {
      const payload = toUpdatePayload(values, {});
      expect(payload).not.toHaveProperty('participationMode');
      expect(payload).not.toHaveProperty('participantLimit');
    }
  });

  it('switching to none IS sent from an edit (a deliberate choice), without a limit', () => {
    const payload = toUpdatePayload(
      { ...BASE, registrationMode: 'none', registrationLimit: '5' },
      {}
    );
    expect(payload).toMatchObject({ participationMode: 'none' });
    expect(payload).not.toHaveProperty('participantLimit');
  });

  it('a neutral event takes no registration', () => {
    const neutral = { ...simple, presentation: 'neutral' as const };
    const caps = { canSetPresentation: true };
    expect(toCreatePayload(neutral, caps)).not.toHaveProperty('participationMode');
    expect(toUpdatePayload(neutral, caps)).not.toHaveProperty('participationMode');
  });

  it('an edit opens with the setting UNREAD, and loads it from the participation state', async () => {
    expect(
      eventFormValuesFrom({
        associationId: 'a',
        title: 't',
        description: null,
        startsAt: '2026-10-06T18:00:00Z',
        endsAt: null,
      }).registrationLoad
    ).toBe('loading');
    await expect(
      loadRegistrationFields(async () => ({ mode: 'simple', limit: 12 }))
    ).resolves.toEqual({
      registrationMode: 'simple',
      registrationLimit: '12',
      registrationLoad: 'ready',
    });
    await expect(
      loadRegistrationFields(async () => {
        throw new Error('offline');
      })
    ).resolves.toMatchObject({ registrationLoad: 'failed' });
  });

  it('a lost read of the setting does not lose the co-organisers, and stays unsent', async () => {
    const fields = await loadCoOrganiserFields(
      BASE,
      async () => [],
      SIDE_ORGANISER,
      async () => {
        throw new Error('offline');
      }
    );
    expect(fields.registrationLoad).toBe('failed');
    expect(fields.coOwnersLoad).toBe('ready');
    expect(registrationPayload({ ...BASE, ...fields }, false)).toEqual({});
  });
});
