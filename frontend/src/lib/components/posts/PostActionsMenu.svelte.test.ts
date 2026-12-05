// @vitest-environment happy-dom
/**
 * THE MENU IS PORTALLED, SO A HOVERED CARD CANNOT TRAP IT UNDER THE NEXT POST.
 *
 * `PostCard` lifts on hover (`hover:-translate-y-0.5`), which creates a stacking context for
 * exactly the card the menu was opened on - the one under the cursor. its z-index then only
 * won against siblings INSIDE that context; from outside, the card's own box is still
 * `z-index: auto`, so the next post in the feed - later in DOM order, same layer - painted over
 * the whole thing, popover included. Escaping to `<body>` (the same mechanism `UserAutocomplete`
 * already uses) is what removes the trap, and this is the property to pin: not a pixel position,
 * which `fixedPopover.test.ts` already owns, but that the menu genuinely leaves the card's subtree.
 */
import { it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import PostActionsMenu from './PostActionsMenu.svelte';
import { toggleMyRepost } from '$lib/posts/sharePost';

vi.mock('$lib/posts/sharePost', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/posts/sharePost')>()),
  toggleMyRepost: vi.fn(async (_id: string, repostedByMe: boolean) => !repostedByMe),
}));

const mounted: (() => void)[] = [];

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function mountMenu(props: Partial<Parameters<typeof PostActionsMenu>[1]> = {}) {
  // A stand-in for the card, so "left its subtree" has a subtree to leave.
  const card = document.createElement('div');
  document.body.appendChild(card);

  // happy-dom's `Animation.cancel()` rejects the animation it is asked to cancel, which Svelte's
  // own transition teardown does not expect and neither test here is about: the menu's
  // `transition:slide` is incidental to the stacking-context fix, not its subject. Stubbed rather
  // than left real, so tearing down an open (or just-closed) menu never throws an unhandled
  // rejection after the test itself has already passed.
  vi.spyOn(HTMLElement.prototype, 'animate').mockReturnValue({
    cancel: () => {},
    play: () => {},
    pause: () => {},
    finish: () => {},
    effect: null,
    finished: Promise.resolve(),
    onfinish: null,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Animation);

  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    top: 40,
    bottom: 76,
    left: 300,
    right: 336,
    width: 36,
    height: 36,
  } as DOMRect);

  const instance = mount(PostActionsMenu, {
    target: card,
    props: {
      pinSpaces: [],
      canManage: false,
      canEdit: false,
      canPin: false,
      canReport: true,
      canUnmaskAnonymous: false,
      isLoggedIn: true,
      onTogglePin: () => {},
      onStartEdit: () => {},
      onDelete: () => {},
      onReport: () => {},
      onUnmaskAnonymous: () => {},
      postId: 'p1',
      ...props,
    },
  });
  mounted.push(() => unmount(instance));
  flushSync();
  return card;
}

it('renders the menu outside the card once opened, not nested inside it', () => {
  const card = mountMenu();
  const button = card.querySelector('button')!;

  button.click();
  flushSync();

  const menu = document.body.querySelector('[role="menu"]');
  expect(menu).not.toBeNull();
  // The whole point: NOT a descendant of the card, so no ancestor of it can trap its z-index.
  expect(card.contains(menu)).toBe(false);
  expect(menu!.parentElement).toBe(document.body);
});

it('still treats a click inside the portalled menu as inside, not an outside click', () => {
  const onReport = vi.fn();
  const card = mountMenu({ onReport });
  const button = card.querySelector('button')!;

  button.click();
  flushSync();

  const reportItem = Array.from(document.body.querySelectorAll('[role="menuitem"]')).find((el) =>
    el.textContent?.includes('Signaler')
  ) as HTMLElement | undefined;
  expect(reportItem).toBeDefined();

  reportItem!.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
  flushSync();

  // The definitive signal: `clickOutside`'s own callback never calls `onReport`, only `pick()`
  // does. If the portal had broken containment, this click would read as outside and `onReport`
  // would never fire - whether or not the menu's `slide` transition has finished playing out.
  expect(onReport).toHaveBeenCalledTimes(1);
});

