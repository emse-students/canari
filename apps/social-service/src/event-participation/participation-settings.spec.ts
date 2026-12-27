import type { EntityManager } from 'typeorm';
import { applyParticipationUpdate, rearmReminders } from './participation-settings';

/** A manager whose `query` answers the peak count and records every statement. */
function manager(peak: number) {
  const calls: string[] = [];
  const m = {
    query: jest.fn(async (sql: string) => {
      calls.push(sql);
      return sql.includes('max(c)') ? [{ n: peak }] : [];
    }),
  } as unknown as EntityManager;
  return { m, calls };
}

const ev = (over: Partial<Parameters<typeof applyParticipationUpdate>[1]> = {}) => ({
  id: '11111111-1111-4111-8111-111111111111',
  participationMode: 'none' as const,
  participantLimit: null,
  linkedFormId: null,
  ...over,
});

describe('applyParticipationUpdate', () => {
  it('leaves everything alone when the client sends neither field (an older client never resets it)', async () => {
    const { m, calls } = manager(0);
    const e = ev({ participationMode: 'simple', participantLimit: 20 });
    await applyParticipationUpdate(m, e, {}, 'organiser');
    expect(e).toMatchObject({ participationMode: 'simple', participantLimit: 20 });
    expect(calls).toEqual([]);
  });

  it('sets simple with a limit, and clears the limit when the mode leaves simple', async () => {
    const { m } = manager(0);
    const e = ev();
    await applyParticipationUpdate(
      m,
      e,
      { participationMode: 'simple', participantLimit: 8 },
      'organiser'
    );
    expect(e).toMatchObject({ participationMode: 'simple', participantLimit: 8 });
    await applyParticipationUpdate(
      m,
      e,
      { participationMode: 'none', participantLimit: 8 },
      'organiser'
    );
    expect(e).toMatchObject({ participationMode: 'none', participantLimit: null });
  });

  it('refuses leaving simple while people are registered (typed 409)', async () => {
    const { m } = manager(2);
    const e = ev({ participationMode: 'simple' });
    await expect(
      applyParticipationUpdate(m, e, { participationMode: 'none' }, 'organiser')
    ).rejects.toMatchObject({
      response: { code: 'EVENT_PARTICIPATION_MODE_HAS_PARTICIPANTS', statusCode: 409 },
    });
    expect(e.participationMode).toBe('simple');
  });

  it('refuses a limit below the busiest session', async () => {
    const { m } = manager(5);
    const e = ev({ participationMode: 'simple', participantLimit: 10 });
    await expect(
      applyParticipationUpdate(m, e, { participantLimit: 4 }, 'organiser')
    ).rejects.toMatchObject({
      response: { code: 'EVENT_PARTICIPATION_LIMIT_BELOW_COUNT' },
    });
  });

  it('refuses "Par formulaire" without a linked form, accepts it with one', async () => {
    const { m } = manager(0);
    await expect(
      applyParticipationUpdate(m, ev(), { participationMode: 'form' }, 'organiser')
    ).rejects.toMatchObject({
      response: { code: 'EVENT_PARTICIPATION_FORM_REQUIRED' },
    });
    const e = ev({ linkedFormId: 'f' });
    await applyParticipationUpdate(m, e, { participationMode: 'form' }, 'organiser');
    expect(e.participationMode).toBe('form');
  });

  it('discards the reminder-only rows of a form event when it becomes simple (they were never participants)', async () => {
    const { m, calls } = manager(0);
    await applyParticipationUpdate(
      m,
      ev({ participationMode: 'form', linkedFormId: 'f' }),
      { participationMode: 'simple' },
      'organiser'
    );
    expect(calls.some((s) => s.startsWith('DELETE FROM event_participants'))).toBe(true);
  });

  it('refuses a partner (only the organiser decides the registration)', async () => {
    const { m } = manager(0);
    await expect(
      applyParticipationUpdate(m, ev(), { participationMode: 'simple' }, 'partner')
    ).rejects.toMatchObject({
      status: 403,
    });
    // Resending what is stored is not a change, so a partner's text-only save is never refused.
    await expect(
      applyParticipationUpdate(m, ev(), { participationMode: 'none' }, 'partner')
    ).resolves.toBeUndefined();
  });
});

describe('rearmReminders', () => {
  it('clears the claim and restarts the delay for the single-event key only', async () => {
    const { m, calls } = manager(0);
    await rearmReminders(m, '11111111-1111-4111-8111-111111111111');
    expect(calls[0]).toContain(`"reminderSentAt" = NULL`);
    expect(calls[0]).toContain(`"occurrenceKey" = ''`);
  });
});
