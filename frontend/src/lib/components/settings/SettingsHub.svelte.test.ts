// @vitest-environment happy-dom
/** The settings hub ends with a sign-out row that signs out ONCE on a double tap. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

let finish: () => void = () => {};
const signOutByChoice = vi.hoisted(() => vi.fn());
vi.mock('$lib/stores/auth', () => ({ signOutByChoice }));
const goto = vi.hoisted(() => vi.fn());
const declare = vi.hoisted(() => vi.fn());
const held = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', () => ({ goto }));
vi.mock('$lib/minesweeper/api', () => ({
  declareMinesweeperAchievement: declare,
  fetchMyMinesweeperAchievements: held,
}));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/settings') } }));

const { default: Page } = await import('./SettingsHub.svelte');

let host: HTMLDivElement | null = null;
let component: ReturnType<typeof mount> | null = null;

afterEach(() => {
  if (component) unmount(component);
  component = null;
  host?.remove();
  signOutByChoice.mockReset();
  goto.mockReset();
  declare.mockReset();
  held.mockReset();
});

describe('the settings hub sign-out row', () => {
  it('is the last row, and a double tap sends one sign-out', () => {
    signOutByChoice.mockImplementation(() => new Promise<void>((r) => (finish = r)));
    host = document.createElement('div');
    document.body.append(host);
    component = mount(Page, { target: host, props: { detailOpen: false } });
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

describe('the legacy entry (five taps on the page header)', () => {
  function mountHub(): HTMLElement {
    host = document.createElement('div');
    document.body.append(host);
    component = mount(Page, { target: host, props: { detailOpen: false } });
    flushSync();
    return host.querySelector('[role="presentation"]') as HTMLElement;
  }

  const settle = async () => {
    for (let i = 0; i < 4; i++) await Promise.resolve();
  };

  it('declares legacy_entry once, then opens the game, on the fifth quick tap', async () => {
    held.mockResolvedValue({ earned: [], lockedSecrets: 0, total: 35 });
    const header = mountHub();
    for (let i = 0; i < 5; i++) header.click();
    await settle();
    expect(declare.mock.calls).toEqual([['legacy_entry']]);
    expect(goto).toHaveBeenCalledWith('/games/play');
  });

  it('does not post legacy_entry when the account already holds it, and still opens the game', async () => {
    held.mockResolvedValue({
      earned: [{ id: 'og', tier: 0, earnedAt: 'x', secret: false }],
      lockedSecrets: 0,
      total: 35,
    });
    const header = mountHub();
    for (let i = 0; i < 5; i++) header.click();
    await settle();
    expect(declare).not.toHaveBeenCalled();
    expect(goto).toHaveBeenCalledWith('/games/play');
  });

  it('declares anyway when the held list cannot be read (the server is idempotent)', async () => {
    held.mockRejectedValue(new Error('offline'));
    const header = mountHub();
    for (let i = 0; i < 5; i++) header.click();
    await settle();
    expect(declare.mock.calls).toEqual([['legacy_entry']]);
  });

  it('declares nothing on four taps', () => {
    const header = mountHub();
    for (let i = 0; i < 4; i++) header.click();
    expect(declare).not.toHaveBeenCalled();
    expect(goto).not.toHaveBeenCalled();
  });
});
