// @vitest-environment happy-dom
/**
 * A UNIVERSAL-SEARCH MESSAGE HIT OPENS ITS CONVERSATION AT THE MESSAGE (`pendingMessageJump.ts`):
 * once the entry is revealed, the list goes to the message - paging older history in first when the
 * message is not held - and outlines its bubble. An ask for another conversation does nothing.
 */
import { flushSync, mount, unmount } from 'svelte';
import { adoptTransitionAnimations } from '../../../test/adoptTransitionAnimations';
import { flushMacrotask } from '../../../test/flush';

const undoAnimations = adoptTransitionAnimations();
afterAll(() => undoAnimations());

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: {},
  globalNotifs: {},
  appendLog: vi.fn(),
}));
vi.mock('$lib/stores/presenceStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/presenceStore')>()),
  watchUsers: () => {},
  unwatchUsers: () => {},
}));
vi.mock('$lib/utils/users/displayName', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/users/displayName')>()),
  resolveUserDisplayName: async (id: string) => id,
}));
vi.mock('$lib/utils/userAvatarCache', () => ({
  resolveUserAvatarDisplay: async () => ({ kind: 'none' as const }),
  releaseUserAvatarDisplay: () => {},
}));

const { default: ChatArea } = await import('./ChatArea.svelte');
const { useConversations } = await import('$lib/composables/useConversations.svelte');
const { requestMessageJump, clearMessageJump } = await import('$lib/utils/chat/pendingMessageJump');

const message = (id: string, second: number, content: string) => ({
  id,
  senderId: 'alice',
  content,
  timestamp: new Date(Date.UTC(2026, 10, 11, 9, 0, second)),
  isOwn: false,
});

const HIGHLIGHT = 'chat-message-jump-highlight';

function setup(
  opts: {
    older?: boolean;
    switchAway?: boolean;
    neverLoads?: boolean;
    /** The target appears only after this many pages (a conversation of any size). */
    deepPages?: number;
    stored?: boolean | null | 'throws';
  } = {}
) {
  let pagesRead = 0;
  const convs = useConversations();
  const base = {
    id: 'alice',
    name: 'alice',
    contactName: 'alice',
    conversationType: 'direct',
    directPeerId: 'alice',
    lifecycle: 'active',
  };
  convs.conversations.set('alice', {
    ...base,
    messages: [message('m1', 1, 'hello'), message('m2', 2, 'hello again'), message('m3', 3, 'x')],
  } as never);
  convs.selectConversation('alice', 'tap');
  const onLoadOlderMessages = vi.fn(async () => {
    if (opts.switchAway) {
      // The reader opens ANOTHER conversation while the page is loading; the store has more.
      convs.conversations.set('bob', { ...base, id: 'bob', name: 'bob', messages: [] } as never);
      convs.selectConversation('bob', 'tap');
      return true;
    }
    // One page of older history lands in the conversation, and the store has no more.
    if (opts.neverLoads) return false;
    if (opts.deepPages !== undefined) {
      pagesRead++;
      const rows = [
        message('m1', 1, 'hello'),
        message('m2', 2, 'hello again'),
        message('m3', 3, 'x'),
      ];
      // Earlier pages bring nothing the reader asked for; the target lands on the last page.
      if (pagesRead < opts.deepPages) return true;
      convs.conversations.set('alice', {
        ...base,
        messages: [message('deep', 0, 'older'), ...rows],
      } as never);
      return false;
    }
    convs.conversations.set('alice', {
      ...base,
      messages: [
        message('m0', 0, 'the old one'),
        message('m1', 1, 'hello'),
        message('m2', 2, 'hello again'),
        message('m3', 3, 'x'),
      ],
    } as never);
    return false;
  });
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(ChatArea, {
    target,
    props: {
      get conversation() {
        return convs.currentConvo;
      },
      currentUserId: 'me',
      messageText: '',
      onMessageChange: () => {},
      onSend: () => {},
      onInviteMembers: () => {},
      ...(opts.stored !== undefined
        ? {
            onMessageStored: vi.fn(async () => {
              if (opts.stored === 'throws') throw new Error('store down');
              return opts.stored as boolean | null;
            }),
          }
        : {}),
      ...(opts.older || opts.switchAway || opts.neverLoads || opts.deepPages !== undefined
        ? { onLoadOlderMessages }
        : {}),
    } as never,
  });
  flushSync();
  const highlighted = () =>
    [...target.querySelectorAll(`.${HIGHLIGHT}`)]
      .map((e) => e.closest('[id^="msg-"]')?.id)
      .join(',');
  const dispose = () => {
    void unmount(app);
    target.remove();
  };
  return {
    highlighted,
    dispose,
    onLoadOlderMessages,
    app: app as unknown as { jumpToMessage: (id: string) => Promise<boolean> },
  };
}

const toasts = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('$lib/stores/toast.svelte', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/toast.svelte')>()),
  showToast: toasts.showToast,
}));

