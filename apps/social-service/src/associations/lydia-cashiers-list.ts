import { formatUserDisplayNameFromRaw } from '../utils/user-display-name';

/** The two roles lot 3 adds; the Responsable is lot 2's own step. */
export type LydiaAddableCashierRole = 'tresorier' | 'vendeur';

/** Every role a `lydia_cashiers` row may hold (migration 118's CHECK). */
export type LydiaCashierRole = 'responsable' | LydiaAddableCashierRole;

/** Which number of a cashier row a removal is about: its own, or a Responsable's old one. */
export type LydiaCashierNumber = 'current' | 'previous';

/** One live cashier of an association's CURRENT Business, as the payments screen lists it. */
export interface LydiaCashierView {
  id: string;
  /** NULL for a DETACHED row (its person's account was erased): never a name, never an account. */
  userId: string | null;
  name: string;
  role: LydiaCashierRole;
  /** The current number's last two digits: the ONLY phone data any read returns. */
  phoneEnd: string;
  /**
   * `confirmed`: Lydia's read showed exactly the role's rights. `unconfirmed`: Lydia answered the
   * add and did not confirm them. `revoke-unconfirmed`: a removal was asked and Lydia's re-read did
   * not show 0 rights - the row stays, Lydia may still list the person.
   */
  state: 'confirmed' | 'unconfirmed' | 'revoke-unconfirmed';
  /**
   * A Responsable's OTHER number (last two digits): the old one after a confirmed number change,
   * or a new one Lydia did not confirm. Lydia may still list it, so it is shown for removal.
   */
  previousPhoneEnd: string | null;
  /** ISO instant of the add (or of the last re-add). */
  addedAt: string;
  addedByName: string;
  /**
   * The person holds no membership of the association any more (they left or were removed): the
   * row's numbers are owed a removal at Lydia. A Responsable keeps their current number - the
   * Business needs one - and the managers are told a new one is needed.
   */
  departed: boolean;
  /**
   * The row is departed AND one of its owed numbers was never attempted (`CURRENT_UNTRIED_SQL`,
   * `PREVIOUS_UNTRIED_SQL`): what makes a card read ask for the departure's removal. A number already
   * recorded NOT confirmed is not asked again by a read - its flag is on the card, and "Retirer" or a
   * new departure asks.
   */
  departureUntried: boolean;
  /**
   * The person's account was erased while Lydia had not confirmed the removal of their number (owner,
   * 2026-12-28): the row keeps only the sealed number, with no name and no account, until Lydia
   * confirms the removal - 30 days at most. The card says "former cashier (account deleted)".
   */
  detached: boolean;
}

/**
 * SQL, for a `lydia_cashiers` alias `c`: the row's CURRENT number is owed at a departure (a
 * Tresorier's or a Vendeur's - never the Responsable's) and was never recorded NOT confirmed.
 */
export const CURRENT_UNTRIED_SQL = `(c.role <> 'responsable' AND c."revokeUnconfirmedAt" IS NULL)`;

/** SQL, alias `c`: the row holds an OTHER number never recorded NOT confirmed. */
export const PREVIOUS_UNTRIED_SQL = `(c."previousPhoneSealed" IS NOT NULL AND c."previousRevokeUnconfirmedAt" IS NULL)`;

/**
 * The SQL predicate "this cashier row's person is no longer a member of its association", for a
 * `lydia_cashiers` alias `c`: the one definition of a departure the list and the debt read. A
 * DETACHED row (`userId` NULL, migration 260) matches no membership: always departed, never a member.
 */
export const CASHIER_DEPARTED_SQL = `NOT EXISTS (SELECT 1 FROM association_members m
                    WHERE m."associationId" = c."associationId" AND m."userId" = c."userId")`;

/** The query a cashier read runs on: a repository's or a transaction manager's. */
export type LydiaCashierQuery = (sql: string, params: unknown[]) => Promise<unknown>;

/**
 * The live cashiers of association `id`'s Business `vendorToken`, Responsable first then by date
 * added: names, roles, the last two digits of each number and the row's state. Never a sealed phone.
 */
