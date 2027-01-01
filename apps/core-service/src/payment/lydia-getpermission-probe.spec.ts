import { BadGatewayException } from '@nestjs/common';
import { probeGetpermission } from './lydia-getpermission-probe';

describe('the read-only getpermission probe', () => {
  const PHONE = '+33612345678';
  const run = (readCashierReading: jest.Mock, vendorToken: string | null = 'vendor-secret') =>
    probeGetpermission(
      { vendorTokenOf: async () => vendorToken, provider: { readCashierReading } },
      'asso-1',
      PHONE
    );

  it('prints the count of rights, and neither the token nor the number', async () => {
    const line = await run(jest.fn().mockResolvedValue({ held: ['access_collect'] }));
    expect(line).toBe('answered: 1 right(s) held');
  });

  it('prints the typed code and the Lydia code of a refusal', async () => {
    const line = await run(
      jest
        .fn()
        .mockRejectedValue(
          new BadGatewayException({ code: 'PAYMENT_PROVIDER_REFUSED', providerCode: '1' })
        )
    );
    expect(line).toBe('refused: HTTP 502 PAYMENT_PROVIDER_REFUSED, Lydia code 1');
    expect(line).not.toContain(PHONE);
    expect(line).not.toContain('vendor-secret');
  });

  it('makes no read with no linked Business', async () => {
    const read = jest.fn();
    await expect(run(read, null)).resolves.toBe('no Lydia Business is linked to this association');
    expect(read).not.toHaveBeenCalled();
  });
});
