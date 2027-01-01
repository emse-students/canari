// @vitest-environment happy-dom
/**
 * THE SEND NEVER WAITS FOR A LINK PREVIEW. The preview is fetched while the person types; at send the
 * message takes what is ready: a finished preview is sealed, anything else is the bare `{ url }`
 * marker ("none made", never "absent", which would send every reader to fetch).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendChatMessage } from '$lib/utils/chat/messaging';
import { decodeAppMessage } from '$lib/proto/codec';
import type { Conversation } from '$lib/types';
import { openSalonSendGate, resetSalonSendGate } from '$lib/utils/graine/salonSendGate';
import {
  COMPOSE_DEBOUNCE_MS,
  notifyComposeText,
  resetComposePreviews,
} from '$lib/linkPreview/senderLinkPreview';

const apiFetch = vi.fn();
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));
vi.mock('$lib/utils/apiUrl', () => ({ deliveryUrl: () => 'https://canari.example' }));

const sendEncryptedChannelMessage = vi.fn();
vi.mock('$lib/utils/chat/channelCrypto', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  sendEncryptedChannelMessage: (...a: unknown[]) => sendEncryptedChannelMessage(...a),
}));

const conversation = {
  id: 'channel_c1',
  name: 'channel_c1',
  lifecycle: 'active',
  messages: [],
} as unknown as Conversation;

const TEXT = 'see https://example.com/a';

async function send(text = TEXT) {
  await sendChatMessage(text, 'channel_c1', null, {
    userId: 'me',
    conversation,
    deviceKeyB64: 'k',
    mlsService: {} as unknown,
    log: () => {},
    addMessageToChat: async () => {},
    patchSalonEcho: () => {},
  } as never);
  return decodeAppMessage(sendEncryptedChannelMessage.mock.calls[0][1] as Uint8Array)!;
}

beforeEach(() => {
  localStorage.clear();
  sendEncryptedChannelMessage.mockReset();
  sendEncryptedChannelMessage.mockResolvedValue({});
  apiFetch.mockReset();
  resetComposePreviews();
  resetSalonSendGate();
  openSalonSendGate('c1');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  resetComposePreviews();
  vi.useRealTimers();
});

describe('a text with a link, sent', () => {
  it('goes at once with the bare marker while the compose-time fetch is still pending', async () => {
    apiFetch.mockReturnValue(new Promise(() => {}));
    notifyComposeText(TEXT, () => {});
    vi.advanceTimersByTime(COMPOSE_DEBOUNCE_MS);
    expect(apiFetch).toHaveBeenCalledTimes(1);

    const app = await send();

    expect(app.text?.linkPreview?.url).toBe('https://example.com/a');
    expect(app.text?.linkPreview?.title).toBeFalsy();
  });

  it('goes with the bare marker when nothing was ever prefetched (a forward, a quick reply)', async () => {
    const app = await send();
    expect(apiFetch).not.toHaveBeenCalled();
    expect(app.text?.linkPreview?.url).toBe('https://example.com/a');
  });

  it('seals a preview that finished before the send', async () => {
    apiFetch.mockResolvedValue(
      new Response(JSON.stringify({ title: 'Ready title' }), { status: 200 })
    );
    notifyComposeText(TEXT, () => {});
    vi.advanceTimersByTime(COMPOSE_DEBOUNCE_MS);
    for (let i = 0; i < 10; i += 1) await Promise.resolve();

    const app = await send();

    expect(app.text?.linkPreview?.title).toBe('Ready title');
  });

  it('carries no preview field at all when the text has no link', async () => {
    const app = await send('hello');
    expect(app.text?.linkPreview).toBeFalsy();
  });
});

describe('the compose-time fetch', () => {
  it('waits for the typing to rest, and the latest link wins', () => {
    apiFetch.mockReturnValue(new Promise(() => {}));
    notifyComposeText('https://exa', () => {});
    notifyComposeText('https://example.com/a', () => {});
    vi.advanceTimersByTime(COMPOSE_DEBOUNCE_MS - 1);
    expect(apiFetch).not.toHaveBeenCalled();
    notifyComposeText('https://example.com/b', () => {});
    vi.advanceTimersByTime(COMPOSE_DEBOUNCE_MS);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(String(apiFetch.mock.calls[0][0])).toContain(
      encodeURIComponent('https://example.com/b')
    );
  });

  it('aborts a pending fetch when the draft moves to another link', () => {
    apiFetch.mockReturnValue(new Promise(() => {}));
    notifyComposeText('https://example.com/a', () => {});
    vi.advanceTimersByTime(COMPOSE_DEBOUNCE_MS);
    const signal = apiFetch.mock.calls[0][1].signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    notifyComposeText('https://example.com/b', () => {});
    expect(signal.aborted).toBe(true);
  });
});
