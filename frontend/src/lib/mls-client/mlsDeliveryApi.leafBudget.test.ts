/**
 * A VERY LARGE GROUP COMMIT STAYS UNDER THE EDGE WAF'S 1000-LEAF WALL.
 *
 * `POST /api/mls/commit` carries `admits` (2 leaves each), `excludeDeviceIds` and `removes`, so a
 * commit admitting or removing a few hundred devices passes 1000 leaves and would be refused with a
 * 403 before the gate saw it. Only the TRANSPORT shape changes: above the budget the same body goes as
 * one text leaf (`packedJson`) that chat-delivery unwraps before the controller; at or under it the
 * body is byte for byte the one old servers read. docs/wiki/frontend/json-body-leaf-budget.md.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MlsDeliveryApi } from './mlsDeliveryApi';
import { JSON_BODY_LEAF_BUDGET, PACKED_BODY_KEY, countJsonLeaves } from '$lib/utils/jsonLeafBudget';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

function submitWith(admitCount: number) {
  const f = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify({ accepted: true, newEpoch: 2 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
  );
  const a = new MlsDeliveryApi({
    environment: testServiceEnvironment(),
    historyUrl: 'https://delivery.test',
    getToken: async () => 't',
    refreshToken: (async () => 't') as () => Promise<string>,
    fetchImpl: f as unknown as typeof fetch,
  });
  a.userId = 'user-a';
  a.deviceId = 'web-a';
  const admits = Array.from({ length: admitCount }, (_, i) => ({
    userId: `u${i}`,
    deviceId: `d${i}`,
  }));
  return { f, admits, done: a.submitCommit('g-1', 1, 'AQ==', undefined, 'Ag==', admits) };
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('submitCommit against the leaf budget', () => {
  it('sends a commit that fits as the plain body every server reads', async () => {
    const { f, admits, done } = submitWith(400);
    await done;
    const body = JSON.parse(String(f.mock.calls[0][1].body));
    expect(countJsonLeaves(body)).toBeLessThanOrEqual(JSON_BODY_LEAF_BUDGET);
    expect(PACKED_BODY_KEY in body).toBe(false);
    expect(body.admits).toEqual(admits);
  });

  it('packs a commit past the budget, carrying every admit unchanged', async () => {
    const { f, admits, done } = submitWith(600);
    await done;
    const body = JSON.parse(String(f.mock.calls[0][1].body));
    expect(countJsonLeaves(body)).toBe(1);
    const inner = JSON.parse(body[PACKED_BODY_KEY]);
    expect(inner.admits).toEqual(admits);
    expect(inner).toMatchObject({ groupId: 'g-1', baseEpoch: 1, proto: 'AQ==', groupInfo: 'Ag==' });
  });
});

describe('submitCommit with the Welcome of the one device it adds', () => {
  const welcome = {
    userId: 'u0',
    deviceId: 'd0',
    payload: 'V0VMQ09NRQ==',
    ratchetTree: 'VFJFRQ==',
  };

  async function submit(withWelcome: boolean) {
    const f = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(JSON.stringify({ accepted: true, newEpoch: 2 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
    );
    const a = new MlsDeliveryApi({
      environment: testServiceEnvironment(),
      historyUrl: 'https://delivery.test',
      getToken: async () => 't',
      refreshToken: (async () => 't') as () => Promise<string>,
      fetchImpl: f as unknown as typeof fetch,
    });
    a.userId = 'user-a';
    a.deviceId = 'web-a';
    await a.submitCommit(
      'g-1',
      1,
      'AQ==',
      ['user-a:web-a', 'u0:d0'],
      'Ag==',
      [{ userId: 'u0', deviceId: 'd0' }],
      undefined,
      undefined,
      undefined,
      withWelcome ? welcome : undefined
    );
    return JSON.parse(String(f.mock.calls[0][1].body));
  }

  it('carries it as `welcome` in the one request', async () => {
    const body = await submit(true);
    expect(body.welcome).toEqual(welcome);
    expect(body.admits).toEqual([{ userId: 'u0', deviceId: 'd0' }]);
  });

  it('sends no `welcome` key when there is none: the body an Add without one always was', async () => {
    const body = await submit(false);
    expect('welcome' in body).toBe(false);
  });
});
