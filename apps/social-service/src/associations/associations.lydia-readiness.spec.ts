import { Logger, NotFoundException } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import { SECRET_BOX_ENV, openSecret, sealSecret } from '../common/secret-box';
import * as delegation from './payment-delegation.util';
import {
  LYDIA_BRIDGE_LOG_TAG,
  LYDIA_BUSINESS_HOLDS_PAYMENTS,
  LYDIA_BUSINESS_PENDING_VALIDATION,
} from './lydia-account-bridge';
import {
  LYDIA_RESPONSABLE_HANDOVER_CASHIER_NUMBER,
  LYDIA_RESPONSABLE_HANDOVER_DISABLED,
  LYDIA_RESPONSABLE_HANDOVER_ENABLED,
  LYDIA_RESPONSABLE_HANDOVER_FORBIDDEN,
  LYDIA_RESPONSABLE_HANDOVER_HEIR_NOT_PAYOUT_MANAGER,
  LYDIA_RESPONSABLE_HANDOVER_SAME_PERSON,
  LYDIA_RESPONSABLE_MUST_HAND_OVER,
} from './lydia-responsable-handover';
import {
  AssociationsService,
  LYDIA_ACCOUNT_ALREADY_LINKED,
  LYDIA_BUSINESS_CHANGED,
  LYDIA_CASHIER_PHONE_PURPOSE,
  LYDIA_RESPONSABLE_ALREADY_SET,
  LYDIA_RESPONSABLE_IN_FLIGHT,
  LYDIA_RESPONSABLE_PHONE_LOCKED,
} from './associations.service';
import {
  LYDIA_ENROLMENT_IN_FLIGHT,
  LYDIA_ENROLMENT_PENDING,
  LYDIA_READINESS_LOG_TAG,
} from './lydia-readiness';
import {
  LYDIA_PAYMENTS_PAUSED_TYPE,
  LydiaPaymentsNotifier,
} from './lydia-payments-notifier.service';
import { cleanLydiaRefusalDetail } from './lydia-readiness';
import { LYDIA_CASHIERS_LIVE, LYDIA_CASHIER_IN_FLIGHT } from './lydia-cashier-claim';
import { ProductsService } from './products.service';
import {
  LYDIA_CASHIER_CLAIM_LOST,
  LYDIA_CASHIER_CONFIRMED_REQUIRED,
  LYDIA_CASHIER_NUMBER_CHANGED,
  LYDIA_CASHIER_PHONE_IN_USE,
} from './lydia-cashier-claim';

/**
 * LYDIA READINESS (lot 2): ONE writer, a transition decided by the UPDATE itself, a revert that
 * withholds through the SAME predicate the release reads, and a notice only on a transition. Every
 * vendor token, phone and secret below is a throwaway string made up for the test.
 */
const HOLDER = '0b7e1c52-6a0e-4a43-9a43-111111111111';
const CLUB = '0b7e1c52-6a0e-4a43-9a43-222222222222';
const VENDOR = 'vendor-token-of-the-holder';
const SECRET = 'throwaway-encryption-secret-0123456789abcdef';
const PHONE = '+33612345678';
const OTHER = '+33600000099';

type Holder = {
  id: string;
  ready: boolean;
  cause: string | null;
  detail?: string | null;
  clearedRefusal?: string | null;
  holders?: number;
};

/** The statements of `setLydiaReadiness`, answered from one in-memory row (and the global admins). */
function makeReadiness(
  row: Holder | null,
  notifier: {
    enabled: () => boolean;
    tell: jest.Mock;
    tellDelegation?: jest.Mock;
  } = { enabled: () => true, tell: jest.fn(async () => 1) },
  world: { pendingTokens?: string[]; admins?: string[]; withheld?: string[] } = {}
) {
  notifier.tellDelegation ??= jest.fn(async () => 1);
  // The product writes, by kind and ids (`withholdOnSaleProductsOf` / `releaseWithheldProductsOf`).
  const update = jest.fn((_kind: 'withhold' | 'release', _ids: string[]) => undefined);
  // What is withheld now: the approved delegate's product, unless the test says otherwise.
  const withheld = new Set(world.withheld ?? [CLUB]);
  const find = jest.fn(async () => [{ id: CLUB }]);
  const saved: Array<Record<string, unknown>> = [];
  const manager = {
    query: jest.fn(async (sql: string, params: unknown[]) => {
      // The account's journal (migration 244): asserted from the calls.
      if (sql.startsWith('INSERT INTO lydia_account_events')) return [];
      // No bridge here (lydia-account-bridge.ts): its own spec covers the switch on PostgreSQL.
      if (sql.includes('FROM lydia_account_bridges')) return [];
      if (sql.includes('FOR UPDATE')) {
        if (!row) return [];
        const one = {
          id: row.id,
          name: 'BDE',
          ready: row.ready,
          cause: row.cause,
          at: '2026-10-01T00:00:00.000Z',
          detail: row.detail ?? null,
          clearedRefusal: row.clearedRefusal ?? null,
        };
        return Array.from({ length: row.holders ?? 1 }, () => one);
      }
      if (sql.includes('WHERE "lydiaEnrolmentVendorToken" = $1')) {
        return [{ n: (world.pendingTokens ?? []).filter((t) => t === params[0]).length }];
      }
      if (sql.includes('RETURNING id')) {
        const ready = params[1] as boolean;
        if (!row || row.ready === ready) return [[], 0];
        row.ready = ready;
        row.cause = params[2] as string;
        row.detail = params[3] as string | null;
        row.clearedRefusal = params[4] as string | null;
        return [[{ id: row.id }], 1];
      }
      if (sql.includes('SET "lydiaReadinessCause" = $2')) {
        row!.cause = params[1] as string;
        row!.detail = params[2] as string | null;
        return [[], 1];
      }
      if (sql.includes('FROM users WHERE admin = true')) {
        return (world.admins ?? ['admin-1']).map((id) => ({ id }));
      }
      if (sql.includes('UPDATE association_products')) {
        const ids = params[0] as string[];
        if (sql.includes('"isActive" = false')) {
          update('withhold', ids);
          // Two on-sale products of the holder, one of its delegate.
          ids.forEach((id) => withheld.add(id));
          const rows = ids.flatMap((id) =>
            id === HOLDER ? [{ associationId: id }, { associationId: id }] : [{ associationId: id }]
          );
          return [rows, rows.length];
        }
        update('release', ids);
        const rows = ids.filter((id) => withheld.delete(id)).map((id) => ({ associationId: id }));
        return [rows, rows.length];
      }
      if (sql.includes('FROM forms f')) {
        // The forms whose waiting lists a holder collecting again promotes: none wait here.
        return [];
      }
      throw new Error(`unexpected SQL: ${sql}`);
    }),
    update,
    find,
    create: jest.fn((_entity: unknown, fields: Record<string, unknown>) => fields),
    save: jest.fn(async (_entity: unknown, rows: Array<Record<string, unknown>>) => {
      saved.push(...rows);
      return rows;
    }),
  };
  const assoRepo = {
    manager: { transaction: async (fn: (m: typeof manager) => unknown) => fn(manager), find },
    // The approved delegates' names, for their managers' notice (`tellDelegates`).
    findOne: jest.fn(async ({ where: { id } }: { where: { id: string } }) => ({
      id,
      name: 'List',
    })),
  };
  const listFlagHolders = jest.fn(async () => ['manager-1', 'manager-2']);
  const service = Object.assign(Object.create(AssociationsService.prototype) as object, {
    assoRepo,
    logger: new Logger('AssociationsService'),
    redis: { incr: jest.fn(async () => 1), deleteByPattern: jest.fn(async () => 0) },
    lydiaNotifier: notifier,
    listFlagHolders,
  }) as unknown as AssociationsService;
  return { service, manager, update, notifier, listFlagHolders, saved };
}

function captureLogs() {
  const lines: Record<'log' | 'warn' | 'error' | 'debug', string[]> = {
    log: [],
    warn: [],
    error: [],
    debug: [],
  };
  for (const level of Object.keys(lines) as Array<keyof typeof lines>) {
    jest
      .spyOn(Logger.prototype, level)
      .mockImplementation((...args: unknown[]) => void lines[level].push(String(args[0])));
  }
  return lines;
}

afterEach(() => jest.restoreAllMocks());

