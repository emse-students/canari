// @vitest-environment happy-dom
/**
 * The ONE drop-zone action: it claims a droppable drag (so the browser does not open the file),
 * reports an active state until the drag ends wherever it ends, hands dropped files over, and does
 * nothing when disabled (a phone has no pointer drag) or for a plain text-selection drag.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { composerDropZone } from './composerDropZone';

function drag(type: string, target: EventTarget, types: string[], files: File[] = []): DragEvent {
  const event = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
  Object.defineProperty(event, 'dataTransfer', {
    value: { files, items: [], types, effectAllowed: 'all', dropEffect: 'none', getData: () => '' },
  });
  target.dispatchEvent(event);
  return event;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  document.body.innerHTML = '';
});

function zone(options: Partial<Parameters<typeof composerDropZone>[1]> = {}) {
  const node = document.createElement('div');
  document.body.appendChild(node);
  const onFiles = vi.fn();
  const onActiveChange = vi.fn();
  const action = composerDropZone(node, { onFiles, onActiveChange, ...options });
  cleanups.push(() => action.destroy());
  return { node, onFiles, onActiveChange };
}

describe('composerDropZone', () => {
  it('claims a file drag, goes active, and hands the dropped files over', () => {
    const { node, onFiles, onActiveChange } = zone();
    const file = new File(['x'], 'a.pdf', { type: 'application/pdf' });
    drag('dragenter', node, ['Files']);
    expect(onActiveChange).toHaveBeenLastCalledWith(true);
    expect(drag('dragover', node, ['Files']).defaultPrevented).toBe(true);
    const drop = drag('drop', node, ['Files'], [file]);
    expect(drop.defaultPrevented).toBe(true);
    expect(onActiveChange).toHaveBeenLastCalledWith(false);
    expect(onFiles).toHaveBeenCalledWith([file]);
  });

  it('ends the active state when the drag is cancelled outside the zone', () => {
    const { node, onActiveChange } = zone();
    drag('dragenter', node, ['Files']);
    drag('dragend', document.body, ['Files']);
    expect(onActiveChange).toHaveBeenLastCalledWith(false);
  });

  it('leaves a text-selection drag to the browser', () => {
    const { node, onFiles, onActiveChange } = zone();
    drag('dragenter', node, ['text/plain']);
    expect(drag('dragover', node, ['text/plain']).defaultPrevented).toBe(false);
    drag('drop', node, ['text/plain']);
    expect(onActiveChange).not.toHaveBeenCalledWith(true);
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('does nothing when disabled', () => {
    const { node, onFiles, onActiveChange } = zone({ disabled: true });
    drag('dragenter', node, ['Files']);
    expect(drag('dragover', node, ['Files']).defaultPrevented).toBe(false);
    drag('drop', node, ['Files'], [new File(['x'], 'a.txt')]);
    expect(onActiveChange).not.toHaveBeenCalled();
    expect(onFiles).not.toHaveBeenCalled();
  });
});
