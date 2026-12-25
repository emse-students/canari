import { BadRequestException } from '@nestjs/common';
import { parseBody } from '../testing/bodyPipe';
import { CreateCheckoutBodyDto } from './checkout-body.dto';

/** What social-service sends for a form (`forms.service.ts`); the shop sends the same keys. */
const formBody = {
  lineItems: [
    {
      price_data: {
        currency: 'eur',
        product_data: { name: 'Form (Registration)' },
        unit_amount: 1500,
      },
      quantity: 1,
    },
  ],
  successUrl: 'https://x.example/ok',
  cancelUrl: 'https://x.example/no',
  metadata: { submissionId: 's', formId: 'f', userId: '' },
  connectAccountId: 'acct',
  idempotencyKey: 'form-order',
  payerEmail: 'a@b.example',
  expireAfterSeconds: 900,
};

describe('CreateCheckoutBodyDto (POST payments/create-checkout-session)', () => {
  it('accepts the caller body whole', async () => {
    const out = await parseBody(CreateCheckoutBodyDto, formBody);
    expect(out.lineItems[0].price_data?.unit_amount).toBe(1500);
    expect(out.metadata).toEqual(formBody.metadata);
    expect(out.expireAfterSeconds).toBe(900);
  });

  it('accepts the shop metadata keys', async () => {
    await expect(
      parseBody(CreateCheckoutBodyDto, {
        ...formBody,
        metadata: { productId: 'p', userId: 'u', checkoutId: 'c' },
      })
    ).resolves.toBeDefined();
  });

  it('refuses a stray key at every level', async () => {
    await expect(
      parseBody(CreateCheckoutBodyDto, { ...formBody, extra: 1 })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(CreateCheckoutBodyDto, { ...formBody, metadata: { other: 'x' } })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(CreateCheckoutBodyDto, { ...formBody, lineItems: [{ quantity: 1, sku: 'x' }] })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('caps the line items', async () => {
    const many = Array.from({ length: 21 }, () => ({ quantity: 1 }));
    await expect(
      parseBody(CreateCheckoutBodyDto, { ...formBody, lineItems: many })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(CreateCheckoutBodyDto, { ...formBody, lineItems: 'x' })
    ).resolves.toBeDefined();
  });
});