describe('AssociationsService.setLydiaReadiness - one writer, the UPDATE decides the transition', () => {
  it('marks ready ONCE: a transition is an INFO line and a notice, a replay a debug line and no notice', async () => {
    const logs = captureLogs();
    const row: Holder = { id: HOLDER, ready: false, cause: null };
    const { service, notifier, update } = makeReadiness(row);
    const first = await service.setLydiaReadiness(VENDOR, true, 'webhook-validated', {
      path: 'webhook',
    });
    expect(first).toMatchObject({ kind: 'transitioned', associationId: HOLDER });
    // The holder's payout managers (the Lydia notice), and its approved delegate's shop managers
    // with their OWN notice, because the readiness transaction released its product.
    expect(notifier.tell).toHaveBeenCalledTimes(1);
    expect(notifier.tell).toHaveBeenCalledWith({ id: HOLDER, name: 'BDE' }, 'active', [
      'manager-1',
      'manager-2',
    ]);
    expect(update).toHaveBeenCalledWith('release', [HOLDER, CLUB]);
    expect(notifier.tellDelegation).toHaveBeenCalledTimes(1);
    expect(notifier.tellDelegation).toHaveBeenCalledWith({ id: CLUB, name: 'List' }, 'resumed', [
      'manager-1',
      'manager-2',
    ]);
    expect(logs.log.join('|')).toContain(
      `${LYDIA_READINESS_LOG_TAG} holder ${HOLDER} marked READY by webhook-validated (webhook); ` +
        'before: no earlier marking on record; managers told next'
    );
    // The designed transition is not an anomaly: nothing at WARN or ERROR.
    expect(logs.warn).toHaveLength(0);
    expect(logs.error).toHaveLength(0);

    for (let i = 0; i < 4; i++) {
      const again = await service.setLydiaReadiness(VENDOR, true, 'webhook-validated', {
        path: 'webhook',
      });
      expect(again.kind).toBe('replay');
    }
    // A replay releases again in its transaction - nothing left - and tells nobody.
    expect(notifier.tell).toHaveBeenCalledTimes(1);
    expect(notifier.tellDelegation).toHaveBeenCalledTimes(1);
    expect(logs.warn).toHaveLength(0);
    expect(logs.error).toHaveLength(0);
    expect(logs.debug.join('|')).toContain('replay');
  });

  it('a webhook marking with the managers notices switched off is INFO, and says the switch, not a fault', async () => {
    const logs = captureLogs();
    const off = { enabled: () => false, tell: jest.fn(async () => 0) };
    const row: Holder = { id: HOLDER, ready: false, cause: null };
    const { service } = makeReadiness(row, off);
    const outcome = await service.setLydiaReadiness(VENDOR, true, 'webhook-validated', {
      path: 'webhook',
    });
    expect(outcome).toMatchObject({ kind: 'transitioned' });
    expect(logs.warn).toHaveLength(0);
    expect(logs.error).toHaveLength(0);
    const info = logs.log.join('|');
    expect(info).toContain(`holder ${HOLDER} marked READY by webhook-validated (webhook)`);
    expect(info).toContain('before: no earlier marking on record');
    expect(info).toContain(
      'managers not notified (notices off by switch, LYDIA_PAYMENTS_NOTIFICATIONS_ENABLED)'
    );
    expect(info).not.toContain('nothing recorded at no date');
  });

  it('a revert withholds ONLY on-sale products of the holder and its APPROVED delegates, at ERROR', async () => {
    const logs = captureLogs();
    const predicate = jest.spyOn(delegation, 'approvedDelegateIds');
    const row: Holder = { id: HOLDER, ready: true, cause: 'webhook-validated' };
    const { service, manager, update, notifier } = makeReadiness(row);
    const outcome = await service.setLydiaReadiness(VENDOR, false, 'request-refused', {
      path: 'shop',
      id: 'checkout-1',
    });
    expect(outcome).toMatchObject({
      kind: 'transitioned',
      previousCause: 'webhook-validated',
    });
    expect(predicate).toHaveBeenCalledWith(manager, HOLDER);
    expect(update).toHaveBeenCalledWith('withhold', [HOLDER, CLUB]);
    const error = logs.error.join('|');
    expect(error).toContain(
      `holder ${HOLDER} reverted: request/do answered error 5 (shop checkout-1)`
    );
    expect(error).toContain('before: was marked by webhook-validated at');
    expect(error).toContain('3 on-sale product(s) withheld');
    expect(error).toContain('1 global admin(s) told');
    expect(notifier.tell).toHaveBeenCalledWith(expect.anything(), 'paused', expect.anything());
    // The delegate (a list paid through this holder) is told by its OWN notice, its shop managers.
    expect(notifier.tellDelegation).toHaveBeenCalledWith(
      { id: CLUB, name: 'List' },
      'receiver-not-ready',
      ['manager-1', 'manager-2']
    );
  });

  it('a revert writes a bell row to EVERY global admin in its own transaction, whatever the switch', async () => {
    captureLogs();
    const off = { enabled: () => false, tell: jest.fn(async () => 0) };
    const row: Holder = { id: HOLDER, ready: true, cause: 'webhook-validated' };
    const { service, manager, saved } = makeReadiness(row, off, { admins: ['admin-1', 'admin-2'] });
    await service.setLydiaReadiness(VENDOR, false, 'request-refused', { path: 'shop' });
    expect(saved.map((r) => r.recipientId)).toEqual(['admin-1', 'admin-2']);
    expect(saved[0]).toMatchObject({
      type: LYDIA_PAYMENTS_PAUSED_TYPE,
      postId: HOLDER,
      text: 'BDE',
      meta: expect.objectContaining({ cause: 'request-refused', audience: 'global-admin' }),
    });
    // The same manager as the revert's UPDATE: one transaction, so state and report commit together.
    expect(manager.save).toHaveBeenCalledTimes(1);
    // A replay of the same refusal reports nothing again.
    await service.setLydiaReadiness(VENDOR, false, 'request-refused', { path: 'shop' });
    expect(saved).toHaveLength(2);
  });

  it('error 2701 is named as such, and a revert of a holder already not ready withholds nothing', async () => {
    const logs = captureLogs();
    const blocked: Holder = { id: HOLDER, ready: true, cause: 'admin' };
    await makeReadiness(blocked).service.setLydiaReadiness(VENDOR, false, 'request-blocked', {
      path: 'form',
    });
    expect(logs.error.join('|')).toContain('error 2701');

    const already: Holder = { id: HOLDER, ready: false, cause: 'request-refused' };
    const { service, update, notifier } = makeReadiness(already);
    const outcome = await service.setLydiaReadiness(VENDOR, false, 'request-refused', {
      path: 'shop',
    });
    expect(outcome.kind).toBe('replay');
    expect(update).not.toHaveBeenCalled();
    expect(notifier.tell).not.toHaveBeenCalled();
  });

  it('a BUSINESS_VALIDATED never clears a key refusal: held, nothing written, nobody told', async () => {
    const logs = captureLogs();
    const row: Holder = { id: HOLDER, ready: false, cause: 'request-key-invalid' };
    const { service, update, notifier } = makeReadiness(row);
    const outcome = await service.setLydiaReadiness(VENDOR, true, 'webhook-validated', {
      path: 'webhook',
    });
    expect(outcome).toMatchObject({ kind: 'held-by-lydia', previousCause: 'request-key-invalid' });
    expect(row).toMatchObject({ ready: false, cause: 'request-key-invalid' });
    expect(update).not.toHaveBeenCalled();
    expect(notifier.tell).not.toHaveBeenCalled();
    expect(logs.warn.join('|')).toContain('does NOT clear');
  });

  it('a verified key finding the cause moved to request-blocked before the write clears NOTHING', async () => {
    const logs = captureLogs();
    const row: Holder = { id: HOLDER, ready: false, cause: 'request-key-invalid' };
    const { service, update, notifier } = makeReadiness(row);
    // The unlocked read still saw the key refusal; a 2701 lands before the locked write.
    const query = jest.fn(async () => {
      row.cause = 'request-blocked';
      return [{ id: HOLDER }];
    });
    (service as unknown as { assoRepo: { query: unknown } }).assoRepo.query = query;
    expect(await service.clearKeyRefusalAfterVerifiedKey(VENDOR, 'admin-1')).toBe(false);
    expect(row).toMatchObject({ ready: false, cause: 'request-blocked' });
    expect(update).not.toHaveBeenCalled();
    expect(notifier.tell).not.toHaveBeenCalled();
    expect(logs.warn.join('|')).toContain('cause moved to request-blocked');
  });

  it('the clear reads only an active not-ready holder with the key refusal, journals it as a verified key, and accuses a duplicate holder', async () => {
    const logs = captureLogs();
    const row: Holder = { id: HOLDER, ready: false, cause: 'request-key-invalid' };
    const { service, manager } = makeReadiness(row);
    const query = jest.fn(async () => [{ id: HOLDER }]);
    (service as unknown as { assoRepo: { query: unknown } }).assoRepo.query = query;
    expect(await service.clearKeyRefusalAfterVerifiedKey(VENDOR, 'admin-1')).toBe(true);
    const sql = String((query.mock.calls[0] as unknown[])[0]);
    expect(sql).toContain('"lydiaOnboardingComplete" = false');
    expect(sql).toContain(`"lydiaReadinessCause" = 'request-key-invalid'`);
    const journal = manager.query.mock.calls.find(([s]) =>
      String(s).startsWith('INSERT INTO lydia_account_events')
    );
    expect(journal?.[1]).toEqual(
      expect.arrayContaining(['manual-validation', 'key verified by Lydia'])
    );
    // Two holders of one token: nothing is cleared, and it is said.
    query.mockResolvedValueOnce([{ id: HOLDER }, { id: 'other' }]);
    row.ready = false;
    row.cause = 'request-key-invalid';
    expect(await service.clearKeyRefusalAfterVerifiedKey(VENDOR, 'admin-1')).toBe(false);
    expect(logs.warn.join('|')).toContain('2 associations hold ONE vendor token');
  });

  it('a key Lydia accepted clears a key refusal, and only that one', async () => {
    captureLogs();
    const row: Holder = { id: HOLDER, ready: false, cause: 'request-key-invalid' };
    const { service, update } = makeReadiness(row);
    const query = jest.fn(async () =>
      !row.ready && row.cause === 'request-key-invalid' ? [{ id: HOLDER }] : []
    );
    (service as unknown as { assoRepo: { query: unknown } }).assoRepo.query = query;
    expect(await service.clearKeyRefusalAfterVerifiedKey(VENDOR, 'admin-1')).toBe(true);
    expect(row).toMatchObject({ ready: true, cause: 'admin' });
    expect(update).toHaveBeenCalledWith('release', [HOLDER, CLUB]);
    // Another refusal (a blocked Business) is not a key's to clear.
    const blocked: Holder = { id: HOLDER, ready: false, cause: 'request-blocked' };
    const other = makeReadiness(blocked);
    (other.service as unknown as { assoRepo: { query: unknown } }).assoRepo.query = jest.fn(
      async () => (blocked.cause === 'request-key-invalid' ? [{ id: HOLDER }] : [])
    );
    expect(await other.service.clearKeyRefusalAfterVerifiedKey(VENDOR, 'admin-1')).toBe(false);
    expect(blocked.ready).toBe(false);
  });

  it('error 102 on an association an ADMIN marked ready: reverted, managers AND admins told once, the cause and code kept, a replay silent', async () => {
    const logs = captureLogs();
    const row: Holder = { id: HOLDER, ready: true, cause: 'admin' };
    const { service, update, notifier, saved } = makeReadiness(row, undefined, {
      admins: ['admin-1'],
    });
    const outcome = await service.setLydiaReadiness(
      VENDOR,
      false,
      'request-key-invalid',
      { path: 'form', id: 'sub-1' },
      'Token marchand invalide'
    );
    expect(outcome.kind).toBe('transitioned');
    expect(row).toMatchObject({
      ready: false,
      cause: 'request-key-invalid',
      detail: 'Token marchand invalide',
    });
    // The on-sale products stop selling, the managers and the platform admins are told.
    expect(update).toHaveBeenCalledWith('withhold', [HOLDER, CLUB]);
    expect(notifier.tell).toHaveBeenCalledTimes(1);
    expect(saved.map((r) => r.recipientId)).toEqual(['admin-1']);
    expect(saved[0]).toMatchObject({
      meta: expect.objectContaining({ cause: 'request-key-invalid', audience: 'global-admin' }),
    });
    // Accused at ERROR with the holder and Lydia's own code, never the vendor token.
    const error = logs.error.join('|');
    expect(error).toContain(`holder ${HOLDER} reverted: request/do answered error 102`);
    expect(error).not.toContain(VENDOR);
    // The next doomed request of ANOTHER payer replays: nothing written, nobody told again.
    const replay = await service.setLydiaReadiness(VENDOR, false, 'request-key-invalid', {
      path: 'form',
      id: 'sub-2',
    });
    expect(replay.kind).toBe('replay');
    expect(notifier.tell).toHaveBeenCalledTimes(1);
    expect(saved).toHaveLength(1);
  });

  it('a 2701 after an error-5 revert updates the cause, with no transition and no second notice', async () => {
    captureLogs();
    const row: Holder = { id: HOLDER, ready: false, cause: 'request-refused' };
    const { service, update, notifier, saved } = makeReadiness(row);
    const outcome = await service.setLydiaReadiness(VENDOR, false, 'request-blocked', {
      path: 'form',
    });
    expect(outcome.kind).toBe('replay');
    expect(row.cause).toBe('request-blocked');
    expect(update).not.toHaveBeenCalled();
    expect(notifier.tell).not.toHaveBeenCalled();
    expect(saved).toHaveLength(0);
  });

  it.each(['request-refused', 'request-blocked'])(
    'an unsigned VALIDATED CLEARS %s (owner, 2026-12-10): a transition, a WARN naming the earlier cause, managers told nothing',
    async (cause) => {
      const logs = captureLogs();
      const row: Holder = { id: HOLDER, ready: false, cause, detail: 'Ce lieu est bloque' };
      const { service, notifier, update } = makeReadiness(row);
      const outcome = await service.setLydiaReadiness(VENDOR, true, 'webhook-validated', {
        path: 'webhook',
      });
      expect(outcome).toMatchObject({
        kind: 'transitioned',
        associationId: HOLDER,
        previousCause: cause,
      });
      expect(row).toMatchObject({ ready: true, cause: 'webhook-validated', detail: null });
      expect(update).toHaveBeenCalledWith('release', [HOLDER, CLUB]);
      // Bounded by durable state: the clear remembers the refusal and tells the managers nothing.
      expect(row.clearedRefusal).toBe(cause);
      expect(notifier.tell).not.toHaveBeenCalled();
      const warn = logs.warn.join('|');
      expect(warn).toContain(`CLEARED Lydia's own ${cause}`);
      expect(warn).toContain('2026-10-01T00:00:00.000Z');
      expect(warn).not.toContain(VENDOR);
      // A replay of the same VALIDATED writes nothing and tells nobody again.
      notifier.tell.mockClear();
      await expect(
        service.setLydiaReadiness(VENDOR, true, 'webhook-validated', { path: 'webhook' })
      ).resolves.toMatchObject({ kind: 'replay' });
      expect(notifier.tell).not.toHaveBeenCalled();
    }
  );

  it('journals a refusal with Lydia code and sentence, and a manual validation with its actor', async () => {
    captureLogs();
    const row: Holder = { id: HOLDER, ready: true, cause: 'webhook-validated' };
    const { service, manager } = makeReadiness(row);
    const journaled = () =>
      manager.query.mock.calls
        .filter(([sql]) => String(sql).startsWith('INSERT INTO lydia_account_events'))
        .map(([, params]) => params as unknown[]);
    await service.setLydiaReadiness(
      VENDOR,
      false,
      'request-refused',
      { path: 'shop' },
      'Pas de provider'
    );
    expect(journaled()).toEqual([
      [VENDOR, HOLDER, 'readiness-refused', 'request-refused', '5', 'Pas de provider', null, null],
    ]);
    await service.setLydiaReadiness(VENDOR, true, 'admin', { path: 'admin', actor: 'admin-7' });
    expect(journaled()[1]).toEqual([
      VENDOR,
      HOLDER,
      'manual-validation',
      'admin',
      null,
      null,
      'admin-7',
      null,
    ]);
  });

  it('a forged VALIDATED and a real refusal cycle tells the managers and the admins nothing the second time', async () => {
    captureLogs();
    const row: Holder = { id: HOLDER, ready: true, cause: 'webhook-validated' };
    const { service, notifier, manager } = makeReadiness(row);
    const adminBells = (): number =>
      manager.query.mock.calls.filter(([sql]) =>
        String(sql).includes('FROM users WHERE admin = true')
      ).length;
    // The first real refusal: paused, one bell.
    await service.setLydiaReadiness(VENDOR, false, 'request-refused', { path: 'shop' }, 'bloque');
    expect(notifier.tell).toHaveBeenCalledTimes(1);
    expect(adminBells()).toBe(1);
    // A VALIDATED clears it (nobody told), a real request is refused again (same cause): nobody told.
    for (let cycle = 0; cycle < 3; cycle++) {
      await service.setLydiaReadiness(VENDOR, true, 'webhook-validated', { path: 'webhook' });
      await service.setLydiaReadiness(VENDOR, false, 'request-refused', { path: 'shop' }, 'bloque');
    }
    expect(row).toMatchObject({
      ready: false,
      cause: 'request-refused',
      clearedRefusal: 'request-refused',
    });
    expect(notifier.tell).toHaveBeenCalledTimes(1);
    expect(adminBells()).toBe(1);
    // ANOTHER cause is news: told again, and the memory is dropped.
    await service.setLydiaReadiness(VENDOR, true, 'webhook-validated', { path: 'webhook' });
    await service.setLydiaReadiness(VENDOR, false, 'request-blocked', { path: 'shop' }, 'bloque');
    expect(notifier.tell).toHaveBeenCalledTimes(2);
    expect(notifier.tell).toHaveBeenLastCalledWith({ id: HOLDER, name: 'BDE' }, 'paused', [
      'manager-1',
      'manager-2',
    ]);
    expect(adminBells()).toBe(2);
    // The admin's hand validation is heard, and forgets the memory.
    await service.setLydiaReadiness(VENDOR, true, 'admin', { path: 'admin' });
    expect(notifier.tell).toHaveBeenCalledTimes(3);
    expect(notifier.tell).toHaveBeenLastCalledWith({ id: HOLDER, name: 'BDE' }, 'active', [
      'manager-1',
      'manager-2',
    ]);
    expect(row.clearedRefusal).toBeNull();
  });

  it('the detail is capped on a code-point boundary', () => {
    expect(Array.from(cleanLydiaRefusalDetail('😀'.repeat(400)) ?? '')).toHaveLength(300);
  });

  it("a refusal stores Lydia's sentence with its cause, cleaned and capped, and a new sentence refreshes it with no second notice", async () => {
    captureLogs();
    const row: Holder = { id: HOLDER, ready: true, cause: 'webhook-validated' };
    const { service, notifier } = makeReadiness(row);
    await service.setLydiaReadiness(
      VENDOR,
      false,
      'request-refused',
      { path: 'shop' },
      "  Ce lieu d'activite\u0000est temporairement bloque  "
    );
    expect(row).toMatchObject({
      ready: false,
      cause: 'request-refused',
      detail: "Ce lieu d'activite est temporairement bloque",
    });
    expect(notifier.tell).toHaveBeenCalledTimes(1);
    expect(notifier.tell).toHaveBeenLastCalledWith({ id: HOLDER, name: 'BDE' }, 'paused', [
      'manager-1',
      'manager-2',
    ]);
    // Another sentence on the same cause: stored, no transition, no second notice.
    await service.setLydiaReadiness(
      VENDOR,
      false,
      'request-refused',
      { path: 'form' },
      'x'.repeat(900)
    );
    expect(row.detail).toBe('x'.repeat(300));
    expect(notifier.tell).toHaveBeenCalledTimes(1);
    // No sentence carried: nothing readable is stored.
    await service.setLydiaReadiness(VENDOR, false, 'request-refused', { path: 'form' });
    expect(row.detail).toBeNull();
  });

  it('no holder, or two (never guessed), writes nothing', async () => {
    const logs = captureLogs();
    const none = makeReadiness(null);
    await expect(
      none.service.setLydiaReadiness(VENDOR, true, 'webhook-validated', { path: 'webhook' })
    ).resolves.toEqual({ kind: 'no-holder' });
    const two = makeReadiness({ id: HOLDER, ready: false, cause: null, holders: 2 });
    await expect(
      two.service.setLydiaReadiness(VENDOR, true, 'webhook-validated', { path: 'webhook' })
    ).resolves.toEqual({ kind: 'no-holder' });
    expect(two.manager.query).toHaveBeenCalledTimes(1);
    expect(logs.error.join('|')).toContain('2 associations hold ONE vendor token');
  });

  it('no holder for the token of a PENDING enrolment is its own outcome (the route answers 503)', async () => {
    captureLogs();
    const { service } = makeReadiness(null, undefined, { pendingTokens: [VENDOR] });
    await expect(
      service.setLydiaReadiness(VENDOR, true, 'webhook-validated', { path: 'webhook' })
    ).resolves.toEqual({ kind: 'no-holder-enrolment-in-flight' });
  });

  it('any OTHER unknown token is plain no-holder at WARN, even with an enrolment pending elsewhere', async () => {
    const logs = captureLogs();
    const { service } = makeReadiness(null, undefined, {
      pendingTokens: ['another-pending-token'],
    });
    await expect(
      service.setLydiaReadiness(VENDOR, true, 'webhook-validated', { path: 'webhook' })
    ).resolves.toEqual({ kind: 'no-holder' });
    expect(logs.error).toEqual([]);
    expect(logs.warn.join('|')).toContain('no association holds the vendor token');
  });

  it('with the kill switch OFF, a transition writes no Lydia notice and says so; the delegate is still told', async () => {
    const logs = captureLogs();
    const notifications = { createNotifications: jest.fn() };
    const push = { notifyContent: jest.fn() };
    const real = new LydiaPaymentsNotifier(notifications as never, push as never);
    jest.spyOn(real, 'enabled').mockReturnValue(false);
    const { service } = makeReadiness({ id: HOLDER, ready: false, cause: null }, real as never, {
      withheld: [],
    });
    await service.setLydiaReadiness(VENDOR, true, 'admin', { path: 'admin', id: HOLDER });
    // No Lydia notice for the holder's payout managers...
    const types = notifications.createNotifications.mock.calls.map(([n]) => n.type);
    expect(types.filter((t: string) => t.startsWith('lydia_'))).toEqual([]);
    // Said once, at INFO: the switch is a designed state, not an anomaly.
    expect(logs.log.join('|')).toContain(
      'notices off by switch, LYDIA_PAYMENTS_NOTIFICATIONS_ENABLED'
    );
    expect(logs.warn).toEqual([]);
    // ...but the delegate collects again, products or none: its OWN notice is not behind the
    // switch (owner review of #2967).
    expect(types).toEqual(['delegation_resumed']);
    expect(push.notifyContent).toHaveBeenCalled();
  });

  it('a notice that cannot be written leaves the committed state and is an ERROR, not a throw', async () => {
    const logs = captureLogs();
    const notifier = {
      enabled: () => true,
      tell: jest.fn(async () => Promise.reject(new Error('db down'))),
    };
    const row: Holder = { id: HOLDER, ready: false, cause: null };
    const { service } = makeReadiness(row, notifier as never);
    await expect(
      service.setLydiaReadiness(VENDOR, true, 'admin', { path: 'admin' })
    ).resolves.toMatchObject({ kind: 'transitioned' });
    expect(row.ready).toBe(true);
    expect(logs.error.join('|')).toContain('could not be written');
  });

  it('revertLydiaReadinessAfterRefusal never throws: the payer`s refusal is the answer', async () => {
    const logs = captureLogs();
    const { service } = makeReadiness(null);
    jest.spyOn(service, 'setLydiaReadiness').mockRejectedValue(new Error('db down'));
    await expect(
      service.revertLydiaReadinessAfterRefusal(VENDOR, 'request-refused', {
        path: 'shop',
        id: 'c',
      })
    ).resolves.toBe(false);
    expect(logs.error.join('|')).toContain('FAILED - the holder still reads ready');
  });
});

