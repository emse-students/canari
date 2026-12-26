/**
 * THE MEMBER IS TOLD ONCE BEFORE THE BALANCE OF THEIR REGISTRATION IS DUE (owner decision of
 * 2026-12-25, G-DEPOSIT: "the balance before a date the organiser sets, with a reminder"). An answer
 * paid in two times (`form-instalments.ts`) holds its seat on its deposit; nothing cancels it when the
 * balance is missing, so the notice is the only nudge the member gets - and it comes once.
 *
 * ONE NOTICE, NOT A NAG (principle 3, "your attention is not for sale"): one bell row per answer,
 * claimed on the row (`balanceReminderNotifiedAt`), and no push - a balance date is days away and read
 * in the app, exactly like the cash reminder (`cash-reminder.ts`).
 *
 * WHEN, from the stored date alone: {@link BALANCE_REMINDER_LEAD_MS} before the FORM's `balanceDueAt`
 * (the organiser may move it: the notice follows the date the form carries when the hour comes), never
 * after it - a date already past is the association's to handle, not a reminder's. Read on the
 * database clock, the clock every other hold compares with.
 */

/** How long before the balance date the notice comes, at most: three days, the time to pay without rushing. */
export const BALANCE_REMINDER_LEAD_MS = 3 * 24 * 60 * 60 * 1000;

/** One answer owed its notice, as `FormsService.dueBalanceReminders` reads it. */
export interface DueBalanceReminder {
  submissionId: string;
  userId: string;
  formId: string;
  formTitle: string | null;
  associationId: string | null;
  associationName: string | null;
  associationLogoUrl: string | null;
}

/**
 * The SQL predicate of "owed its notice now" over `submissions s` joined to `forms f`: still holding
 * its seat on a deposit with the balance unpaid, a member's, not told, the date ahead and within the lead.
 * ONE definition, read by the due scan and by the claim, so the two cannot disagree.
 */
export const BALANCE_REMINDER_DUE_SQL = `s."paymentStatus" = 'paid_deposit'
          AND s."balancePaidAt" IS NULL
          AND s."userId" IS NOT NULL
          AND s."balanceReminderNotifiedAt" IS NULL
          AND f."balanceDueAt" IS NOT NULL
          AND f."balanceDueAt" - make_interval(secs => ${BALANCE_REMINDER_LEAD_MS / 1000}) <= now()
          AND f."balanceDueAt" > now()
          AND f."deletedAt" IS NULL`;
