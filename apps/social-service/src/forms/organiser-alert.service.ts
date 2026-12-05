import { Injectable, Logger } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { AssociationsService } from '../associations/associations.service';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { HELD_BUSINESSES_SQL } from '../associations/lydia-account-bridge';
import { PostNotificationsService } from '../posts/post-notifications.service';
import { SYSTEM_ACTOR_ID, SYSTEM_ACTOR_NAME } from '../posts/system-actor';
import { PushService } from '../push/push.service';
import {
  formPaidOverCapacityContent,
  formPaidOverCapacityWaitlistedContent,
} from '../push/push-content';
import { FORM_RESPONSES_TARGET, NOTIFICATIONS_TARGET } from '../push/push-target';
import { forEachBounded, PUSH_FAN_OUT_LIMIT } from '../push/fan-out';
import type { Form } from './entities/form.entity';

/**
 * THE KILL SWITCH: the organiser alert is SWITCHED ON since the 1.7.0 floor (owner, 2026-11-18), and
 * only a pull request changes it.
 *
 * Its notification type (`form_paid_over_capacity`) is new, and a client older than PR #1911 draws
 * an unknown type as a COMMENT with a dead link to `/posts/<formId>` - a wrong sentence no server
 * change can take back (legacy-compatibility.md, "a NEW notification type"). #1911's first stable is
 * `v1.2.9`; `minClientVersion` reads `1.2.7` on both estates since 2026-10-17 (backlog.md).
 *
 * WHAT FLIPPED IT (user, 2026-10-22): `minClientVersion` at or above the version that CARRIES #2228
 * (`v1.4.0`, not merely `1.2.9`: that build also declares the `form-responses` host), on BOTH
 * estates - the floor of `1.7.0`. A runtime read of the floor was not taken: the floor lives in
 * core-service's `platform_config`, and this service reads it nowhere else.
 *
 * While it is off a payment over capacity still lands, is still logged at WARN by `markPaid`, and
 * leaves `organiserNotifiedAt` NULL - nothing is claimed for a notice that was not written.
 */
export const FORM_ORGANISER_ALERT_ENABLED = true;

/** The bell row's type; the push's `contentKey` is `form_paid_over_capacity` too. */
export const FORM_PAID_OVER_CAPACITY_TYPE = 'form_paid_over_capacity';

/**
 * The bell row's type told to who can REFUND the payment (owner, 2026-12-01): "rembourse ce
 * paiement". Its push is the organiser alert's own key, opening the notifications list.
 */
export const FORM_PAID_OVER_CAPACITY_REFUND_TYPE = 'form_paid_over_capacity_refund';

/**
 * The two rights a refund of a form's payment asks of a member of the association that TOOK it: the
 * refund itself (`MANAGE_PAYOUT_ACCOUNT`, `RefundsService.assertPayoutManager`) and the list that
 * offers the "Rembourser" button (`MANAGE_PRODUCTS`, the purchases section). A member holding one
 * alone has no page to refund from, so is not told to.
 */
export const REFUNDER_FLAGS =
  AssociationPermissionFlag.MANAGE_PAYOUT_ACCOUNT | AssociationPermissionFlag.MANAGE_PRODUCTS;

/** The association whose Business took a payment, and its members who can refund it. */
export interface PaymentRefunders {
  associationId: string;
  userIds: string[];
}

/**
 * WHO CAN REFUND a payment taken on Business `vendorToken`: every association holding it (active or
 * standby, `HELD_BUSINESSES_SQL`, the lookup a refund itself resolves the row's token through), with
 * its members whose OWN rights there (`bit_or` over their rows, as the bell gate re-reads them) hold
 * both {@link REFUNDER_FLAGS} - never a global administrator or a governing BDE (#2228). An
 * association holding it with nobody to refund is answered with no user.
 */
export async function refundersOfBusiness(
  db: Pick<EntityManager, 'query'>,
  vendorToken: string
): Promise<PaymentRefunders[]> {
  const rows = (await db.query(
    `SELECT h."associationId" AS "associationId", m."userId" AS "userId"
       FROM (SELECT DISTINCT held."associationId" FROM ${HELD_BUSINESSES_SQL} held
              WHERE btrim(held."vendorToken") = $1) h
       LEFT JOIN (SELECT r."associationId", r."userId" FROM association_members r
                   GROUP BY r."associationId", r."userId"
                  HAVING (bit_or(r.permissions) & $2::int) = $2::int) m
         ON m."associationId" = h."associationId"
      ORDER BY 1, 2`,
    [vendorToken.trim(), REFUNDER_FLAGS]
  )) as { associationId: string; userId: string | null }[];
  const byAssociation = new Map<string, Set<string>>();
  for (const row of rows) {
    const users = byAssociation.get(row.associationId) ?? new Set<string>();
    if (row.userId) users.add(row.userId);
    byAssociation.set(row.associationId, users);
  }
  return [...byAssociation].map(([associationId, users]) => ({
    associationId,
    userIds: [...users],
  }));
}