describe('markLydiaReady owes no release after the commit', () => {
  // Owner review of #2967 (2026-11-03): the release runs INSIDE `setLydiaReadiness`'s transaction,
  // replays included, so the products path only forwards the outcome.
  it('forwards every outcome and releases nothing itself', async () => {
    const set = jest
      .fn()
      .mockResolvedValueOnce({ kind: 'transitioned', associationId: HOLDER })
      .mockResolvedValueOnce({ kind: 'replay', associationId: HOLDER });
    const products = Object.assign(Object.create(ProductsService.prototype) as object, {
      associationsService: { setLydiaReadiness: set },
      logger: new Logger('ProductsService'),
    }) as unknown as ProductsService;
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const release = jest.spyOn(products, 'releaseWithheldProducts');
    await expect(
      products.markLydiaReady(VENDOR, 'webhook-validated', { path: 'webhook' })
    ).resolves.toMatchObject({ kind: 'transitioned' });
    await expect(
      products.markLydiaReady(VENDOR, 'admin', { path: 'admin' })
    ).resolves.toMatchObject({ kind: 'replay' });
    expect(set).toHaveBeenCalledWith(VENDOR, true, 'webhook-validated', { path: 'webhook' });
    expect(release).not.toHaveBeenCalled();
  });
});

describe('AssociationsService - the enrolment-in-flight marker', () => {
  /** `pending`: a bridge whose historical account collects holds `linked` as its ENROLLED one. */
  function makeClaim(state: {
    exists: boolean;
    linked: string | null;
    startedAt: Date | null;
    pending?: boolean;
  }) {
    const assoRepo = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('AS managed, b.state')) {
          return state.exists
            ? [
                {
                  managed: state.linked,
                  state: state.pending ? 'historical' : null,
                  startedAt: state.startedAt,
                },
              ]
            : [];
        }
        if (sql.includes('"lydiaEnrolmentStartedAt" = now()')) {
          const free = state.exists && !state.linked && !state.startedAt;
          if (free) state.startedAt = new Date();
          return free ? [[{ id: HOLDER }], 1] : [[], 0];
        }
        if (sql.includes('"lydiaEnrolmentStartedAt" = NULL')) {
          state.startedAt = null;
          return [[], 1];
        }
        throw new Error(`unexpected SQL: ${sql}`);
      }),
      findOne: jest.fn(async () =>
        state.exists
          ? { id: HOLDER, lydiaAccountId: state.linked, lydiaEnrolmentStartedAt: state.startedAt }
          : null
      ),
    };
    return Object.assign(Object.create(AssociationsService.prototype) as object, {
      assoRepo,
      logger: new Logger('AssociationsService'),
    }) as unknown as AssociationsService;
  }

  it('one claim wins; the second is the typed 409 IN_FLIGHT until the marker is released', async () => {
    captureLogs();
    const state = { exists: true, linked: null, startedAt: null };
    const service = makeClaim(state);
    await expect(service.claimLydiaEnrolment(HOLDER)).resolves.toBeUndefined();
    await expect(service.claimLydiaEnrolment(HOLDER)).rejects.toMatchObject({
      status: 409,
      response: { code: LYDIA_ENROLMENT_IN_FLIGHT },
    });
    await service.releaseLydiaEnrolment(HOLDER, 'refused');
    await expect(service.claimLydiaEnrolment(HOLDER)).resolves.toBeUndefined();
  });

  it('a linked Business is ALREADY_LINKED, an unknown association a 404', async () => {
    captureLogs();
    await expect(
      makeClaim({ exists: true, linked: VENDOR, startedAt: null }).claimLydiaEnrolment(HOLDER)
    ).rejects.toMatchObject({ status: 409, response: { code: LYDIA_ACCOUNT_ALREADY_LINKED } });
    await expect(
      makeClaim({ exists: false, linked: null, startedAt: null }).claimLydiaEnrolment(HOLDER)
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a bridge whose enrolled Business waits for Lydia is the typed PENDING_VALIDATION, nothing claimed', async () => {
    const logs = captureLogs();
    const state = { exists: true, linked: VENDOR, startedAt: null, pending: true };
    await expect(makeClaim(state).claimLydiaEnrolment(HOLDER)).rejects.toMatchObject({
      status: 409,
      response: { code: LYDIA_BUSINESS_PENDING_VALIDATION },
    });
    expect(state.startedAt).toBeNull();
    expect(logs.warn.join('|')).toContain(LYDIA_BRIDGE_LOG_TAG);
  });
});

