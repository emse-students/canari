/** The mailbox client types each answer at the throw: a status and a code, never a sentence. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch }));
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => '' }));

const mailbox = await import('./pairingMailbox');

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  apiFetch.mockReset();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('the pairing mailbox client', () => {
  it('joins only a live claim, with a read that never claims', async () => {
    apiFetch.mockResolvedValueOnce(answer(200, { state: 'live', messages: [] }));
    expect(await mailbox.joinPairing('ab')).toBe(true);
    apiFetch.mockResolvedValueOnce(answer(200, { state: 'none', messages: [] }));
    expect(await mailbox.joinPairing('ab')).toBe(false);
    apiFetch.mockResolvedValueOnce(answer(200, { state: 'expired', messages: [] }));
    expect(await mailbox.joinPairing('ab')).toBe(false);
    // never the claim route
    expect(apiFetch.mock.calls.map((c) => c[0]).some((u: string) => u.endsWith('/claim'))).toBe(
      false
    );
  });

  it('tells an answer from a transport failure', async () => {
    apiFetch.mockResolvedValueOnce(answer(429, {}));
    expect(mailbox.isMailboxAnswer(await mailbox.readPairing('ab').catch((e) => e))).toBe(true);
    apiFetch.mockResolvedValueOnce(answer(404, { code: 'not-claimed' }));
    const err = await mailbox.postPairing('ab', new Uint8Array([1])).catch((e) => e);
    expect(mailbox.isMailboxAnswer(err)).toBe(true);
    expect(mailbox.isMailboxAnswer(new TypeError('network'))).toBe(false);
    apiFetch.mockResolvedValueOnce(answer(503, {}));
    const down = await mailbox.postPairing('ab', new Uint8Array([1])).catch((e) => e);
    expect(mailbox.isMailboxAnswer(down)).toBe(false);
  });

  it('reads a claim as claimed, replaced-expired or taken, by status and code', async () => {
    apiFetch.mockResolvedValueOnce(answer(200, { state: 'claimed' }));
    expect(await mailbox.claimPairing('ab')).toBe('claimed');
    apiFetch.mockResolvedValueOnce(answer(200, { state: 'replaced-expired' }));
    expect(await mailbox.claimPairing('ab')).toBe('replaced-expired');
    apiFetch.mockResolvedValueOnce(answer(409, { code: 'pairing-taken' }));
    expect(await mailbox.claimPairing('ab')).toBe('taken');
    expect(apiFetch.mock.calls[0][0]).toBe('/api/vss/pairing/ab/claim');
  });

  it('lets any other refusal through: the throttle and the cap are not a taken address', async () => {
    apiFetch.mockResolvedValueOnce(answer(409, { code: 'too-many-pairings' }));
    await expect(mailbox.claimPairing('ab')).rejects.toMatchObject({ status: 409 });
    apiFetch.mockResolvedValueOnce(answer(429, {}));
    await expect(mailbox.claimPairing('ab')).rejects.toMatchObject({ status: 429 });
  });

  it('decodes the messages of a live read and nothing of an expired one', async () => {
    apiFetch.mockResolvedValueOnce(answer(200, { state: 'live', messages: [btoa('\x01\x02')] }));
    const live = await mailbox.readPairing('ab');
    expect(live.state).toBe('live');
    expect([...live.messages[0]]).toEqual([1, 2]);
    apiFetch.mockResolvedValueOnce(answer(200, { state: 'expired', messages: [] }));
    expect(await mailbox.readPairing('ab')).toEqual({ state: 'expired', messages: [] });
  });

  it('posts the bytes as base64, the same bytes on a retry', async () => {
    apiFetch.mockResolvedValue(new Response(null, { status: 204 }));
    const bytes = new Uint8Array([250, 251, 252]);
    await mailbox.postPairing('ab', bytes);
    await mailbox.postPairing('ab', bytes);
    const bodies = apiFetch.mock.calls.map((c) => c[1].body);
    expect(bodies[0]).toBe(bodies[1]);
    expect(JSON.parse(bodies[0]).message).toBe(btoa('\xfa\xfb\xfc'));
  });
});
