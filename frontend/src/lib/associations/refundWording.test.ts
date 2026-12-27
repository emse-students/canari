import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import { SocialApiError, type RefundStanding } from '$lib/associations/api';
import {
  eurosToCents,
  notRefundableHint,
  REFUND_CORE_CODES,
  REFUND_SOCIAL_CODES,
  refundAttemptOf,
  refundAttemptOfView,
  refundAwaitingManager,
  refundEffectMessage,
  refundStateLabel,
  statementCsv,
  csvCell,
  lateAnswerNotice,
} from './refundWording';

const standing = (over: Partial<RefundStanding> = {}): RefundStanding => ({
  purchaseRecordId: 'p1',
  refundable: true,
  reason: null,
  withdrawal: 'shop',
  paidCents: 1000,
  refundedCents: 0,
  openRefund: null,
  ...over,
});

describe('a refund attempt, classified by status and code', () => {
  it('a 504 LYDIA_REFUND_UNCONFIRMED is a refund waiting for a check, not a failure', () => {
    const err = new SocialApiError('x', REFUND_CORE_CODES.unconfirmed, 504);
    expect(refundAttemptOf(err)).toEqual({ kind: 'unconfirmed' });
  });

  it('a typed refusal is worded', () => {
    const err = new SocialApiError('x', REFUND_SOCIAL_CODES.exceedsPaid, 409);
    expect(refundAttemptOf(err)).toEqual({
      kind: 'refused',
      message: m.asso_refund_refused_exceeds(),
    });
  });

  it('a refusal Lydia gave with a shared code reads as "Lydia refused"', () => {
    const err = new SocialApiError('x', 'LYDIA_SIGNATURE_REFUSED', 409);
    expect(refundAttemptOf(err)).toEqual({
      kind: 'refused',
      message: m.asso_refund_refused_by_lydia(),
    });
  });

  it('a refund that could not be sent says nothing was refunded', () => {
    const err = new SocialApiError('x', 'PAYMENT_SERVICE_NOT_READY', 503);
    expect(refundAttemptOf(err)).toEqual({
      kind: 'refused',
      message: m.asso_refund_refused_not_sent(),
    });
  });

  it('no answer at all is unknown: the request may have reached the server', () => {
    expect(refundAttemptOf(new TypeError('Failed to fetch'))).toEqual({ kind: 'unknown' });
    expect(refundAttemptOf(new SocialApiError('x', null, 500))).toEqual({ kind: 'unknown' });
  });
});

describe('an answered refund, read by its state and never by the HTTP status', () => {
  it.each([
    ['refunded', { kind: 'refunded' }],
    ['in-progress', { kind: 'in-progress' }],
    ['unconfirmed', { kind: 'unconfirmed' }],
    ['unrecorded', { kind: 'unrecorded' }],
  ] as const)('a 200 whose state is %s', (state, attempt) => {
    expect(refundAttemptOfView({ state, refusal: null })).toEqual(attempt);
  });

  it('a 200 replaying a refused refund is a refusal, worded by its code', () => {
    expect(
      refundAttemptOfView({ state: 'refused', refusal: REFUND_SOCIAL_CODES.exceedsPaid })
    ).toEqual({ kind: 'refused', message: m.asso_refund_refused_exceeds() });
  });

  it('a 200 with no state it knows is unknown, never a refund', () => {
    expect(refundAttemptOfView({} as never)).toEqual({ kind: 'unknown' });
  });
});

describe("a late Lydia answer against a refund's settlement", () => {
  const refund = (lateAnswer: 'refunded' | 'refused' | null) =>
    ({ purchaseRecordId: 'p1', lateAnswer }) as never;
  it('is worded for the payment it concerns, and only for it', () => {
    expect(lateAnswerNotice('p1', [refund('refunded')])).toBe(m.asso_refund_late_refunded());
    expect(lateAnswerNotice('p1', [refund('refused')])).toBe(m.asso_refund_late_refused());
    expect(lateAnswerNotice('p2', [refund('refunded')])).toBeNull();
    expect(lateAnswerNotice('p1', [refund(null)])).toBeNull();
  });
});

describe('what the confirmation says a refund withdraws', () => {
  it.each([
    ['membership', m.asso_refund_effect_membership({ buyer: 'Alice' })],
    ['form', m.asso_refund_effect_form({ buyer: 'Alice' })],
    ['form-membership', m.asso_refund_effect_form_membership({ buyer: 'Alice' })],
    ['shop', m.asso_refund_effect_shop()],
    ['topup', m.asso_refund_effect_topup({ buyer: 'Alice' })],
    ['unidentified', m.asso_refund_effect_unidentified()],
  ] as const)('a total refund of a %s payment', (withdrawal, sentence) => {
    expect(refundEffectMessage('total', withdrawal, 'Alice')).toBe(sentence);
  });

  it('a partial refund withdraws nothing, and says so', () => {
    expect(refundEffectMessage('partial', 'membership', 'Alice')).toBe(
      m.asso_refund_effect_partial({ buyer: 'Alice' })
    );
  });
});

