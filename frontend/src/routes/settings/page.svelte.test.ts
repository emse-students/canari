// @vitest-environment happy-dom
/** The settings hub ends with a sign-out row that signs out ONCE on a double tap. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

let finish: () => void = () => {};
const signOutByChoice = vi.hoisted(() => vi.fn());
vi.mock('$lib/stores/auth', () => ({ signOutByChoice }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));

const { default: Page } = await import('./+page.svelte');

let host: HTMLDivElement | null = null;
let component: ReturnType<typeof mount> | null = null;

afterEach(() => {
  if (component) unmount(component);
  component = null;
  host?.remove();
  signOutByChoice.mockReset();
});

describe('the settings hub sign-out row', () => {
  it('is the last row, and a double tap sends one sign-out', () => {
    signOutByChoice.mockImplementation(() => new Promise<void>((r) => (finish = r)));
    host = document.createElement('div');
    document.body.append(host);
    component = mount(Page, { target: host });
    flushSync();

    const buttons = [...host.querySelectorAll('button')];
    const row = buttons.at(-1) as HTMLButtonElement;
    expect(row.textContent).toContain('Se déconnecter');
    row.click();
    flushSync();
    expect(row.disabled).toBe(true);
    row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(signOutByChoice).toHaveBeenCalledTimes(1);
    finish();
  });
});
