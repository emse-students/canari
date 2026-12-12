import { ForbiddenException } from '@nestjs/common';
import { RefundsController } from './refunds.controller';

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
});
