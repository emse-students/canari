import { redactSliceReasons, type DecisionDb, type EventSlice } from './event-decisions';

/**
 * A REFUSAL REASON IS READ ONLY BY WHO THE REFORM PAGE (4.3) NAMES: the members of the organiser and
 * of an accepted partner, the validators of the governor that decided the slice, the platform admin.
 * The fake database answers the two membership statements the redaction runs.
 */

const EV = '00000000-0000-4000-8000-0000000ae001';
const BDE_A = '00000000-0000-4000-8000-0000000b0001';
const BDE_B = '00000000-0000-4000-8000-0000000b0002';

const slice = (governorId: string | null, reason: string | null): EventSlice => ({
  governorId,
  governorName: governorId === BDE_B ? 'BDE B' : 'BDE A',
  verdict: reason ? 'rejected' : 'validated',
  reason,
  decidedAt: null,
});

/** `partyOf`: events the viewer is a party member of; `heldGovernors`: associations they validate in. */
function fakeDb(partyOf: string[], heldGovernors: string[]): DecisionDb & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async query(sql: string) {
      calls.push(sql);
      if (sql.includes('association_calendar_event_co_owners'))
        return partyOf.map((id) => ({ id }));
      return heldGovernors.map((associationId) => ({ associationId }));
    },
  };
}

const input = () => new Map([[EV, [slice(BDE_A, null), slice(BDE_B, 'too late')]]]);
const reasonOfB = (m: Map<string, EventSlice[]>) =>
  m.get(EV)!.find((s) => s.governorId === BDE_B)!.reason;

describe('redactSliceReasons', () => {
  it('hides the reason of BDE B from a viewer who only governs BDE A, keeping name and verdict', async () => {
    const out = await redactSliceReasons(fakeDb([], [BDE_A]), input(), {
      userId: 'viewer-a',
      isGlobalAdmin: false,
    });
    const b = out.get(EV)!.find((s) => s.governorId === BDE_B)!;
    expect(b.reason).toBeNull();
    expect(b.verdict).toBe('rejected');
    expect(b.governorName).toBe('BDE B');
  });

  it('gives the reason to a member of the organiser or of an accepted partner', async () => {
    const out = await redactSliceReasons(fakeDb([EV], []), input(), {
      userId: 'organiser-member',
      isGlobalAdmin: false,
    });
    expect(reasonOfB(out)).toBe('too late');
  });

  it('gives the reason to a validator of the governor that decided the slice', async () => {
    const out = await redactSliceReasons(fakeDb([], [BDE_B]), input(), {
      userId: 'validator-b',
      isGlobalAdmin: false,
    });
    expect(reasonOfB(out)).toBe('too late');
  });

  it('gives every reason to the platform admin without asking the database', async () => {
    const db = fakeDb([], []);
    const out = await redactSliceReasons(db, input(), { userId: 'admin', isGlobalAdmin: true });
    expect(reasonOfB(out)).toBe('too late');
    expect(db.calls).toHaveLength(0);
  });

  it('hides every reason when there is no viewer', async () => {
    const out = await redactSliceReasons(fakeDb([EV], [BDE_B]), input(), undefined);
    expect(reasonOfB(out)).toBeNull();
  });
});