/**
 * An in-memory association row and its Responsable rows, answering the SQL the claim and the record
 * of the Responsable step send (`lydia-cashier-claim.ts` and `AssociationsService`). One fake for
 * both, so a test can claim, record and release against the same state.
 */
type Cashier = {
  id: string;
  userId: string;
  vendorToken: string;
  phoneSealed: string | null;
  phoneEnd: string | null;
  removedAt: Date | null;
  confirmed?: boolean;
  previousPhoneSealed?: string | null;
  previousPhoneEnd?: string | null;
  /** Absent: the Responsable. */
  role?: string;
};
type Asso = { linked: string | null; startedAt: Date | null; token: string | null };

function makeResponsableService(
  asso: Asso,
  rows: Cashier[],
  opts: { member?: boolean; insertFails?: boolean; traces?: string[] } = {}
) {
  /** The sealed numbers of `lydia_cashier_add_attempts` still held. */
  const traces = [...(opts.traces ?? [])];
  const live = (vendor?: unknown) =>
    rows.filter(
      (r) =>
        r.removedAt === null &&
        (r.role ?? 'responsable') === 'responsable' &&
        (vendor === undefined || r.vendorToken === vendor)
    );
  const others = (vendor: unknown) =>
    rows.filter(
      (r) =>
        r.removedAt === null &&
        (r.role ?? 'responsable') !== 'responsable' &&
        r.vendorToken === vendor
    );
  const query = jest.fn(async (sql: string, params: unknown[]): Promise<unknown> => {
    if (sql.includes('WHERE a.id = $1 FOR UPDATE OF a')) {
      return [{ vendorToken: asso.linked, startedAt: asso.startedAt, claimToken: asso.token }];
    }
    if (sql.includes('"lydiaResponsableStartedAt" = now(), "lydiaCashierClaimToken" = $2')) {
      asso.startedAt = new Date();
      asso.token = params[1] as string;
      return [];
    }
    if (sql.includes('"lydiaResponsableStartedAt" = NULL, "lydiaCashierClaimToken" = NULL')) {
      if (asso.token === null || asso.token !== params[1]) return [];
      asso.startedAt = null;
      asso.token = null;
      return [{ id: HOLDER }];
    }
    if (sql.includes(`role <> 'responsable'`)) {
      return others(params[1]).map((r) => ({
        phoneSealed: r.phoneSealed,
        previousPhoneSealed: r.previousPhoneSealed ?? null,
      }));
    }
    if (sql.includes('SELECT "userId", "phoneSealed", "previousPhoneSealed" FROM lydia_cashiers')) {
      return live(params[1]).map((r) => ({
        userId: r.userId,
        phoneSealed: r.phoneSealed,
        previousPhoneSealed: r.previousPhoneSealed ?? null,
      }));
    }
    if (sql.includes('SELECT id, "userId", "vendorToken", "phoneSealed"')) {
      return live().map((r) => ({
        ...r,
        previousPhoneSealed: r.previousPhoneSealed ?? null,
        previousPhoneEnd: r.previousPhoneEnd ?? null,
      }));
    }
    if (sql.includes('SET "removedAt" = now()')) {
      const r = rows.find((c) => c.id === params[0])!;
      Object.assign(r, {
        removedAt: new Date(),
        phoneSealed: null,
        phoneEnd: null,
        previousPhoneSealed: null,
        previousPhoneEnd: null,
      });
      return [];
    }
    if (sql.includes('"previousPhoneSealed" = "phoneSealed"')) {
      const r = rows.find((c) => c.id === params[0])!;
      Object.assign(r, {
        previousPhoneSealed: r.phoneSealed,
        previousPhoneEnd: r.phoneEnd,
        phoneSealed: params[1] as string,
        phoneEnd: params[2] as string,
        confirmed: true,
      });
      return [];
    }
    if (sql.includes('SET "previousPhoneSealed" = $2')) {
      const r = rows.find((c) => c.id === params[0])!;
      Object.assign(r, { previousPhoneSealed: params[1], previousPhoneEnd: params[2] });
      return [];
    }
    if (sql.includes('"confirmedAt" = CASE WHEN $3')) {
      const r = rows.find((c) => c.id === params[0])!;
      if (params[2] === true) r.confirmed = true;
      return [];
    }
    if (sql.includes('INSERT INTO lydia_cashiers')) {
      if (opts.insertFails) throw Object.assign(new Error('duplicate key'), { code: '23505' });
      const id = `row-${rows.length + 1}`;
      rows.push({
        id,
        vendorToken: params[1] as string,
        userId: params[2] as string,
        phoneSealed: params[3] as string,
        phoneEnd: params[4] as string,
        removedAt: null,
        confirmed: params[6] === true,
      });
      return [{ id }];
    }
    if (sql.includes('FROM lydia_cashiers c LEFT JOIN users u')) {
      return live(params[1]).map((r) => ({
        userId: r.userId,
        phoneEnd: r.phoneEnd,
        confirmed: r.confirmed !== false,
        displayName: 'Ada',
      }));
    }
    if (sql.includes('FROM lydia_cashier_add_attempts') && sql.startsWith('SELECT')) {
      return traces.map((phoneSealed, i) => ({
        id: `trace-${i}`,
        userId: 'someone',
        phoneSealed,
        readDone: true,
      }));
    }
    if (sql.startsWith('DELETE FROM lydia_cashier_add_attempts')) {
      // By id, as the statement asks: `trace-<index>` of the list as it was read.
      const gone = params[0] as string[];
      const kept = traces.filter((_, i) => !gone.includes(`trace-${i}`));
      traces.splice(0, traces.length, ...kept);
      return [];
    }
    throw new Error(`unexpected SQL: ${sql}`);
  });
  const assoRepo = {
    query,
    manager: {
      // The real transaction rolls back on a throw; a test that needs that asserts no write came first.
      transaction: async (fn: (m: { query: typeof query }) => unknown) => fn({ query }),
    },
  };
  const service = Object.assign(Object.create(AssociationsService.prototype) as object, {
    assoRepo,
    logger: new Logger('AssociationsService'),
  }) as unknown as AssociationsService;
  jest.spyOn(service, 'isMember').mockImplementation(async () => opts.member ?? true);
  return { service, query, traces };
}