export async function listLydiaCashiers(
  query: LydiaCashierQuery,
  id: string,
  vendorToken: string
): Promise<LydiaCashierView[]> {
  const rows = (await query(
    `SELECT c.id, c."userId", c.role, c."phoneEnd", c."previousPhoneEnd", c."addedAt",
            (c."confirmedAt" IS NOT NULL) AS confirmed,
            (c."revokeUnconfirmedAt" IS NOT NULL) AS "revokeUnconfirmed",
            (c."detachedAt" IS NOT NULL) AS detached,
            ${CASHIER_DEPARTED_SQL} AS departed,
            (${CASHIER_DEPARTED_SQL} AND (${CURRENT_UNTRIED_SQL} OR ${PREVIOUS_UNTRIED_SQL}))
              AS "departureUntried",
            u."displayName", u."firstName", u."lastName",
            a."displayName" AS "byDisplayName", a."firstName" AS "byFirstName",
            a."lastName" AS "byLastName"
       FROM lydia_cashiers c
       LEFT JOIN users u ON u.id = c."userId"
       LEFT JOIN users a ON a.id = c."addedByUserId"
      WHERE c."associationId" = $1 AND c."vendorToken" = $2 AND c."removedAt" IS NULL
      ORDER BY (c.role = 'responsable') DESC, c."addedAt" ASC`,
    [id, vendorToken]
  )) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    id: String(row.id),
    userId: typeof row.userId === 'string' ? row.userId : null,
    name: row.detached === true ? '' : formatUserDisplayNameFromRaw(row) || '',
    role: row.role as LydiaCashierRole,
    phoneEnd: String(row.phoneEnd ?? ''),
    state:
      row.revokeUnconfirmed === true
        ? 'revoke-unconfirmed'
        : row.confirmed === true
          ? 'confirmed'
          : 'unconfirmed',
    previousPhoneEnd: typeof row.previousPhoneEnd === 'string' ? row.previousPhoneEnd : null,
    addedAt: new Date(row.addedAt as string).toISOString(),
    addedByName:
      formatUserDisplayNameFromRaw({
        displayName: row.byDisplayName,
        firstName: row.byFirstName,
        lastName: row.byLastName,
      }) || '',
    departed: row.departed === true,
    departureUntried: row.departureUntried === true,
    detached: row.detached === true,
  }));
}

/** How many associations the cashier debt report names (the rest are counted, not listed). */
export const CASHIER_DEBT_LISTED = 10;

/** The cashier debt of the whole platform: what no manager may ever open the card to see. */
export interface LydiaCashierDebtReport {
  /** Live rows with a number whose removal was asked and NOT confirmed (`revokeUnconfirmedAt`). */
  flagged: number;
  /** Live rows of a person who left the association and whose owed number was never tried. */
  departed: number;
  /** Associations holding at least one of the two. */
  associations: number;
  /** Up to {@link CASHIER_DEBT_LISTED} association ids, the largest debts first. */
  listed: string[];
}

/**
 * COUNTS, PER ASSOCIATION, THE CASHIER ROWS NOBODY MAY EVER OPEN THE CARD TO SEE (backlog 2026-11-18,
 * item 5): a removal Lydia did not confirm leaves the row flagged, and a departure's removal is paid
 * on a departure, a card read or a claim release - an association whose managers never open the
 * payments card keeps both with only an ERROR line to name them. Read only, ids and counts: never a
 * phone, never a person. The platform admins' hourly report prints it.
 */
export async function countCashierDebt(query: LydiaCashierQuery): Promise<LydiaCashierDebtReport> {
  const rows = (await query(
    `SELECT c."associationId" AS id,
            count(*) FILTER (WHERE c."revokeUnconfirmedAt" IS NOT NULL
                                OR c."previousRevokeUnconfirmedAt" IS NOT NULL)::int AS flagged,
            count(*) FILTER (WHERE ${CASHIER_DEPARTED_SQL}
                                AND (${CURRENT_UNTRIED_SQL} OR ${PREVIOUS_UNTRIED_SQL}))::int AS departed
       FROM lydia_cashiers c
      WHERE c."removedAt" IS NULL
      GROUP BY c."associationId"
     HAVING count(*) FILTER (WHERE c."revokeUnconfirmedAt" IS NOT NULL
                                OR c."previousRevokeUnconfirmedAt" IS NOT NULL) > 0
         OR count(*) FILTER (WHERE ${CASHIER_DEPARTED_SQL}
                                AND (${CURRENT_UNTRIED_SQL} OR ${PREVIOUS_UNTRIED_SQL})) > 0
      ORDER BY 2 + 3 DESC, 1`,
    []
  )) as Array<{ id: string; flagged: number; departed: number }>;
  return {
    flagged: rows.reduce((sum, row) => sum + Number(row.flagged), 0),
    departed: rows.reduce((sum, row) => sum + Number(row.departed), 0),
    associations: rows.length,
    listed: rows.slice(0, CASHIER_DEBT_LISTED).map((row) => String(row.id)),
  };
}