describe("a payment's refund state", () => {
  it('is nothing while nothing was refunded', () => {
    expect(refundStateLabel(standing())).toBeNull();
    expect(refundStateLabel(undefined)).toBeNull();
  });
  it('is refunded, or partly refunded with the amount', () => {
    expect(refundStateLabel(standing({ refundedCents: 1000 }))).toBe(
      m.asso_refund_state_refunded()
    );
    expect(refundStateLabel(standing({ refundedCents: 250 }))).toContain('2');
  });
  it('names a refund not settled yet before anything else, by where it stands', () => {
    const open = (state: 'in-progress' | 'unconfirmed' | 'unrecorded') =>
      standing({ openRefund: { id: 'r1', state }, refundedCents: 250 });
    expect(refundStateLabel(open('unconfirmed'))).toBe(m.asso_refund_state_unconfirmed());
    expect(refundStateLabel(open('in-progress'))).toBe(m.asso_refund_state_in_progress());
    expect(refundStateLabel(open('unrecorded'))).toBe(m.asso_refund_state_unrecorded());
  });

  it('asks the manager to check an unconfirmed refund, to save an unrecorded one, nothing while in progress', () => {
    const refund = { id: 'r1' } as never;
    expect(
      refundAwaitingManager(standing({ openRefund: { id: 'r1', state: 'unconfirmed' } }), [refund])
    ).toEqual({ refund, action: 'check' });
    expect(
      refundAwaitingManager(standing({ openRefund: { id: 'r1', state: 'unrecorded' } }), [refund])
    ).toEqual({ refund, action: 'record' });
    expect(
      refundAwaitingManager(standing({ openRefund: { id: 'r1', state: 'in-progress' } }), [refund])
    ).toBeNull();
    expect(refundAwaitingManager(standing(), [refund])).toBeNull();
  });
  it('explains only the refusals worth a sentence', () => {
    expect(notRefundableHint(standing({ refundable: false, reason: 'untraceable' }))).toBe(
      m.asso_refund_untraceable()
    );
    expect(notRefundableHint(standing({ refundable: false, reason: 'answer-erased' }))).toBe(
      m.asso_refund_answer_erased()
    );
    expect(notRefundableHint(standing({ refundable: false, reason: 'not-online' }))).toBeNull();
  });
});

describe('the amount typed', () => {
  it.each([
    ['12', 1200],
    ['12,5', 1250],
    ['0.01', 1],
    [' 3.40 ', 340],
  ])('%j is %i cents', (typed, cents) => {
    expect(eurosToCents(typed)).toBe(cents);
  });
  it.each(['', '0', '-1', '1.234', 'abc', '1e3'])('%j is not an amount', (typed) => {
    expect(eurosToCents(typed)).toBeNull();
  });
});

describe('the statement file', () => {
  const statement = {
    lines: [
      {
        date: '2026-10-01',
        operation: 'payment' as const,
        item: 'Gala',
        method: 'online' as const,
        amountCents: 1250,
        reason: null,
      },
      {
        date: '2026-10-02',
        operation: 'refund-partial' as const,
        item: '=HYPERLINK("x")',
        method: 'online' as const,
        amountCents: -300,
        reason: 'a; b',
      },
    ],
    receivedCents: 1250,
    refundedCents: 300,
  };

  it('is a UTF-8 CSV in this client words, with the three totals', () => {
    const csv = statementCsv(statement);
    const rows = csv.slice(1).split(String.fromCharCode(13, 10));
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(rows[0]).toBe(
      [
        m.asso_statement_col_date(),
        m.asso_statement_col_operation(),
        m.asso_statement_col_item(),
        m.asso_statement_col_method(),
        m.asso_statement_col_amount(),
        m.asso_statement_col_reason(),
      ].join(';')
    );
    expect(rows[1]).toBe(
      `2026-10-01;${m.asso_statement_payment()};Gala;${m.asso_statement_online()};12,50;`
    );
    expect(csv).toContain(`;${m.asso_statement_balance()};;;9,50;`);
    expect(csv).toContain(`;${m.asso_statement_total_refunded()};;;-3,00;`);
  });

  it('neutralises a cell a spreadsheet would run, and quotes a separator', () => {
    const csv = statementCsv(statement);
    expect(csv).toContain(`;"'=HYPERLINK(""x"")";`);
    expect(csv).toContain(';-3,00;"a; b"');
  });

  it.each([
    ['+33', "'+33"],
    ['-x', "'-x"],
    ['@cmd', "'@cmd"],
    ['-12,50', '-12,50'],
  ])('writes the cell %j as %j', (value, expected) => {
    expect(csvCell(value)).toBe(expected);
  });
});
