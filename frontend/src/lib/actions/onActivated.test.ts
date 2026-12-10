// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { onActivated } from './onActivated';

describe('onActivated', () => {
  it('calls the handler on a click inside, even when an inner control stops propagation', () => {
    const node = document.createElement('div');
    const inner = document.createElement('button');
    inner.addEventListener('click', (e) => e.stopPropagation());
    node.append(inner);
    const handler = vi.fn();
    onActivated(node, handler);
    inner.click();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('reads the latest handler and stops after destroy', () => {
    const node = document.createElement('div');
    const first = vi.fn();
    const second = vi.fn();
    const action = onActivated(node, first);
    action.update(second);
    node.click();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    action.destroy();
    node.click();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
