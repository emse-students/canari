// @vitest-environment happy-dom
/**
 * A forwarded text sent to a salon keeps its marker in everything the send builds: the sealed payload
 * (`salonTextPayload`), the echo `queueSalonSend` draws, and the unsent ledger entry a restart resumes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sendChatMessage } from '$lib/utils/chat/messaging';
import { decodeAppMessage } from '$lib/proto/codec';
import { parseEnvelope } from '$lib/envelope';
import type { Conversation } from '$lib/types';
import { openSalonSendGate, resetSalonSendGate } from '$lib/utils/graine/salonSendGate';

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

type LedgerEntry = { forwarded?: boolean };
let ledgerAtPost: LedgerEntry[] = [];

async function send(opts?: { forwarded?: boolean }) {
  const echoes: string[] = [];
  await sendChatMessage(
    'hello',
    'channel_c1',
    null,
    {
      userId: 'me',
      conversation,
      deviceKeyB64: 'k',
      mlsService: {} as unknown,
      log: () => {},
      addMessageToChat: async (_u: string, content: string) => {
        echoes.push(content);
      },
      patchSalonEcho: () => {},
    } as never,
    opts
  );
  const payload = sendEncryptedChannelMessage.mock.calls[0][1] as Uint8Array;
  return { echoes, app: decodeAppMessage(payload)!, ledger: ledgerAtPost };
}

describe('a forwarded salon text', () => {
  beforeEach(() => {
    localStorage.clear();
    sendEncryptedChannelMessage.mockReset();
    // The ledger is read AT the post: a success forgets the entry right after, so this is the only
    // moment it holds what a restart would resume.
    sendEncryptedChannelMessage.mockImplementation(async () => {
      ledgerAtPost = JSON.parse(localStorage.getItem('canari.salon-unsent.me') ?? '[]');
      return {};
    });
    resetSalonSendGate();
    openSalonSendGate('c1');
  });

  it('seals, echoes and records the marker', async () => {
    const { echoes, app, ledger } = await send({ forwarded: true });
    expect(app.text?.forwarded).toBe(true);
    expect(parseEnvelope(echoes[0])).toMatchObject({ kind: 'text', forwarded: true });
    expect(ledger[0]?.forwarded).toBe(true);
  });

  it('an ordinary salon text carries none of the three', async () => {
    const { echoes, app, ledger } = await send();
    expect(app.text?.forwarded).toBeFalsy();
    expect(parseEnvelope(echoes[0])).not.toHaveProperty('forwarded');
    expect(ledger[0]?.forwarded).toBeUndefined();
  });
});