/** A claim taken on `asso`, as the step's record then carries it. */
function claimed(asso: Asso): string {
  asso.startedAt = new Date();
  asso.token = '7d0c3b1a-5e2f-4a6b-9c8d-0e1f2a3b4c5d';
  return asso.token;
}

describe('AssociationsService.recordLydiaResponsable - the phone sealed, its end alone readable', () => {
  let saved: string | undefined;
  beforeAll(() => {
    saved = process.env[SECRET_BOX_ENV];
    process.env[SECRET_BOX_ENV] = SECRET;
  });
  afterAll(() => {
    if (saved === undefined) delete process.env[SECRET_BOX_ENV];
    else process.env[SECRET_BOX_ENV] = saved;
  });

  const free = (): Asso => ({ linked: VENDOR, startedAt: null, token: null });
  const body = (
    claimToken: string,
    userId = 'user-1',
    phone = PHONE,
    confirmed: unknown = true
  ) => ({
    vendorToken: VENDOR,
    userId,
    phone,
    addedByUserId: 'treasurer-1',
    confirmed,
    claimToken,
  });
  /** Records `phone` for `userId` under a fresh claim. */
  const record = (
    service: AssociationsService,
    asso: Asso,
    phone = PHONE,
    confirmed: unknown = true,
    userId = 'user-1'
  ) => service.recordLydiaResponsable(HOLDER, body(claimed(asso), userId, phone, confirmed));

  it('ends the trace of the number it records, whoever the add was for', async () => {
    captureLogs();
    const asso = free();
    const other = sealSecret(LYDIA_CASHIER_PHONE_PURPOSE, HOLDER, '+33600000042');
    const { service, traces } = makeResponsableService(asso, [], {
      traces: [sealSecret(LYDIA_CASHIER_PHONE_PURPOSE, HOLDER, PHONE), other],
    });
    await record(service, asso);
    expect(traces).toEqual([other]);
  });

  it('stores the phone SEALED, answers and logs its last two digits only, and clears the claim', async () => {
    const logs = captureLogs();
    const rows: Cashier[] = [];
    const asso = free();
    const { service } = makeResponsableService(asso, rows);
    const recorded = await record(service, asso);
    expect(recorded).toEqual({
      view: { userId: 'user-1', name: 'Ada', phoneEnd: '78', confirmed: true },
      cashierId: 'row-1',
      removeOther: false,
    });
    expect(rows).toHaveLength(1);
    expect(asso).toMatchObject({ startedAt: null, token: null });
    expect(rows[0].phoneSealed).not.toContain('612345678');
    expect(openSecret(LYDIA_CASHIER_PHONE_PURPOSE, HOLDER, rows[0].phoneSealed!)).toBe(PHONE);
    expect(() => openSecret(LYDIA_CASHIER_PHONE_PURPOSE, CLUB, rows[0].phoneSealed!)).toThrow(
      'authentication failed'
    );
    const all = Object.values(logs).flat().join('|');
    expect(all).not.toContain('612345678');
    expect(all).toContain('phone ending 78');
  });

  it('a record whose claim token is not the association`s is the typed CLAIM_LOST, nothing written, the other claim kept', async () => {
    captureLogs();
    const rows: Cashier[] = [];
    const asso = free();
    const { service } = makeResponsableService(asso, rows);
    claimed(asso);
    asso.token = '11111111-2222-4333-8444-555555555555';
    await expect(
      service.recordLydiaResponsable(HOLDER, body('7d0c3b1a-5e2f-4a6b-9c8d-0e1f2a3b4c5d'))
    ).rejects.toMatchObject({ status: 409, response: { code: LYDIA_CASHIER_CLAIM_LOST } });
    expect(rows).toHaveLength(0);
    expect(asso.token).toBe('11111111-2222-4333-8444-555555555555');
  });

  it('a body without a claim token is a 400', async () => {
    captureLogs();
    const asso = free();
    const { service } = makeResponsableService(asso, []);
    await expect(
      service.recordLydiaResponsable(HOLDER, { ...body('x'), claimToken: undefined })
    ).rejects.toMatchObject({ status: 400 });
  });

  it('another person is ALREADY_SET', async () => {
    captureLogs();
    const rows: Cashier[] = [];
    const asso = free();
    const { service } = makeResponsableService(asso, rows);
    await record(service, asso);
    await expect(record(service, asso, PHONE, true, 'user-2')).rejects.toMatchObject({
      status: 409,
      response: { code: LYDIA_RESPONSABLE_ALREADY_SET },
    });
    expect(asso.token).toBeNull();
  });

  it('a CONFIRMED new number becomes the live one, the old one kept sealed as the other number to remove', async () => {
    const logs = captureLogs();
    const rows: Cashier[] = [];
    const asso = free();
    const { service } = makeResponsableService(asso, rows);
    await record(service, asso);
    const sealedBefore = rows[0].phoneSealed;
    await expect(record(service, asso, OTHER)).resolves.toMatchObject({
      view: { phoneEnd: '99' },
      cashierId: 'row-1',
      removeOther: true,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      phoneEnd: '99',
      previousPhoneEnd: '78',
      previousPhoneSealed: sealedBefore,
    });
    expect(openSecret(LYDIA_CASHIER_PHONE_PURPOSE, HOLDER, rows[0].phoneSealed!)).toBe(OTHER);
    // A THIRD number while the other one is tracked is refused, nothing replaced.
    await expect(record(service, asso, '+33600000011')).rejects.toMatchObject({
      status: 409,
      response: { code: LYDIA_RESPONSABLE_PHONE_LOCKED },
    });
    expect(rows[0]).toMatchObject({ phoneEnd: '99', previousPhoneSealed: sealedBefore });
    expect(asso.token).toBeNull();
    // The CURRENT number again (a re-sent SMS) replaces nothing and asks no removal.
    await expect(record(service, asso, OTHER)).resolves.toMatchObject({
      view: { phoneEnd: '99' },
      removeOther: false,
    });
    expect(Object.values(logs).flat().join('|')).not.toContain('600000099');
  });

  it('a new number Lydia did NOT confirm: the old number stays the live one, the new one only tracked', async () => {
    captureLogs();
    const rows: Cashier[] = [];
    const asso = free();
    const { service } = makeResponsableService(asso, rows);
    await record(service, asso);
    const sealedBefore = rows[0].phoneSealed;
    await expect(record(service, asso, OTHER, false)).resolves.toMatchObject({
      view: { phoneEnd: '78', confirmed: true },
      removeOther: false,
    });
    expect(rows[0]).toMatchObject({
      phoneSealed: sealedBefore,
      phoneEnd: '78',
      previousPhoneEnd: '99',
    });
    expect(openSecret(LYDIA_CASHIER_PHONE_PURPOSE, HOLDER, rows[0].previousPhoneSealed!)).toBe(
      OTHER
    );
    expect(asso.token).toBeNull();
    // Retrying the same new number, confirmed this time, completes the change.
    await expect(record(service, asso, OTHER)).resolves.toMatchObject({
      view: { phoneEnd: '99' },
      removeOther: true,
    });
    expect(rows[0]).toMatchObject({ phoneEnd: '99', previousPhoneSealed: sealedBefore });
  });

  it('going BACK to the other number: confirmed, the two swap and the new one is removed next; not confirmed, nothing changes', async () => {
    captureLogs();
    const rows: Cashier[] = [];
    const asso = free();
    const { service } = makeResponsableService(asso, rows);
    await record(service, asso);
    await record(service, asso, OTHER);
    const [oldSealed, newSealed] = [rows[0].previousPhoneSealed, rows[0].phoneSealed];
    await expect(record(service, asso, PHONE, false)).resolves.toMatchObject({
      view: { phoneEnd: '99' },
      removeOther: false,
    });
    expect(rows[0]).toMatchObject({ phoneSealed: newSealed, previousPhoneSealed: oldSealed });
    await expect(record(service, asso, PHONE)).resolves.toMatchObject({
      view: { phoneEnd: '78' },
      removeOther: true,
    });
    expect(rows[0]).toMatchObject({
      phoneEnd: '78',
      previousPhoneEnd: '99',
      previousPhoneSealed: newSealed,
    });
    expect(openSecret(LYDIA_CASHIER_PHONE_PURPOSE, HOLDER, rows[0].phoneSealed!)).toBe(PHONE);
  });

  it('an UNCONFIRMED row (added, read-back failed) guards the one-Responsable rule, and the same-number resend confirms it', async () => {
    const logs = captureLogs();
    const rows: Cashier[] = [];
    const asso = free();
    const { service } = makeResponsableService(asso, rows);
    await expect(record(service, asso, PHONE, false)).resolves.toMatchObject({
      view: { phoneEnd: '78', confirmed: false },
    });
    expect(asso.token).toBeNull();
    expect(logs.error.join('|')).toContain('UNCONFIRMED');
    expect(Object.values(logs).flat().join('|')).not.toContain('612345678');
    await expect(record(service, asso, PHONE, true, 'user-2')).rejects.toMatchObject({
      status: 409,
      response: { code: LYDIA_RESPONSABLE_ALREADY_SET },
    });
    await expect(record(service, asso)).resolves.toMatchObject({ view: { confirmed: true } });
    expect(rows).toHaveLength(1);
  });

  it.each([
    ['absent', undefined],
    ['not a boolean', 'yes'],
  ])(
    'a `confirmed` %s is the typed 400 CONFIRMED_REQUIRED, nothing written, the claim released',
    async (_what, value) => {
      captureLogs();
      const rows: Cashier[] = [];
      const asso = free();
      const { service } = makeResponsableService(asso, rows);
      // Built by hand: a default parameter would turn `undefined` into `true`.
      const input = { ...body(claimed(asso)), confirmed: value };
      await expect(service.recordLydiaResponsable(HOLDER, input)).rejects.toMatchObject({
        status: 400,
        response: { code: LYDIA_CASHIER_CONFIRMED_REQUIRED },
      });
      expect(rows).toHaveLength(0);
      expect(asso.token).toBeNull();
    }
  );

  it.each([
    ['current', 'phoneSealed'],
    ['other', 'previousPhoneSealed'],
  ] as const)(
    'a number another live cashier holds as its %s number is PHONE_IN_USE, nothing written, the claim released',
    async (_what, slot) => {
      const logs = captureLogs();
      const vendeur: Cashier = {
        id: 'v1',
        userId: 'user-9',
        vendorToken: VENDOR,
        phoneSealed: sealSecret(LYDIA_CASHIER_PHONE_PURPOSE, HOLDER, '+33600000055'),
        phoneEnd: '55',
        removedAt: null,
        role: 'vendeur',
      };
      vendeur[slot] = sealSecret(LYDIA_CASHIER_PHONE_PURPOSE, HOLDER, OTHER);
      const rows: Cashier[] = [vendeur];
      const asso = free();
      const { service } = makeResponsableService(asso, rows);
      await expect(record(service, asso, OTHER)).rejects.toMatchObject({
        status: 409,
        response: { code: LYDIA_CASHIER_PHONE_IN_USE },
      });
      expect(rows).toHaveLength(1);
      expect(asso.token).toBeNull();
      // At the record: an ERROR, nothing recorded.
      expect(
        logs.error.some((l) =>
          l.includes('number already held by another cashier row - not recorded')
        )
      ).toBe(true);
    }
  );

  it('a concurrent insert refused by the unique index is the typed ALREADY_SET, never a bare 500', async () => {
    captureLogs();
    const asso = free();
    const { service } = makeResponsableService(asso, [], { insertFails: true });
    await expect(record(service, asso)).rejects.toMatchObject({
      status: 409,
      response: { code: LYDIA_RESPONSABLE_ALREADY_SET },
    });
    expect(asso.token).toBeNull();
  });

  it('a row of an EARLIER Business is closed, its phones cleared', async () => {
    captureLogs();
    const rows: Cashier[] = [
      {
        id: 'old',
        userId: 'user-9',
        vendorToken: 'an-earlier-business',
        phoneSealed: 'sealed',
        phoneEnd: '11',
        removedAt: null,
        previousPhoneSealed: 'sealed-too',
        previousPhoneEnd: '22',
      },
    ];
    const asso = free();
    const { service } = makeResponsableService(asso, rows);
    await record(service, asso);
    expect(rows[0]).toMatchObject({ phoneSealed: null, phoneEnd: null, previousPhoneSealed: null });
    expect(rows[0].removedAt).not.toBeNull();
    expect(rows[1]).toMatchObject({ userId: 'user-1', vendorToken: VENDOR, removedAt: null });
  });

  it('the Business changed meanwhile: the typed BUSINESS_CHANGED, nothing written, claim released', async () => {
    captureLogs();
    const rows: Cashier[] = [];
    const asso: Asso = { linked: 'another-business', startedAt: null, token: null };
    const { service } = makeResponsableService(asso, rows);
    await expect(record(service, asso)).rejects.toMatchObject({
      status: 409,
      response: { code: LYDIA_BUSINESS_CHANGED },
    });
    expect(rows).toHaveLength(0);
    expect(asso.token).toBeNull();
  });
});