afterEach(() => {
  clearMessageJump();
  toasts.showToast.mockClear();
});

describe('a message hit opens the conversation at the message', () => {
  it('lands on the asked message of a held window and outlines its bubble', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    requestMessageJump('alice', 'm1');
    const s = setup();
    try {
      await vi.waitFor(() => expect(s.highlighted()).toBe('msg-m1'));
    } finally {
      s.dispose();
    }
  });

  it('pages older history in when the message is not held yet', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    requestMessageJump('alice', 'm0');
    const s = setup({ older: true });
    try {
      await vi.waitFor(() => expect(s.highlighted()).toBe('msg-m0'));
      expect(s.onLoadOlderMessages).toHaveBeenCalled();
    } finally {
      s.dispose();
    }
  });

  it('does nothing for an ask that names another conversation', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    requestMessageJump('bob', 'm1');
    const s = setup();
    try {
      for (let i = 0; i < 5; i++) await flushMacrotask();
      expect(s.highlighted()).toBe('');
    } finally {
      s.dispose();
    }
  });

  it('stops paging when the reader opens another conversation meanwhile', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    requestMessageJump('alice', 'm0');
    const s = setup({ switchAway: true });
    try {
      await vi.waitFor(() => expect(s.onLoadOlderMessages).toHaveBeenCalled());
      for (let i = 0; i < 5; i++) await flushMacrotask();
      expect(s.onLoadOlderMessages).toHaveBeenCalledTimes(1);
      expect(s.highlighted()).toBe('');
    } finally {
      s.dispose();
    }
  });
});

describe('jumpToMessage, the attachments tab entry', () => {
  it('pages older history in for an old message, then outlines it', async () => {
    const s = setup({ older: true });
    try {
      expect(await s.app.jumpToMessage('m0')).toBe(true);
      expect(s.onLoadOlderMessages).toHaveBeenCalled();
      expect(s.highlighted()).toBe('msg-m0');
      expect(toasts.showToast).not.toHaveBeenCalled();
    } finally {
      s.dispose();
    }
  });

  it('tells the reader when the message is gone from the history', async () => {
    const s = setup({ neverLoads: true });
    try {
      expect(await s.app.jumpToMessage('deleted-one')).toBe(false);
      expect(s.onLoadOlderMessages).toHaveBeenCalled();
      expect(toasts.showToast).toHaveBeenCalledWith(
        expect.stringContaining("plus dans l'historique")
      );
    } finally {
      s.dispose();
    }
  });

  it('reaches a message beyond any page cap, one page per read', async () => {
    const s = setup({ deepPages: 130, stored: true });
    try {
      expect(await s.app.jumpToMessage('deep')).toBe(true);
      expect(s.onLoadOlderMessages).toHaveBeenCalledTimes(130);
      expect(toasts.showToast).not.toHaveBeenCalled();
    } finally {
      s.dispose();
    }
  });

  it('tells a message the store no longer holds at once, without paging', async () => {
    const s = setup({ deepPages: 130, stored: false });
    try {
      expect(await s.app.jumpToMessage('deep')).toBe(false);
      expect(s.onLoadOlderMessages).not.toHaveBeenCalled();
      expect(toasts.showToast).toHaveBeenCalledTimes(1);
    } finally {
      s.dispose();
    }
  });

  it('runs one load for two rapid taps on the same message', async () => {
    const s = setup({ deepPages: 5, stored: true });
    try {
      const [a, b] = await Promise.all([s.app.jumpToMessage('deep'), s.app.jumpToMessage('deep')]);
      expect([a, b]).toEqual([true, true]);
      expect(s.onLoadOlderMessages).toHaveBeenCalledTimes(5);
    } finally {
      s.dispose();
    }
  });

  it('a tap on another message retires the running jump with no toast', async () => {
    const s = setup({ deepPages: 5, stored: true });
    try {
      const first = s.app.jumpToMessage('deep');
      const second = s.app.jumpToMessage('m1');
      expect(await first).toBe(false);
      expect(await second).toBe(true);
      expect(s.onLoadOlderMessages).not.toHaveBeenCalled();
      expect(toasts.showToast).not.toHaveBeenCalled();
    } finally {
      s.dispose();
    }
  });

  it('a lookup that throws still pages, and warns', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = setup({ deepPages: 3, stored: 'throws' });
    try {
      expect(await s.app.jumpToMessage('deep')).toBe(true);
      expect(s.onLoadOlderMessages).toHaveBeenCalledTimes(3);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('store lookup'));
    } finally {
      s.dispose();
    }
  });

  it('a store that cannot say (null) still pages', async () => {
    const s = setup({ deepPages: 3, stored: null });
    try {
      expect(await s.app.jumpToMessage('deep')).toBe(true);
      expect(s.onLoadOlderMessages).toHaveBeenCalledTimes(3);
      expect(toasts.showToast).not.toHaveBeenCalled();
    } finally {
      s.dispose();
    }
  });
});
