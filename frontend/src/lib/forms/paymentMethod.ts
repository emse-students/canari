/**
 * How a PAID answer was paid, read from what the server stores: `paymentMethod` is 'cash' for cash
 * ONLY, an online (Lydia) payment stores null, and so does a free one. So a paid row that is not
 * cash and charged something was paid online; a paid row that charged nothing has no method. Same
 * rule as the server's `payment-method.ts` (the export), minus the request ids the list never carries.
 */
export function paidMethodOf(sub: {
  paymentStatus: string;
  paymentMethod?: string | null;
  totalPaid: number;
}): 'cash' | 'online' | null {
  if (sub.paymentStatus !== 'paid') return null;
  if (sub.paymentMethod === 'cash') return 'cash';
  return sub.totalPaid > 0 ? 'online' : null;
}