describe('AssociationsService.claimLydiaResponsable - the checks and the claim of the step', () => {
  let saved: string | undefined;
  beforeAll(() => {
    saved = process.env[SECRET_BOX_ENV];
    process.env[SECRET_BOX_ENV] = SECRET;
  });
  afterAll(() => {
    if (saved === undefined) delete process.env[SECRET_BOX_ENV];
    else process.env[SECRET_BOX_ENV] = saved;
  });

  const free = (linked: string | null = VENDOR): Asso => ({ linked, startedAt: null, token: null });
  const responsable = (
    phone = PHONE,
    previous: string | null = null,
    userId = 'user-1'
  ): Cashier => ({
    id: 'row-1',
    userId,
    vendorToken: VENDOR,
    phoneSealed: sealSecret(LYDIA_CASHIER_PHONE_PURPOSE, HOLDER, phone),
    phoneEnd: phone.slice(-2),
    removedAt: null,
    previousPhoneSealed: previous && sealSecret(LYDIA_CASHIER_PHONE_PURPOSE, HOLDER, previous),
    previousPhoneEnd: previous?.slice(-2) ?? null,
  });
  const change = { mode: 'add' as const, allowNumberChange: true };

  it('one claim wins and answers a token; the second is the typed 409 RESPONSABLE_IN_FLIGHT', async () => {
    captureLogs();
    const asso = free();
    const { service } = makeResponsableService(asso, []);
    const first = await service.claimLydiaResponsable(HOLDER, 'user-1', PHONE);
    expect(first).toMatchObject({ vendorToken: VENDOR, claimed: true, phoneMatches: true });
    expect(first.claimToken).toBe(asso.token);
    expect(first.claimToken).toMatch(/^[0-9a-f-]{36}$/);
    await expect(service.claimLydiaResponsable(HOLDER, 'user-1', PHONE)).rejects.toMatchObject({
      status: 409,
      response: { code: LYDIA_RESPONSABLE_IN_FLIGHT },
    });
  });

  it('a release clears the claim only with ITS token', async () => {
    captureLogs();
    const asso = free();
    const { service } = makeResponsableService(asso, []);
    const { claimToken } = await service.claimLydiaResponsable(HOLDER, 'user-1', PHONE);
    await expect(
      service.releaseLydiaResponsable(HOLDER, '11111111-2222-4333-8444-555555555555')
    ).resolves.toBe(false);
    expect(asso.token).toBe(claimToken);
    await expect(service.releaseLydiaResponsable(HOLDER, claimToken!)).resolves.toBe(true);
    expect(asso).toMatchObject({ startedAt: null, token: null });
  });

  it('the live Responsable with ANOTHER number and no number change asked is NOT claimed; its own number is a resend', async () => {
    const logs = captureLogs();
    const asso = free();
    const { service } = makeResponsableService(asso, [responsable()]);
    await expect(service.claimLydiaResponsable(HOLDER, 'user-1', OTHER)).resolves.toMatchObject({
      currentUserId: 'user-1',
      phoneMatches: false,
      numberChange: false,
      claimed: false,
      claimToken: null,
    });
    expect(asso.token).toBeNull();
    await expect(service.claimLydiaResponsable(HOLDER, 'user-1', PHONE)).resolves.toMatchObject({
      phoneMatches: true,
      claimed: true,
    });
    expect(Object.values(logs).flat().join('|')).not.toContain('612345678');
  });

  it('a number change is claimed while no other number is tracked, or when the number asked IS the other one', async () => {
    captureLogs();
    for (const [rows, phone] of [
      [[responsable()], OTHER],
      [[responsable(OTHER, PHONE)], PHONE],
    ] as const) {
      const asso = free();
      const { service } = makeResponsableService(asso, [...rows]);
      await expect(
        service.claimLydiaResponsable(HOLDER, 'user-1', phone, change)
      ).resolves.toMatchObject({ numberChange: true, claimed: true });
    }
  });

  it('a THIRD number while another is tracked, or a number change asked for a record, is not claimed', async () => {
    captureLogs();
    for (const [phone, opts] of [
      ['+33600000011', change],
      [OTHER, { mode: 'record' as const, allowNumberChange: true }],
    ] as const) {
      const asso = free();
      const rows = [responsable(PHONE, phone === OTHER ? null : OTHER)];
      const { service } = makeResponsableService(asso, rows);
      await expect(
        service.claimLydiaResponsable(HOLDER, 'user-1', phone, opts)
      ).resolves.toMatchObject({ numberChange: false, claimed: false });
      expect(asso.token).toBeNull();
    }
  });

  it('a number another live cashier holds (a Vendeur, before or after a Responsable erasure) is PHONE_IN_USE, never claimed', async () => {
    const logs = captureLogs();
    const vendeur: Cashier = {
      id: 'v1',
      userId: 'user-9',
      vendorToken: VENDOR,
      phoneSealed: sealSecret(LYDIA_CASHIER_PHONE_PURPOSE, HOLDER, OTHER),
      phoneEnd: '99',
      removedAt: null,
      role: 'vendeur',
    };
    for (const [rows, opts] of [
      [[responsable(), vendeur], change],
      // The Responsable row erased: a new Responsable on a Vendeur's number.
      [[vendeur], {}],
    ] as const) {
      const asso = free();
      const { service } = makeResponsableService(asso, [...rows]);
      await expect(
        service.claimLydiaResponsable(HOLDER, 'user-1', OTHER, opts)
      ).rejects.toMatchObject({ status: 409, response: { code: LYDIA_CASHIER_PHONE_IN_USE } });
      expect(asso.token).toBeNull();
    }
    // At the claim nothing was asked of Lydia yet: a WARN, never the record's ERROR.
    expect(logs.warn.filter((l) => l.includes('Responsable claim refused'))).toHaveLength(2);
    expect(logs.error.some((l) => l.includes('already held'))).toBe(false);
  });

  it('another person, a non-member or no Business is answered and never claimed', async () => {
    captureLogs();
    for (const [asso, rows, member] of [
      [free(), [responsable(PHONE, null, 'user-2')], true],
      [free(), [], false],
      [free(null), [], true],
    ] as const) {
      const { service } = makeResponsableService(asso, [...rows], { member });
      await expect(service.claimLydiaResponsable(HOLDER, 'user-1', PHONE)).resolves.toMatchObject({
        claimed: false,
      });
      expect(asso.token).toBeNull();
    }
  });
});