/**
 * TELLS WHO MUST ACT THAT A PAYMENT LANDED ON A FORM WHILE IT WAS FULL - a refund is owed.
 *
 * The row is already `paid_over_capacity` when this runs (`FormsService.markPaid`), and AT MOST
 * ONCE is not decided here: the caller claims `organiserNotifiedAt` on the row first and releases
 * it when this throws, so a replayed callback or a second settle writes nothing twice. This method
 * only knows WHO and WHAT, and writes every row in ONE transaction, so a throw leaves none written.
 *
 * TWO NOTICES (owner, 2026-12-01, "Les deux, texte adapté"): only a member of the association whose
 * Business TOOK the money can refund it (`RefundsService.assertPayoutManager`; under a delegation,
 * the RECEIVER), and the form's managers usually cannot.
 * - WHO CAN REFUND ({@link refundersOfBusiness}): `form_paid_over_capacity_refund`, "remboursez ce
 *   paiement". `postId` is the TAKER and `meta.delegated` says whether the taker is the RECEIVER of
 *   the form's association's payment delegation: the client opens its purchases section, or its
 *   delegation section where the delegate's payments are listed. Shown while the answer is still
 *   `paid_over_capacity` and the taker still holds the Business. One row per person and payment,
 *   even when two associations answer for the same Business.
 * - THE FORM'S MANAGERS ({@link recipientsOf}), EVERY ONE of them: the existing
 *   `form_paid_over_capacity`, worded "un remboursement est dû, voyez avec la trésorerie", with
 *   `meta.submissionId`; it opens the form's responses. A manager who can also refund gets it too,
 *   so a build that cannot draw the refund type (below `1.8.5`) still shows them a row; a build that
 *   can draws only the refund row of the same payment (`supersededManagerRows`, review of #4346).
 *   Each person is PUSHED once.
 *
 * WHO is the member tier `mayAct` starts from - never a global administrator as such (decided
 * 2026-10-15) nor the BDE super-admin of the association's space (decided by the user on 2026-10-22,
 * minimisation: a notice must lead to a page its recipient can open).
 *
 * WHAT: the form's title and nothing else - no payer, no amount (`formPaidOverCapacityContent`).
 * When the payer is on the form's waiting list (`payerInLine`), the rows carry `meta.payerInLine`
 * and the push its own key (`formPaidOverCapacityWaitlistedContent`): their place is kept, and the
 * refund is owed only if they are never promoted - not now.
 */
@Injectable()
export class FormOrganiserAlertService {
  private readonly logger = new Logger(FormOrganiserAlertService.name);

  constructor(
    private readonly associationsService: AssociationsService,
    private readonly notifications: PostNotificationsService,
    private readonly push: PushService,
    private readonly dataSource: DataSource
  ) {}

  /** Whether the alert may be sent at all - see {@link FORM_ORGANISER_ALERT_ENABLED}. */
  enabled(): boolean {
    return FORM_ORGANISER_ALERT_ENABLED;
  }

  /**
   * The user ids told about `form` as its managers: its owner, plus its association's members
   * holding `MANAGE_FORMS`. Deduplicated; the owner first.
   */
  async recipientsOf(form: Pick<Form, 'id' | 'ownerId' | 'associationId'>): Promise<string[]> {
    const ids = new Set<string>([form.ownerId]);
    if (form.associationId) {
      const holders = await this.associationsService.listFlagHolders(
        form.associationId,
        AssociationPermissionFlag.MANAGE_FORMS
      );
      for (const userId of holders) ids.add(userId);
    }
    this.logger.debug(
      `[FORM-ALERT] form ${form.id.slice(0, 8)}: ${ids.size} manager(s) (owner + MANAGE_FORMS)`
    );
    return [...ids];
  }

  /**
   * The receiver of the payment delegation of association `associationId`, or null for none (or a
   * personal form). What makes a taker other than the form's association a DELEGATION, and not
   * merely another holder of the Business.
   */
  private async delegationReceiverOf(associationId: string | null): Promise<string | null> {
    if (!associationId) return null;
    const [row] = (await this.dataSource.query(
      `SELECT "paymentParentAssociationId" AS "receiverId" FROM associations WHERE id = $1`,
      [associationId]
    )) as { receiverId: string | null }[];
    return row?.receiverId ?? null;
  }

