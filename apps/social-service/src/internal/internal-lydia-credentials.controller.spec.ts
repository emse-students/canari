import { InternalLydiaCredentialsController } from './internal-lydia-credentials.controller';

const SECRET = 'throwaway-internal-secret';

function make(setBusinessKey: jest.Mock) {
  process.env.INTERNAL_SECRET = SECRET;
  const clear = jest.fn(async () => true);
  const controller = new InternalLydiaCredentialsController(
    { setBusinessKey } as never,
    { clearKeyRefusalAfterVerifiedKey: clear } as never
  );
  return { controller, clear };
}

const body = { vendorToken: 'vendor-1', key: 'throwaway-key', actor: 'admin-1' };

describe('PUT business-key clears a key refusal only after the key is stored', () => {
  it('stores the key, THEN clears the refusal for that vendor token and actor', async () => {
    const order: string[] = [];
    const store = jest.fn(async () => {
      order.push('store');
    });
    const { controller, clear } = make(store);
    clear.mockImplementation(async () => {
      order.push('clear');
      return true;
    });
    await controller.setBusinessKey(SECRET, body);
    expect(order).toEqual(['store', 'clear']);
    expect(clear).toHaveBeenCalledWith('vendor-1', 'admin-1');
  });

  it('clears nothing when the key could not be stored', async () => {
    const { controller, clear } = make(
      jest.fn(async () => {
        throw new Error('no holder');
      })
    );
    await expect(controller.setBusinessKey(SECRET, body)).rejects.toThrow('no holder');
    expect(clear).not.toHaveBeenCalled();
  });
});
