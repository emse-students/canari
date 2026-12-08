// @vitest-environment happy-dom
/**
 * THE ACCOUNT BLOCK of the folder list shows the signed-in member (photo component and Canari
 * name), never the "mail de l'ecole" label (owner, 2026-12-08).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';
import { globalSession } from '$lib/stores/globalChatSingleton.svelte';
import { seedUserDisplayName } from '$lib/utils/users/displayName';
import MailFolderList from './MailFolderList.svelte';

// The real Avatar asks the network for the photo; what matters here is that it is the one drawn.
vi.mock('$lib/components/shared/Avatar.svelte', () => import('./avatarStub.svelte'));

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  globalSession.userId = null as never;
});

function render(): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(MailFolderList, {
    target,
    props: {
      folders: [],
      view: { kind: 'folder', role: 'inbox' },
      account: { address: 'jane.doe@etu.emse.fr', displayName: 'DOE Jane' },
      onSelect: () => {},
      failed: false,
    } as unknown as ComponentProps<typeof MailFolderList>,
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return target;
}

describe('MailFolderList account block', () => {
  it('titles the block with the member name and the address, not "Mail de l\'ecole"', () => {
    globalSession.userId = 'user-jane' as never;
    seedUserDisplayName('user-jane', 'Jane Doe');
    const target = render();
    expect(target.querySelector('[data-mail-account-name]')!.textContent).toBe('Jane Doe');
    expect(target.querySelector('[data-mail-account]')!.textContent).toContain(
      'jane.doe@etu.emse.fr'
    );
    expect(target.querySelector('[data-avatar-stub]')!.getAttribute('data-avatar-stub')).toBe(
      'user-jane'
    );
    expect(target.textContent).not.toContain("Mail de l'école");
  });
});
