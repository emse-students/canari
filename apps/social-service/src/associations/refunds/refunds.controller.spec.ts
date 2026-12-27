import { ForbiddenException } from '@nestjs/common';
import { RefundsController } from './refunds.controller';
import { RefundsService } from './refunds.service';

describe("RefundsController - a delegated child's refund read", () => {
  const child = '22222222-2222-4222-8222-222222222222';
  const parent = '11111111-1111-4111-8111-111111111111';

  it('asks MANAGE_PAYOUT_ACCOUNT of the RECEIVER before reading anything', async () => {
    const refunds = {
      assertPayoutManager: jest.fn().mockRejectedValue(new ForbiddenException()),
      describeDelegated: jest.fn(),
    };
    const controller = new RefundsController(refunds as any);
    await expect(controller.describeDelegated('u1', undefined, parent, child)).rejects.toThrow(
      ForbiddenException
    );
    expect(refunds.assertPayoutManager).toHaveBeenCalledWith('u1', parent, false);
    expect(refunds.describeDelegated).not.toHaveBeenCalled();
  });

  it('reads the child payments for the receiver once the right is proven', async () => {
    const refunds = {
      assertPayoutManager: jest.fn().mockResolvedValue(undefined),
      describeDelegated: jest.fn().mockResolvedValue({ standings: [], refunds: [] }),
    };
    const controller = new RefundsController(refunds as any);
    await controller.describeDelegated('u1', 'true', parent, child);
    expect(refunds.assertPayoutManager).toHaveBeenCalledWith('u1', parent, true);
    expect(refunds.describeDelegated).toHaveBeenCalledWith(parent, child);
  });

  it('refuses 403 a manager of the CHILD who does not manage the receiver :id', async () => {
    // The real service check, with a rights lookup that knows the user manages the child only.
    const associations = {
      canManagePayoutAccount: jest.fn(async (_user: string, assoId: string) => assoId === child),
    };
    const service = new RefundsService(
      { manager: {} } as any,
      associations as any,
      { tell: jest.fn() } as any,
      { tell: jest.fn() } as any,
      { settleBefore: jest.fn() } as any
    );
    const describeDelegated = jest.spyOn(service, 'describeDelegated');
    const controller = new RefundsController(service);
    await expect(controller.describeDelegated('u1', undefined, parent, child)).rejects.toThrow(
      ForbiddenException
    );
    expect(associations.canManagePayoutAccount).toHaveBeenCalledWith('u1', parent, {
      isGlobalAdmin: false,
    });
    expect(describeDelegated).not.toHaveBeenCalled();
  });
});
