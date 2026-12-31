import { BaseMlsService } from './BaseMlsService';

/**
 * Commits applied outside the frame queue (a gap replay) move the group's tree. The service tells
 * the page through its environment, never by importing a page store: the worker bundle (gate 7,
 * `workerMlsService.test.ts`) would reach it.
 */
describe('BaseMlsService.notifyCommitsApplied', () => {
  it('reports the tree change through the environment, then re-plans the owed invitations', () => {
    const order: string[] = [];
    const fake = {
      environment: { groupTreeChanged: vi.fn(() => order.push('tree')) },
      replanOwedInvitationsIn: vi.fn(() => order.push('replan')),
    };

    BaseMlsService.prototype.notifyCommitsApplied.call(fake as never, 'g-1');

    expect(fake.environment.groupTreeChanged).toHaveBeenCalledExactlyOnceWith(
      'g-1',
      'commits applied'
    );
    expect(fake.replanOwedInvitationsIn).toHaveBeenCalledExactlyOnceWith('g-1', 'commit applied');
    expect(order).toEqual(['tree', 'replan']);
  });
});

describe('BaseMlsService.notifyConversationAvailable', () => {
  it('tells the page the group is there, so a label drawn before it was held is completed', () => {
    const fake = {
      environment: { groupTreeChanged: vi.fn() },
      refetchFramesLeftBehind: vi.fn(),
      replanOwedInvitationsIn: vi.fn(),
    };

    BaseMlsService.prototype.notifyConversationAvailable.call(fake as never, 'g-2');

    expect(fake.environment.groupTreeChanged).toHaveBeenCalledExactlyOnceWith(
      'g-2',
      'conversation available'
    );
  });
});
