import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { formAreaRefusal } from '../common/form-refusal-codes';

/**
 * THE SEAM BETWEEN A REFUND AND THE BALANCE REQUEST OF A PAYMENT IN TWO TIMES (G-DEPOSIT).
 *
 * A refund frees the seat of an answer paid in two times (`RefundsService.withdraw`), but the member
 * may hold a balance request still open at Lydia: paid after the refund it would be money on an answer
 * that no longer holds its seat, with no purchase record. So a refund SETTLES that request first -
 * cancelled, or read paid and recorded - through `FormsService.settleBalanceBeforeRefund`.
 *
 * Provided in the associations module next to the waiting list's notice, for the same reason: the
 * refund lives there and the forms module imports it (the reverse edge would be a cycle). `FormsService`
 * registers itself once; a refund of a form payment with nobody registered is a wiring defect and says
 * so at ERROR instead of refunding past an open request.
 */
@Injectable()
export class FormBalanceSettlement {
  private readonly logger = new Logger(FormBalanceSettlement.name);
  private settler: ((submissionId: string) => Promise<void>) | null = null;

  /** Called once, by `FormsService`. A second registration is a wiring defect. */
  register(fn: (submissionId: string) => Promise<void>): void {
    if (this.settler) throw new Error('balance settlement registered twice');
    this.settler = fn;
  }

  /** Settles the balance request of `submissionId` before a refund of one of its payments. */
  async settleBefore(submissionId: string): Promise<void> {
    if (!this.settler) {
      this.logger.error(
        `[LYDIA-REFUND] no balance settler registered: refusing to refund a payment of answer ${submissionId} past a possibly open balance request`
      );
      throw new InternalServerErrorException(formAreaRefusal('FORM_BALANCE_SETTLER_MISSING'));
    }
    await this.settler(submissionId);
  }
}
