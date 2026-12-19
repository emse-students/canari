import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMine = vi.fn();
const declare = vi.fn();
const complete = vi.fn();
vi.mock('./api', () => ({
  fetchMyMinesweeperAchievements: () => fetchMine(),
  declareMinesweeperAchievement: (...a: unknown[]) => declare(...a),
}));
vi.mock('./tutorial/progress', () => ({
  loadTutorialProgress: () => ({}),
  trainingComplete: () => complete(),
}));

import { declareTrainingIfMissing } from './declareTraining';

describe('declareTrainingIfMissing', () => {
  beforeEach(() => {
    fetchMine.mockReset();
    declare.mockReset().mockResolvedValue([]);
    complete.mockReset();
  });

  it('declares tutorial_done once when the training is complete and the medal is not held', async () => {
    complete.mockReturnValue(true);
    fetchMine.mockResolvedValue({ earned: [{ id: 'first_step' }], lockedSecrets: 9, total: 37 });
    expect(await declareTrainingIfMissing()).toBe(true);
    expect(declare).toHaveBeenCalledTimes(1);
    expect(declare).toHaveBeenCalledWith('tutorial_done');
  });

  it('does nothing when the medal is already held', async () => {
    complete.mockReturnValue(true);
    fetchMine.mockResolvedValue({ earned: [{ id: 'pic_sings' }], lockedSecrets: 9, total: 37 });
    expect(await declareTrainingIfMissing()).toBe(false);
    expect(declare).not.toHaveBeenCalled();
  });

  it('does not even read when the training is not complete on this phone', async () => {
    complete.mockReturnValue(false);
    expect(await declareTrainingIfMissing()).toBe(false);
    expect(fetchMine).not.toHaveBeenCalled();
    expect(declare).not.toHaveBeenCalled();
  });

  it('declares nothing when the own achievements cannot be read', async () => {
    complete.mockReturnValue(true);
    fetchMine.mockRejectedValue(new Error('offline'));
    expect(await declareTrainingIfMissing()).toBe(false);
    expect(declare).not.toHaveBeenCalled();
  });
});
