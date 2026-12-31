import { ConflictException, GoneException } from '@nestjs/common';
import { claimEventId, eventClientIdVerdict } from './event-client-id';

const live = { associationId: 'a1', userId: 'alice', deletedAt: null };
const row = { status: 'pending' };

describe('eventClientIdVerdict - a resend of an owed event create is one event', () => {
  it('creates when the id was free and no event holds it', () => {
    expect(eventClientIdVerdict({ claim: null, event: null }, 'a1', 'alice')).toBe('create');
  });

  it("replays the writer's own live claim on the same association", () => {
    expect(eventClientIdVerdict({ claim: live, event: row }, 'a1', 'alice')).toBe('replay');
  });

  it('refuses (409) a claim of another association, even the same writer', () => {
    expect(() =>
      eventClientIdVerdict({ claim: { ...live, associationId: 'a2' }, event: row }, 'a1', 'alice')
    ).toThrow(ConflictException);
  });

  it('refuses (409) a claim of another writer, and one whose writer was erased', () => {
    expect(() => eventClientIdVerdict({ claim: live, event: row }, 'a1', 'bob')).toThrow(
      ConflictException
    );
    expect(() =>
      eventClientIdVerdict({ claim: { ...live, userId: null }, event: row }, 'a1', 'x')
    ).toThrow(ConflictException);
  });

  it('refuses (410) a tombstoned claim: a deleted event never comes back from a late replay', () => {
    const deleted = { ...live, deletedAt: new Date() };
    expect(() => eventClientIdVerdict({ claim: deleted, event: null }, 'a1', 'alice')).toThrow(
      GoneException
    );
  });

  it('refuses (410) a live claim whose row is gone, and a rejected event', () => {
    expect(() => eventClientIdVerdict({ claim: live, event: null }, 'a1', 'alice')).toThrow(
      GoneException
    );
    expect(() =>
      eventClientIdVerdict({ claim: live, event: { status: 'rejected' } }, 'a1', 'alice')
    ).toThrow(GoneException);
  });

  it('refuses (409) a free id an unclaimed event already holds', () => {
    expect(() => eventClientIdVerdict({ claim: null, event: row }, 'a1', 'alice')).toThrow(
      ConflictException
    );
  });
});

describe('claimEventId', () => {
  it('returns null when the id was free', async () => {
    const query = jest.fn().mockResolvedValueOnce([{ id: 'e1' }]);
    expect(await claimEventId({ query }, 'e1', 'a1', 'alice')).toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('returns the claim already there', async () => {
    const query = jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([live]);
    expect(await claimEventId({ query }, 'e1', 'a1', 'alice')).toEqual(live);
  });

  it('a claim gone between the two statements reads as taken, never free', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const claim = await claimEventId({ query }, 'e1', 'a1', 'alice');
    expect(() => eventClientIdVerdict({ claim, event: null }, 'a1', 'alice')).toThrow(
      ConflictException
    );
  });
});
