import { Logger } from '@nestjs/common';
import { FormBalanceSettlement } from './balance-settlement';

describe('FormBalanceSettlement', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('hands the answer to the registered settler', async () => {
    const seam = new FormBalanceSettlement();
    const settler = jest.fn(async () => undefined);
    seam.register(settler);
    await seam.settleBefore('s1');
    expect(settler).toHaveBeenCalledWith('s1');
  });

  it('refuses a refund, at ERROR, when nobody registered: never refunds past an open request', async () => {
    const seam = new FormBalanceSettlement();
    await expect(seam.settleBefore('s1')).rejects.toMatchObject({ status: 500 });
    expect(Logger.prototype.error).toHaveBeenCalled();
  });

  it('refuses a second registration (a wiring defect)', () => {
    const seam = new FormBalanceSettlement();
    seam.register(async () => undefined);
    expect(() => seam.register(async () => undefined)).toThrow('registered twice');
  });
});
