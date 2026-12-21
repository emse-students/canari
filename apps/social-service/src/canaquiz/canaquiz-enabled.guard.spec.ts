import { NotFoundException } from '@nestjs/common';
import { CanaquizEnabledGuard, isCanaquizEnabled } from './canaquiz-enabled.guard';

describe('the CanaQuiz deploy lock', () => {
  const saved = process.env.CANAQUIZ_ENABLED;
  afterEach(() => {
    if (saved === undefined) delete process.env.CANAQUIZ_ENABLED;
    else process.env.CANAQUIZ_ENABLED = saved;
  });

  it.each([undefined, '', 'false', 'TRUE', '1', 'yes'])('is OFF for %p', (value) => {
    if (value === undefined) delete process.env.CANAQUIZ_ENABLED;
    else process.env.CANAQUIZ_ENABLED = value;
    expect(isCanaquizEnabled()).toBe(false);
    expect(() => new CanaquizEnabledGuard().canActivate()).toThrow(NotFoundException);
  });

  it('refuses with the coded body, status and sentence together', () => {
    delete process.env.CANAQUIZ_ENABLED;
    try {
      new CanaquizEnabledGuard().canActivate();
      throw new Error('expected a refusal');
    } catch (e) {
      expect((e as NotFoundException).getResponse()).toEqual({
        statusCode: 404,
        code: 'CANAQUIZ_DISABLED',
        message: 'CanaQuiz is not available',
      });
    }
  });

  it('opens on the exact word true, and nothing else', () => {
    process.env.CANAQUIZ_ENABLED = 'true';
    expect(isCanaquizEnabled()).toBe(true);
    expect(new CanaquizEnabledGuard().canActivate()).toBe(true);
  });
});
