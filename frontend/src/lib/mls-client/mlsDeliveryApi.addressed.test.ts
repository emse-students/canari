import { describe, expect, it, vi } from 'vitest';
import { AddressedUnsupportedError, MlsDeliveryApi } from './mlsDeliveryApi';
import {
  DELIVERY,
  addressedHistoryAnswer,
  addressedKeyMaterial,
  isConversationDelivery,
  reactionNotice,
} from './frameDelivery';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * An ADDRESSED frame - a Graine answer to one device's seed request (channel-encryption section 23)
 * - names its recipients on the wire, and every other frame names none, which every server reads as
 * "the whole group".
 */
describe('postApplicationMessage and the frame it addresses', () => {
  function bodyOf(
    delivery: Parameters<MlsDeliveryApi['postApplicationMessage']>[2],
    messageId?: string
  ) {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
      );
    const api = new MlsDeliveryApi({
      environment: testServiceEnvironment(),
      historyUrl: 'https://example.test',
      getToken: async () => 'token',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    return api
      .postApplicationMessage('g1', 'AAAA', delivery, messageId)
      .then(() => JSON.parse(String(fetchImpl.mock.calls[0][1].body)) as Record<string, unknown>);
  }

  it('sends the addressed device as `recipientDevices`, durable and silent', async () => {
    const body = await bodyOf(addressedKeyMaterial('bob:bob-phone'));

    expect(body.recipientDevices).toEqual(['bob:bob-phone']);
    expect(body.durable).toBe(true);
    expect(body.silent).toBe(true);
  });

  // THE RECEIPT A GROUP PICTURE STATEMENT IS DATED BY: the server writes one only for a send naming
  // its frame, so the id has to be ON THE WIRE (the review found no client ever sent it).
  it('names the frame on the wire so the server keeps a receipt of it', async () => {
    const body = await bodyOf(DELIVERY.visible, 'frame-id_1');
    expect(body.messageId).toBe('frame-id_1');
  });

  it('names nothing when no id is given, or when the id is not the shape the server accepts', async () => {
    expect(await bodyOf(DELIVERY.visible)).not.toHaveProperty('messageId');
    expect(await bodyOf(DELIVERY.visible, 'has a space')).not.toHaveProperty('messageId');
  });

  it('sends no `recipientDevices` at all for a frame meant for the whole group', async () => {
    // Absent, never empty: the server refuses an empty list rather than read it as "everyone".
    const body = await bodyOf(DELIVERY.keyMaterial);

    expect('recipientDevices' in body).toBe(false);
  });

  it('names the author a reaction notice rings, and a plain mutation names nobody', async () => {
    const notice = await bodyOf(reactionNotice('alice'));
    expect(notice.notifyUserId).toBe('alice');
    expect(notice.silent).toBe(true);
    expect(notice.durable).toBe(true);
    // Absent, never empty: a server predating the field refuses the key.
    expect('notifyUserId' in (await bodyOf(DELIVERY.mutation))).toBe(false);
  });

  it('sends a history answer to the asking device, transport', async () => {
    const body = await bodyOf(addressedHistoryAnswer('bob:bob-phone'));

    expect(body.recipientDevices).toEqual(['bob:bob-phone']);
    expect(body.durable).toBe(false);
  });
});

/**
 * Step A: a server refuses an addressed conversation frame to a device that did not declare the
 * capability - that refusal is TYPED, so the answerer answers nobody rather than reading prose.
 */
describe('an addressed history answer the server cannot route', () => {
  const api = (res: Response) =>
    new MlsDeliveryApi({
      environment: testServiceEnvironment(),
      historyUrl: 'https://example.test',
      getToken: async () => 'token',
      fetchImpl: vi.fn().mockResolvedValue(res) as unknown as typeof fetch,
    });

  it('throws AddressedUnsupportedError naming the devices', async () => {
    const failure = await api(
      new Response(JSON.stringify({ error: 'addressed_unsupported', devices: ['bob:bob-phone'] }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })
    )
      .postApplicationMessage('g1', 'AAAA', addressedHistoryAnswer('bob:bob-phone'))
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(AddressedUnsupportedError);
    expect((failure as AddressedUnsupportedError).devices).toEqual(['bob:bob-phone']);
  });

  it('a 400 on a frame for the whole group is never read as one', async () => {
    const failure = await api(
      new Response(JSON.stringify({ error: 'addressed_unsupported' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })
    )
      .postApplicationMessage('g1', 'AAAA', DELIVERY.transport)
      .catch((e: unknown) => e);

    expect(failure).not.toBeInstanceOf(AddressedUnsupportedError);
  });
});

/**
 * ROLLBACK: a delivery service older than the reaction hint refuses the key it does not know with a
 * typed 400. The reaction must not stay in the outbox: it is sent again without the hint.
 */
describe('a server that refuses the reaction hint', () => {
  const refusal = () =>
    new Response(JSON.stringify({ error: 'send_field_refused' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  const accepted = () =>
    new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  const setup = (answers: Response[]) => {
    const fetchImpl = vi.fn();
    for (const a of answers) fetchImpl.mockResolvedValueOnce(a);
    const api = new MlsDeliveryApi({
      environment: testServiceEnvironment(),
      historyUrl: 'https://example.test',
      getToken: async () => 'token',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    return { api, fetchImpl };
  };
  const sentBody = (fetchImpl: ReturnType<typeof vi.fn>, i: number) =>
    JSON.parse(String(fetchImpl.mock.calls[i][1].body)) as Record<string, unknown>;

  it('sends the frame again without the hint instead of failing it', async () => {
    const { api, fetchImpl } = setup([refusal(), accepted()]);
    await api.postApplicationMessage('g1', 'AAAA', reactionNotice('alice'));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sentBody(fetchImpl, 0).notifyUserId).toBe('alice');
    expect('notifyUserId' in sentBody(fetchImpl, 1)).toBe(false);
  });

  it('does not loop when the refusal comes back without the hint', async () => {
    const { api, fetchImpl } = setup([refusal(), refusal()]);
    await expect(
      api.postApplicationMessage('g1', 'AAAA', reactionNotice('alice'))
    ).rejects.toBeDefined();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe('whether the server routes addressed history answers', () => {
  const answering = (body: unknown) =>
    new MlsDeliveryApi({
      environment: testServiceEnvironment(),
      historyUrl: 'https://example.test',
      getToken: async () => 'token',
      fetchImpl: vi.fn(
        async () =>
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
      ) as unknown as typeof fetch,
    });

  it('is read from the exclusions answer', async () => {
    const api = answering({ exclusions: {}, withheld: { me: [] }, addressedAnswers: true });
    expect(await api.getAddressedAnswersSupported('g1')).toBe(true);
  });

  it('is false from a server that predates it', async () => {
    const api = answering({ exclusions: {}, withheld: { me: [] } });
    expect(await api.getAddressedAnswersSupported('g1')).toBe(false);
  });
});

/**
 * The leaf-refresh clock (`scheduleLeafRefresh`) waits for conversation activity and never for key
 * material: a reaction notice is a fresh object, so only its hint tells it from a seed.
 */
describe('isConversationDelivery', () => {
  it('holds for a message, a mutation and a reaction notice', () => {
    expect(isConversationDelivery(DELIVERY.visible)).toBe(true);
    expect(isConversationDelivery(DELIVERY.mutation)).toBe(true);
    expect(isConversationDelivery(reactionNotice('alice'))).toBe(true);
  });

  it('never holds for key material, transport or an addressed answer', () => {
    expect(isConversationDelivery(DELIVERY.keyMaterial)).toBe(false);
    expect(isConversationDelivery(DELIVERY.transport)).toBe(false);
    expect(isConversationDelivery(addressedKeyMaterial('bob:bob-phone'))).toBe(false);
  });
});
