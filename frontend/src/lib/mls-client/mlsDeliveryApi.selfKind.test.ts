import {
  DirectConversationExistsError,
  MlsDeliveryApi,
  SelfConversationUnsupportedError,
  type MlsDeliveryFetch,
} from './mlsDeliveryApi';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * "MES NOTES" IS BELIEVED ONLY FROM THE SERVER'S OWN `kind`. A server older than migration 056
 * drops `kind: 'self'` and writes an ordinary group that seats every device; tagging that row as the
 * notes here would make the account's devices disagree about which group holds them
 * (legacy-compatibility.md, "Mes notes").
 */
function makeApi(fetchImpl: MlsDeliveryFetch): MlsDeliveryApi {
  return new MlsDeliveryApi({
    environment: testServiceEnvironment(),
    historyUrl: 'https://test.local',
    getToken: async () => 'tok',
    fetchImpl,
  });
}

const GROUP = 'e4c1f0aa-0000-4000-8000-00000000005e';

describe('createRemoteGroup, kind self', () => {
  it('returns the group a server that knows the kind wrote as self', async () => {
    const api = makeApi(async () => Response.json({ groupId: GROUP, kind: 'self' }));
    await expect(api.createRemoteGroup(null, false, 'self')).resolves.toBe(GROUP);
  });

  it('throws the typed refusal, carrying the ordinary group, when the answer names no kind', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const api = makeApi(async () => Response.json({ groupId: GROUP, isGroup: false }));
    const refusal = await api.createRemoteGroup(null, false, 'self').catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(SelfConversationUnsupportedError);
    expect((refusal as SelfConversationUnsupportedError).groupId).toBe(GROUP);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it('throws it too when the answer names another kind', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const api = makeApi(async () => Response.json({ groupId: GROUP, kind: 'conversation' }));
    await expect(api.createRemoteGroup(null, false, 'self')).rejects.toBeInstanceOf(
      SelfConversationUnsupportedError
    );
    error.mockRestore();
  });

  it('an ordinary creation does not read the kind at all', async () => {
    const api = makeApi(async () => Response.json({ groupId: GROUP }));
    await expect(api.createRemoteGroup('Club', true)).resolves.toBe(GROUP);
  });
});

describe('createRemoteGroup, a 1:1 the server already holds', () => {
  it('throws the typed answer carrying the live group, without logging a failure', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const api = makeApi(async () =>
      Response.json(
        { code: 'DIRECT_CONVERSATION_EXISTS', message: 'exists', groupId: GROUP },
        { status: 409 }
      )
    );
    const answer = await api.createRemoteGroup('me::peer', false).catch((e: unknown) => e);
    expect(answer).toBeInstanceOf(DirectConversationExistsError);
    expect((answer as DirectConversationExistsError).groupId).toBe(GROUP);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('a 409 without its facts stays a plain failure', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const api = makeApi(async () => Response.json({ code: 'OTHER' }, { status: 409 }));
    await expect(api.createRemoteGroup('me::peer', false)).rejects.toThrow(
      'Failed to create remote group'
    );
    error.mockRestore();
  });
});