describe('AssociationsService - the payer`s refusal and the unlink', () => {
  function makeBare(extra: Record<string, unknown>) {
    return Object.assign(Object.create(AssociationsService.prototype) as object, {
      logger: new Logger('AssociationsService'),
      redis: { incr: jest.fn(async () => 1), deleteByPattern: jest.fn(async () => 0) },
      ...extra,
    }) as unknown as AssociationsService;
  }

  it.each([
    [null, 'PAYMENTS_NOT_ACTIVATED'],
    ['request-refused', 'PAYMENTS_BLOCKED'],
    ['request-blocked', 'PAYMENTS_BLOCKED'],
    ['request-key-invalid', 'PAYMENTS_CREDENTIALS_INVALID'],
  ])(
    'assertPaymentsReady on a target not ready (cause %s) is the typed 409 %s',
    async (cause, code) => {
      captureLogs();
      const service = makeBare({ assoRepo: { findOne: jest.fn(async () => ({ id: HOLDER })) } });
      jest.spyOn(service, 'resolvePaymentTarget').mockResolvedValue({
        targetAssociationId: HOLDER,
        provider: 'lydia',
        connectAccountId: VENDOR,
        ready: false,
        delegated: true,
        readinessCause: cause,
      } as never);
      await expect(service.assertPaymentsReady(HOLDER)).rejects.toMatchObject({
        status: 409,
        response: { code, delegated: true },
      });
    }
  );

  it('the unlink closes the cashier rows of that Business and clears their phone', async () => {
    captureLogs();
    const query = jest.fn(async (_sql: string, _params: unknown[]) => []);
    const manager = {
      findOne: jest.fn(async () => ({ id: HOLDER })),
      update: jest.fn(async () => ({ affected: 0 })),
      find: jest.fn(async () => []),
      query: jest.fn(async () => [[], 0]),
    };
    const service = makeBare({
      assoRepo: {
        update: jest.fn(async () => ({})),
        query,
        manager: { transaction: async (fn: (m: typeof manager) => unknown) => fn(manager) },
      },
    });
    await service.clearLydiaAccount(HOLDER);
    const closing = query.mock.calls.find(([sql]) => String(sql).includes('lydia_cashiers'));
    expect(closing?.[0]).toContain('"removedAt" = now(), "phoneSealed" = NULL, "phoneEnd" = NULL');
    expect(closing?.[1]).toEqual([HOLDER]);
  });

  it.each([
    ['a Tresorier or Vendeur still live', false, true, LYDIA_CASHIERS_LIVE],
    ['a cashier step in flight', true, false, LYDIA_CASHIER_IN_FLIGHT],
  ])(
    'the unlink is refused, typed, nothing written, while %s',
    async (_what, claimed, owed, code) => {
      captureLogs();
      const query = jest.fn(async (_sql: string, _params: unknown[]) => []);
      const manager = {
        findOne: jest.fn(async () => ({ id: HOLDER })),
        update: jest.fn(async () => ({ affected: 0 })),
        find: jest.fn(async () => []),
        query: jest.fn(async (sql: string) =>
          sql.includes('AS claimed FROM associations')
            ? [{ claimed }]
            : sql.includes('FROM lydia_cashiers')
              ? [{ vendorToken: 'vendor-1', owed }]
              : [[], 0]
        ),
      };
      const service = makeBare({
        assoRepo: {
          update: jest.fn(async () => ({})),
          query,
          manager: { transaction: async (fn: (m: typeof manager) => unknown) => fn(manager) },
        },
      });
      await expect(service.clearLydiaAccount(HOLDER)).rejects.toMatchObject({
        status: 409,
        response: { code },
      });
      expect(manager.update).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalled();
    }
  );
});

