import 'reflect-metadata';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { FormsController } from './forms.controller';

/**
 * THE REVIEW OF AN ANSWER IS A MANAGER'S ALONE (G-REVIEW): the route parses the body, then hands to
 * the service, whose first act is the answers-reader gate. A respondent or a stranger writes and
 * reads no review.
 */
describe('FormsController - reviewing an answer', () => {
  function makeController(isManager: boolean) {
    const service: any = {
      reviewSubmission: jest.fn(() =>
        isManager
          ? Promise.resolve({ reviewStatus: 'accepted' })
          : Promise.reject(new ForbiddenException())
      ),
    };
    const controller = new FormsController(
      service,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any
    );
    return { controller, service };
  }

  it('hands a manager a parsed patch, a global admin flag included', async () => {
    const { controller, service } = makeController(true);
    await expect(
      controller.reviewSubmission('f1', 's1', { status: 'accepted' }, 'm1', 'true')
    ).resolves.toEqual({ reviewStatus: 'accepted' });
    expect(service.reviewSubmission).toHaveBeenCalledWith('f1', 's1', 'm1', true, {
      status: 'accepted',
    });
  });

  it('refuses a non-manager through the service gate', async () => {
    const { controller } = makeController(false);
    await expect(
      controller.reviewSubmission('f1', 's1', { status: 'accepted' }, 'stranger')
    ).rejects.toThrow(ForbiddenException);
  });

  it('refuses a malformed body before the service is asked', () => {
    const { controller, service } = makeController(true);
    expect(() => controller.reviewSubmission('f1', 's1', { status: 'x' }, 'm1')).toThrow(
      BadRequestException
    );
    expect(service.reviewSubmission).not.toHaveBeenCalled();
  });
});
