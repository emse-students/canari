import {
  RECEIVE_CHECKPOINT_SKIP_BUDGET,
  receiveCheckpointSkipBudget,
} from './receiveCheckpointSkip';

describe('receiveCheckpointSkipBudget', () => {
  it('is the measured K = 100 on a native phone, with no server switch to wait for', () => {
    expect(receiveCheckpointSkipBudget(true)).toBe(100);
    expect(RECEIVE_CHECKPOINT_SKIP_BUDGET).toBe(100);
  });

  it('is 0 on web and desktop - only the phones were measured', () => {
    expect(receiveCheckpointSkipBudget(false)).toBe(0);
  });

  it('stays far under the sender ratchet window (maximum_forward_distance = 2000)', () => {
    expect(RECEIVE_CHECKPOINT_SKIP_BUDGET).toBeLessThan(2000 / 4);
  });
});