describe('the Responsable codes social-service answers follow the shared contract', () => {
  it('equal libs/contracts/lydia-refusal-codes.json', () => {
    const contract = JSON.parse(
      readFileSync(
        join(__dirname, '..', '..', '..', '..', 'libs', 'contracts', 'lydia-refusal-codes.json'),
        'utf8'
      )
    ) as { social: Record<string, string>; switches: { responsableHandoverEnabled: boolean } };
    expect({
      responsableAlreadySet: LYDIA_RESPONSABLE_ALREADY_SET,
      responsablePhoneLocked: LYDIA_RESPONSABLE_PHONE_LOCKED,
      responsableInFlight: LYDIA_RESPONSABLE_IN_FLIGHT,
      businessChanged: LYDIA_BUSINESS_CHANGED,
      enrolmentPending: LYDIA_ENROLMENT_PENDING,
      cashierClaimLost: LYDIA_CASHIER_CLAIM_LOST,
      cashierNumberChanged: LYDIA_CASHIER_NUMBER_CHANGED,
      cashierConfirmedRequired: LYDIA_CASHIER_CONFIRMED_REQUIRED,
      businessPendingValidation: LYDIA_BUSINESS_PENDING_VALIDATION,
      businessHoldsPayments: LYDIA_BUSINESS_HOLDS_PAYMENTS,
      responsableHandoverForbidden: LYDIA_RESPONSABLE_HANDOVER_FORBIDDEN,
      responsableHandoverSamePerson: LYDIA_RESPONSABLE_HANDOVER_SAME_PERSON,
      responsableMustHandOver: LYDIA_RESPONSABLE_MUST_HAND_OVER,
      responsableHandoverHeirNotPayoutManager: LYDIA_RESPONSABLE_HANDOVER_HEIR_NOT_PAYOUT_MANAGER,
      responsableHandoverCashierNumber: LYDIA_RESPONSABLE_HANDOVER_CASHIER_NUMBER,
      responsableHandoverDisabled: LYDIA_RESPONSABLE_HANDOVER_DISABLED,
      responsableHandoverEnabled: LYDIA_RESPONSABLE_HANDOVER_ENABLED,
    }).toEqual({
      responsableAlreadySet: contract.social.responsableAlreadySet,
      responsablePhoneLocked: contract.social.responsablePhoneLocked,
      responsableInFlight: contract.social.responsableInFlight,
      businessChanged: contract.social.businessChanged,
      enrolmentPending: contract.social.enrolmentPending,
      cashierClaimLost: contract.social.cashierClaimLost,
      cashierNumberChanged: contract.social.cashierNumberChanged,
      cashierConfirmedRequired: contract.social.cashierConfirmedRequired,
      businessPendingValidation: contract.social.businessPendingValidation,
      businessHoldsPayments: contract.social.businessHoldsPayments,
      responsableHandoverForbidden: contract.social.responsableHandoverForbidden,
      responsableHandoverSamePerson: contract.social.responsableHandoverSamePerson,
      responsableMustHandOver: contract.social.responsableMustHandOver,
      responsableHandoverHeirNotPayoutManager:
        contract.social.responsableHandoverHeirNotPayoutManager,
      responsableHandoverCashierNumber: contract.social.responsableHandoverCashierNumber,
      responsableHandoverDisabled: contract.social.responsableHandoverDisabled,
      responsableHandoverEnabled: contract.switches.responsableHandoverEnabled,
    });
  });
});
