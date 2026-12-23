import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MlsDeliveryApi, NotAGroupMemberError } from './mlsDeliveryApi';
import { AccountSuspendedError, SessionExpiredError } from '$lib/stores/authErrors';
import {
  clearAccountSuspension,
  getAccountSuspension,
  onAccountSuspended,
} from '$lib/stores/accountSuspension';
import { classifyExitFailure } from '$lib/utils/chat/pendingGroupExits';
import { askPinStatus } from '$lib/composables/session/pinStatus';
import { refusalOrigin } from '$lib/utils/apiJson';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * THE 403 OF A SUSPENDED ACCOUNT TOUCHES NOTHING (charter principle 2). nginx writes it in Nest's
 * envelope - `statusCode` repeats the 403 - so the membership readers used to take it for "you are not
 * in this group" and retired conversations, forgot owed exits and signed the person out. It is typed
 * ONCE at the seam, and no 403 reader ever sees it.
 */

/** The exact body of nginx's `@api_error_403` (infrastructure/local/Dockerfile.frontend). */
const NGINX_SUSPENDED = {
  statusCode: 403,
  code: 'ACCOUNT_SUSPENDED',
  message: 'This account is suspended',
};

const suspendedAnswer = (): Response =>
  new Response(JSON.stringify(NGINX_SUSPENDED), {
    status: 403,
    headers: { 'content-type': 'application/json' },
  });

const api = () =>
  new MlsDeliveryApi({
    environment: testServiceEnvironment(),
    historyUrl: 'https://example.test',
    getToken: async () => 'token',
    fetchImpl: vi.fn(async () => suspendedAnswer()) as unknown as typeof fetch,
  });

beforeEach(() => {
  clearAccountSuspension();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

afterEach(() => {
  clearAccountSuspension();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the nginx ACCOUNT_SUSPENDED body is read as no membership verdict', () => {
  it.each([
    ['getGroupMembers', (a: MlsDeliveryApi) => a.getGroupMembers('g1')],
    ['fetchGroupInfo', (a: MlsDeliveryApi) => a.fetchGroupInfo('g1')],
    ['fetchCommitsSince', (a: MlsDeliveryApi) => a.fetchCommitsSince('g1', 3)],
    ['deleteGroupOnServer', (a: MlsDeliveryApi) => a.deleteGroupOnServer('g1')],
  ])('%s throws AccountSuspendedError, never NotAGroupMemberError', async (_name, call) => {
    const failure = await call(api()).catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(AccountSuspendedError);
    expect(failure).not.toBeInstanceOf(NotAGroupMemberError);
    expect(failure).not.toBeInstanceOf(SessionExpiredError);
  });

  it('raises the screen and stops the sockets from that one seam', async () => {
    const stopped = vi.fn();
    const off = onAccountSuspended(stopped);

    await api()
      .getGroupMembers('g1')
      .catch(() => undefined);

    expect(getAccountSuspension()).not.toBeNull();
    expect(stopped).toHaveBeenCalledTimes(1);
    off();
  });

  it('an owed exit is KEPT: the exit classifier reads it as no answer, never as already gone', async () => {
    const failure = await api()
      .deleteGroupOnServer('g1')
      .catch((e: unknown) => e);

    expect(classifyExitFailure(failure)).toBe('unreachable');
  });

  it('refusalOrigin itself reads the body as no verdict, for a reader that bypasses the seam', async () => {
    expect(await refusalOrigin(suspendedAnswer())).toBe('edge');
  });

  it('a genuine membership 403 of the delivery service is still a membership verdict', async () => {
    const real = new MlsDeliveryApi({
      environment: testServiceEnvironment(),
      historyUrl: 'https://example.test',
      getToken: async () => 'token',
      fetchImpl: vi.fn(async () =>
        Response.json(
          { statusCode: 403, message: 'Forbidden' },
          { status: 403, headers: { 'content-type': 'application/json' } }
        )
      ) as unknown as typeof fetch,
    });

    await expect(real.getGroupMembers('g1')).rejects.toBeInstanceOf(NotAGroupMemberError);
    expect(getAccountSuspension()).toBeNull();
  });
});

describe('the PIN status reader', () => {
  it('does not end the session on a suspension: it waits, with nothing ended', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => suspendedAnswer())
    );

    const out = await askPinStatus({
      baseUrl: 'https://x',
      userId: 'u',
      getToken: async () => 'token',
      log: () => {},
    });

    expect(out.kind).toBe('unanswered');
    expect(getAccountSuspension()).not.toBeNull();
  });
});
