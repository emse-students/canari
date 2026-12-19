import { Log } from '$lib/utils/Log';
import { declareMinesweeperAchievement, fetchMyMinesweeperAchievements } from './api';
import { loadTutorialProgress, trainingComplete } from './tutorial/progress';

/**
 * "Le Pic qui Chante" is declared by the PHONE, on the solve that completes the training, so a player who finished it
 * before the medal existed never declared it (owner, 2026-12-17: "achievements take the current state"). When the games
 * page opens and the local training progress says it is complete, the own achievements are read and, if the medal is not
 * held, `tutorial_done` is declared ONCE through the durable declaration path (`declareMinesweeperAchievement`, owed
 * until the server answers, idempotent on a held id). A held medal costs the one read and no write; an unreadable
 * answer declares nothing (the next opening tries again). Never throws.
 *
 * @returns true when a declaration was sent.
 */
export async function declareTrainingIfMissing(): Promise<boolean> {
  if (!trainingComplete(loadTutorialProgress())) return false;
  try {
    const view = await fetchMyMinesweeperAchievements();
    if (view.earned.some((e) => e.id === 'pic_sings')) {
      Log.d('minesweeper', 'training complete and its medal held: nothing to declare');
      return false;
    }
  } catch (err) {
    Log.d('minesweeper', `own achievements unreadable, training not declared: ${String(err)}`);
    return false;
  }
  Log.d('minesweeper', 'training complete on this phone, medal missing: declaring tutorial_done');
  await declareMinesweeperAchievement('tutorial_done');
  return true;
}
