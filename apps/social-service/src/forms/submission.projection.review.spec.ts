import { toManagerView, toSubmitterView } from './submission.projection';
import type { Submission } from './entities/submission.entity';

/**
 * THE REVIEW IS ABOUT A PERSON, SO ONLY THE FORM'S MANAGERS READ IT (G-REVIEW): the submitter's
 * view carries no status, no note and no reviewer; the manager's carries the status, note and date
 * (never `reviewedBy`).
 */
describe('submission projections - the review', () => {
  const row = {
    id: 's1',
    formId: 'f1',
    userId: 'u1',
    answers: {},
    totalPaid: 0,
    paymentStatus: 'free',
    paymentMethod: null,
    cashExpiresAt: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    reviewStatus: 'accepted',
    reviewNote: 'private memo',
    reviewedBy: 'manager-id',
    reviewedAt: new Date('2026-12-02T00:00:00Z'),
  } as unknown as Submission;

  it('keeps the review out of what a submitter reads', () => {
    const view = JSON.stringify(toSubmitterView(row));
    expect(view).not.toMatch(/review|private memo|manager-id/);
  });

  it('gives a manager the status, the note and the date, not the reviewer', () => {
    const view = toManagerView(row) as unknown as Record<string, unknown>;
    expect(view.reviewStatus).toBe('accepted');
    expect(view.reviewNote).toBe('private memo');
    expect(view.reviewedAt).toEqual(row.reviewedAt);
    expect('reviewedBy' in view).toBe(false);
  });
});