  /**
   * Writes the bell rows of both notices in ONE transaction, then pushes each recipient once. THROWS
   * when the rows could not be written (a lookup or the insert), which is what the caller releases
   * its claim on - and nothing was written then, so the replay tells nobody twice. The pushes are
   * best-effort and never throw here: a delivery failure is logged per recipient, and re-sending the
   * whole notice to retry one push would tell the others twice.
   *
   * @param payment.submissionId The paid answer: the refund notice is shown while it is still owed.
   * @param payment.vendorToken The Business the answer's request was issued to (`lydiaVendorToken`),
   *   null for none - then nobody is told to refund (the purchase record already says so at ERROR).
   */
  async tell(
    form: Pick<Form, 'id' | 'title' | 'ownerId' | 'associationId'>,
    payment: {
      payerInLine?: boolean;
      submissionId?: string | null;
      vendorToken?: string | null;
    } = {}
  ): Promise<void> {
    const { payerInLine = false, submissionId = null, vendorToken = null } = payment;
    const short = form.id.slice(0, 8);
    const title = form.title ?? '';
    const takers =
      vendorToken && submissionId ? await refundersOfBusiness(this.dataSource, vendorToken) : [];
    if (!vendorToken || !submissionId) {
      this.logger.log(
        `[FORM-ALERT] form ${short}: no Business named on the answer - nobody is told to refund it`
      );
    } else if (takers.length === 0) {
      this.logger.warn(
        `[FORM-ALERT] form ${short}: no association holds the Business that took the payment - ` +
          'nobody is told to refund it'
      );
    } else if (takers.length > 1) {
      this.logger.warn(
        `[FORM-ALERT] form ${short}: ${takers.length} associations hold the Business that took the ` +
          'payment - each is told, a person once'
      );
    }
    for (const taker of takers.filter((t) => t.userIds.length === 0)) {
      this.logger.warn(
        `[FORM-ALERT] form ${short}: association ${taker.associationId.slice(0, 8)} took the ` +
          'payment and has no member holding both payout and shop rights - nobody there can refund it'
      );
    }
    const receiverId =
      takers.length > 0 ? await this.delegationReceiverOf(form.associationId) : null;
    // ONE refund row per person and payment: a member of two associations holding the same Business
    // is told under the first (any of them can refund it).
    const refunders = new Set<string>();
    const refundRows: PaymentRefunders[] = [];
    for (const taker of takers) {
      const fresh = taker.userIds.filter((id) => !refunders.has(id));
      for (const id of fresh) refunders.add(id);
      refundRows.push({ associationId: taker.associationId, userIds: fresh });
    }
    const managers = await this.recipientsOf(form);
    const facts = payerInLine ? { payerInLine: true } : null;
    const { toldManagers, toldRefunders } = await this.dataSource.transaction(async (manager) => {
      const shared = {
        actorId: SYSTEM_ACTOR_ID,
        actorName: SYSTEM_ACTOR_NAME,
        text: title,
        manager,
      };
      let refunderRows = 0;
      for (const taker of refundRows) {
        if (taker.userIds.length === 0) continue;
        // `postId` is the TAKER: the client opens its purchases (or, for a delegate's payment, its
        // delegation section), and the bell re-asks the two rights and the Business there.
        refunderRows += await this.notifications.createNotificationRows({
          ...shared,
          type: FORM_PAID_OVER_CAPACITY_REFUND_TYPE,
          postId: taker.associationId,
          rows: taker.userIds.map((recipientId) => ({
            recipientId,
            meta: {
              ...facts,
              formId: form.id,
              submissionId,
              delegated:
                taker.associationId !== form.associationId && taker.associationId === receiverId,
            },
          })),
        });
      }
      const managerRows = await this.notifications.createNotificationRows({
        ...shared,
        type: FORM_PAID_OVER_CAPACITY_TYPE,
        postId: form.id,
        // What the bell row says (a refund owed now, or only if the payer in line is never
        // promoted), and which payment: a build drawing the refund row of the same payment hides it.
        rows: managers.map((recipientId) => ({
          recipientId,
          meta: submissionId ? { ...facts, submissionId } : facts,
        })),
      });
      return { toldManagers: managerRows, toldRefunders: refunderRows };
    });
    this.logger.log(
      `[FORM-ALERT] form ${short}: payment over capacity told to ${toldRefunders} refunder(s) and ` +
        `${toldManagers} manager(s)` +
        (payerInLine ? ' (payer on the waiting list)' : '')
    );
    const content = payerInLine
      ? formPaidOverCapacityWaitlistedContent(title)
      : formPaidOverCapacityContent(title);
    // ONE push per person. A refunder's opens the notifications list, whose row opens the taker's
    // purchases: the form's responses may be a page they cannot open.
    const pushes = [
      ...[...refunders].map((recipientId) => ({
        recipientId,
        data: { type: 'social', target: NOTIFICATIONS_TARGET } as Record<string, string>,
      })),
      ...managers
        .filter((id) => !refunders.has(id))
        .map((recipientId) => ({
          recipientId,
          data: { type: 'social', target: FORM_RESPONSES_TARGET, formId: form.id } as Record<
            string,
            string
          >,
        })),
    ];
    void forEachBounded(pushes, PUSH_FAN_OUT_LIMIT, ({ recipientId, data }) =>
      this.push.notifyContent(recipientId, content, data)
    ).then((failures) => {
      for (const { item, error } of failures) {
        this.logger.warn(
          `[FORM-ALERT] push failed for ${item.recipientId.slice(0, 8)}: ${String(error)}`
        );
      }
    });
  }
}
