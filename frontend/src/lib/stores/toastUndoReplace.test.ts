import { describe, expect, it } from 'vitest';
import { dismissToast, showToast, showUndoToast, toastStore } from './toast.svelte';

describe('only the latest action is undoable', () => {
  it('a new undo pill replaces the previous one', () => {
    showUndoToast('first', () => {});
    showUndoToast('second', () => {});
    const pills = toastStore.toasts.filter((t) => t.action);
    expect(pills.map((t) => t.message)).toEqual(['second']);
    pills.forEach((t) => dismissToast(t.id));
  });

  it('a plain notice never closes an undo pill', () => {
    showUndoToast('pill', () => {});
    showToast('notice', 'info');
    expect(toastStore.toasts.some((t) => t.message === 'pill')).toBe(true);
    toastStore.toasts.forEach((t) => dismissToast(t.id));
  });
});
