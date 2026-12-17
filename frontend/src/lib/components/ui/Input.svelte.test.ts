// @vitest-environment happy-dom
/** `Input`'s `leading` / `trailing` slots: the icon lives INSIDE the field's own relative wrapper. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import Input from './Input.svelte';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
});

const snippet = (html: string) => createRawSnippet(() => ({ render: () => html }));

function render(props: Record<string, unknown>): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(Input, { target, props });
  mounted.push(() => void unmount(app));
  flushSync();
  return target;
}

describe('Input leading / trailing', () => {
  it('draws the leading icon inside the input wrapper, inert, and pads the field', () => {
    const t = render({ leading: snippet('<svg data-icon></svg>') });
    const input = t.querySelector('input')!;
    const slot = t.querySelector('[data-input-leading]') as HTMLElement;
    expect(slot.parentElement).toBe(input.parentElement);
    expect(slot.querySelector('[data-icon]')).not.toBeNull();
    expect(slot.classList.contains('pointer-events-none')).toBe(true);
    expect(slot.classList.contains('-translate-x-1/2')).toBe(true);
    expect(input.classList.contains('pl-11')).toBe(true);
  });

  it('draws the trailing control inside the wrapper, tappable, and pads the field', () => {
    const t = render({ trailing: snippet('<button data-x></button>') });
    const input = t.querySelector('input')!;
    const slot = t.querySelector('[data-input-trailing]') as HTMLElement;
    expect(slot.parentElement).toBe(input.parentElement);
    expect(slot.classList.contains('pointer-events-none')).toBe(false);
    expect(input.classList.contains('pr-11')).toBe(true);
  });

  it('draws neither slot nor padding when none is given', () => {
    const t = render({});
    expect(t.querySelector('[data-input-leading]')).toBeNull();
    expect(t.querySelector('[data-input-trailing]')).toBeNull();
    expect(t.querySelector('input')!.classList.contains('pl-11')).toBe(false);
  });

  it('pads both ends equally', () => {
    const t = render({ leading: snippet('<i></i>'), trailing: snippet('<i></i>') });
    const cls = t.querySelector('input')!.classList;
    expect(cls.contains('pl-11')).toBe(true);
    expect(cls.contains('pr-11')).toBe(true);
  });

  it('refuses trailing together with reveal: the slot is not drawn and a warning is logged', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = render({
      type: 'password',
      reveal: 'Show',
      trailing: snippet('<button data-x></button>'),
    });
    expect(t.querySelector('[data-input-trailing]')).toBeNull();
    expect(t.querySelector('[data-input-reveal]')).not.toBeNull();
    expect(t.querySelector('input')!.classList.contains('pr-12')).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('trailing together with reveal'));
    warn.mockRestore();
  });
});

describe('Input onchange and inputClass', () => {
  it('forwards onchange to the <input>, which fires it on a committed change', () => {
    let seen: EventTarget | null = null;
    const onchange = vi.fn((e: Event) => {
      seen = e.currentTarget;
    });
    const t = render({ onchange });
    const input = t.querySelector('input')!;
    input.value = 'x';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onchange).toHaveBeenCalledOnce();
    expect(seen).toBe(input);
  });

  it('puts inputClass on the <input> and class on the wrapper', () => {
    const t = render({ inputClass: 'probe-input', class: 'probe-wrap' });
    expect(t.querySelector('input')!.classList.contains('probe-input')).toBe(true);
    expect(t.querySelector('.probe-wrap')!.querySelector('input')).not.toBeNull();
    expect(t.querySelector('.probe-wrap')!.classList.contains('probe-input')).toBe(false);
  });
});