it('offers the republication entries only when the server granted them (D38)', () => {
  const onUnrepublish = vi.fn();
  const card = mountMenu({
    canRepublish: true,
    canProposeRepublication: false,
    unrepublishAs: [{ id: 'asso-2', name: 'BDA' }],
    onUnrepublish,
  });
  card.querySelector('button')!.click();
  flushSync();

  const items = Array.from(document.body.querySelectorAll('[role="menuitem"]'));
  const labels = items.map((el) => el.textContent ?? '');
  expect(labels.some((t) => t.includes('Republier'))).toBe(true);
  expect(labels.some((t) => t.includes('Proposer à une association'))).toBe(false);

  const withdraw = items.find((el) => el.textContent?.includes('BDA')) as HTMLElement;
  withdraw.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
  flushSync();
  expect(onUnrepublish).toHaveBeenCalledWith('asso-2');
});

it('offers the request to the author, and the cancel of a waiting request, only when served (D38b)', () => {
  const onRequestRepublication = vi.fn();
  const onWithdrawRequest = vi.fn();
  const card = mountMenu({
    canRequestRepublication: true,
    pendingRequests: [{ proposalId: 'prop-1', name: 'BDA' }],
    onRequestRepublication,
    onWithdrawRequest,
  });
  card.querySelector('button')!.click();
  flushSync();

  const items = Array.from(document.body.querySelectorAll('[role="menuitem"]'));
  const ask = items.find((el) => el.textContent?.includes('Demander à republier')) as HTMLElement;
  expect(ask).toBeDefined();
  const cancel = items.find((el) => el.textContent?.includes('Annuler la demande de BDA'));
  (cancel as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
  flushSync();
  expect(onWithdrawRequest).toHaveBeenCalledWith('prop-1');
});

/** The labels of the opened menu's rows. */
function menuLabels(props: Parameters<typeof mountMenu>[0]): string[] {
  mountMenu(props).querySelector('button')!.click();
  flushSync();
  return Array.from(document.body.querySelectorAll('[role="menuitem"]')).map(
    (el) => el.textContent ?? ''
  );
}

it('draws the bin without the pencil for a moderator: only the author edits (2026-11-02)', () => {
  const labels = menuLabels({ canManage: true, canEdit: false });
  expect(labels.some((t) => t.includes('Supprimer le post'))).toBe(true);
  expect(labels.some((t) => t.includes('Modifier le post'))).toBe(false);
});

it('draws the pencil for the author', () => {
  const labels = menuLabels({ canManage: true, canEdit: true });
  expect(labels.some((t) => t.includes('Modifier le post'))).toBe(true);
});

it('never lets the pencil follow canManage: the bin alone for a manager not served canEdit', () => {
  const labels = menuLabels({ canManage: true });
  expect(labels.some((t) => t.includes('Supprimer le post'))).toBe(true);
  expect(labels.some((t) => t.includes('Modifier le post'))).toBe(false);
});

it('offers "Republier en tant que..." to the author-officer only (D38b amended, 2026-11-29)', () => {
  const onRequestRepublication = vi.fn();
  // The author holding POST_AS_ASSO somewhere: served the gate, labelled as their own act.
  const card = mountMenu({ canRequestRepublication: true, ownPost: true, onRequestRepublication });
  card.querySelector('button')!.click();
  flushSync();
  const items = Array.from(document.body.querySelectorAll('[role="menuitem"]'));
  const own = items.find((el) => el.textContent?.includes('Republier en tant que'));
  expect(own).toBeDefined();
  expect(items.some((el) => el.textContent?.includes('Demander à republier'))).toBe(false);
  (own as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
  flushSync();
  expect(onRequestRepublication).toHaveBeenCalledTimes(1);
});

it('offers nothing to republish as to an author who speaks for no association (no gate served)', () => {
  const labels = menuLabels({ ownPost: true });
  expect(labels.some((t) => t.includes('Republier en tant que'))).toBe(false);
  expect(labels.some((t) => t.includes('Demander à republier'))).toBe(false);
});

it('keeps "Demander à republier" for a reader who is not the author', () => {
  const labels = menuLabels({ canRequestRepublication: true });
  expect(labels.some((t) => t.includes('Republier en tant que'))).toBe(false);
  expect(labels.some((t) => t.includes('Demander à republier'))).toBe(true);
});

it('offers no request entry by default', () => {
  const card = mountMenu({});
  card.querySelector('button')!.click();
  flushSync();
  const labels = Array.from(document.body.querySelectorAll('[role="menuitem"]')).map(
    (el) => el.textContent ?? ''
  );
  expect(labels.some((t) => t.includes('Demander à republier'))).toBe(false);
});

function openMenu(props: Parameters<typeof mountMenu>[0]) {
  mountMenu(props).querySelector('button')!.click();
  flushSync();
  return document.body.querySelector('[data-repost-row]') as HTMLElement | null;
}

it('draws the repost row only when the server granted it or the reader already reposted', () => {
  expect(openMenu({})).toBeNull();
});

it('reposts through the shared helper and reports the answer', async () => {
  const onRepostChange = vi.fn();
  const row = openMenu({ canRepost: true, onRepostChange });
  expect(row?.textContent).toContain('Republier pour mes abonnés');
  row!.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
  await vi.waitFor(() => expect(onRepostChange).toHaveBeenCalledWith(true));
  expect(toggleMyRepost).toHaveBeenCalledWith('p1', false);
});

it('takes the repost back when the reader already made it', async () => {
  const onRepostChange = vi.fn();
  const row = openMenu({ repostedByMe: true, onRepostChange });
  expect(row?.textContent).toContain('Annuler ma republication');
  row!.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
  await vi.waitFor(() => expect(onRepostChange).toHaveBeenCalledWith(false));
  expect(toggleMyRepost).toHaveBeenCalledWith('p1', true);
});

it('never lets a menu row icon shrink when its label wraps', () => {
  openMenu({ canRepost: true, canRequestRepublication: true });
  const rows = Array.from(document.body.querySelectorAll('[role="menuitem"]'));
  expect(rows.length).toBeGreaterThan(1);
  for (const row of rows) expect(row.className).toContain('[&>svg]:shrink-0');
});

/**
 * WP-PIN: a pin is a promotion PER SPACE. The menu draws one entry per space the server served in
 * `pinSpaces`; with exactly one it reads as the plain "Epingler", and a pin kept but not shown (a
 * 4th, "en attente") says so, so its governor can unpin it or leave it.
 */
const ICM_SE = {
  spaceId: 'space-icm',
  formation: 'ICM',
  campus: 'saint-etienne',
  state: null,
} as const;
const ISMIN_SE = {
  spaceId: 'space-ismin',
  formation: 'ISMIN',
  campus: 'saint-etienne',
  state: 'pending',
} as const;

it('pins directly with one governed space, and names each space when there are several', () => {
  expect(menuLabels({ canPin: true, pinSpaces: [ICM_SE] }).map((t) => t.trim())).toContain(
    'Épingler'
  );
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  const labels = menuLabels({ canPin: true, pinSpaces: [ICM_SE, ISMIN_SE] });
  expect(labels.some((t) => t.includes('Épingler pour ICM'))).toBe(true);
  expect(labels.some((t) => t.includes('Désépingler pour ISMIN') && t.includes('en attente'))).toBe(
    true
  );
});

it('hands the picked space to onTogglePin', () => {
  const onTogglePin = vi.fn();
  mountMenu({ canPin: true, pinSpaces: [ICM_SE, ISMIN_SE], onTogglePin })
    .querySelector('button')!
    .click();
  flushSync();
  const row = document.body.querySelector('[data-post-pin-space="space-ismin"]') as HTMLElement;
  row.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
  flushSync();
  expect(onTogglePin).toHaveBeenCalledWith(ISMIN_SE);
});

it('offers no pin entry when the server granted none', () => {
  const labels = menuLabels({ canPin: false, pinSpaces: [ICM_SE] });
  expect(labels.some((t) => t.includes('pingler'))).toBe(false);
});
