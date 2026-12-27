import { BALANCE_REMINDER_DUE_SQL, BALANCE_REMINDER_LEAD_MS } from './balance-reminder';
import { FORM_BALANCE_DUE_TYPE, FormReminderScheduler } from './forms-reminder.scheduler';

describe('the balance notice predicate', () => {
  it('is three days ahead, once, for a held deposit with the balance unpaid', () => {
    expect(BALANCE_REMINDER_LEAD_MS).toBe(3 * 24 * 60 * 60 * 1000);
    for (const part of [
      `s."paymentStatus" = 'paid_deposit'`,
      's."balancePaidAt" IS NULL',
      's."balanceReminderNotifiedAt" IS NULL',
      `f."balanceDueAt" > now()`,
      's."userId" IS NOT NULL',
    ]) {
      expect(BALANCE_REMINDER_DUE_SQL).toContain(part);
    }
  });
});

describe('FormReminderScheduler.remindBalancesDue', () => {
  const due = {
    submissionId: 'sub-00000001',
    userId: 'user-0000001',
    formId: 'form-0000001',
    formTitle: 'Ski trip',
    associationId: null,
    associationName: null,
    associationLogoUrl: null,
  };

  function build(forms: Record<string, jest.Mock>, createNotification: jest.Mock) {
    return new FormReminderScheduler(
      {} as never,
      {} as never,
      { createNotification } as never,
      forms as never,
      {} as never
    );
  }

  it('claims the row, writes one bell row WITHOUT a push, and never claims twice', async () => {
    const create = jest.fn(async () => undefined);
    const forms = {
      dueBalanceReminders: jest.fn(async () => [due]),
      claimBalanceReminder: jest.fn(async () => true),
      releaseBalanceReminder: jest.fn(async () => undefined),
    };
    await build(forms, create).remindBalancesDue();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientId: due.userId,
        type: FORM_BALANCE_DUE_TYPE,
        postId: due.formId,
        skipPush: true,
      })
    );
    expect(forms.releaseBalanceReminder).not.toHaveBeenCalled();
  });

  it('writes nothing for a row another run already claimed', async () => {
    const create = jest.fn(async () => undefined);
    const forms = {
      dueBalanceReminders: jest.fn(async () => [due]),
      claimBalanceReminder: jest.fn(async () => false),
      releaseBalanceReminder: jest.fn(async () => undefined),
    };
    await build(forms, create).remindBalancesDue();
    expect(create).not.toHaveBeenCalled();
  });

  it('RELEASES the claim when the bell row could not be written, so the next run retries', async () => {
    const create = jest.fn(async () => {
      throw new Error('db down');
    });
    const forms = {
      dueBalanceReminders: jest.fn(async () => [due]),
      claimBalanceReminder: jest.fn(async () => true),
      releaseBalanceReminder: jest.fn(async () => undefined),
    };
    await build(forms, create).remindBalancesDue();
    expect(forms.releaseBalanceReminder).toHaveBeenCalledWith(due.submissionId);
  });
});
