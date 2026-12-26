import { Logger } from '@nestjs/common';
import axios from 'axios';
import { LydiaVault } from './lydia-vault';

jest.mock('axios', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() } }));
const get = jest.fn();
const post = jest.fn();
(axios.get as unknown) = get;
(axios.post as unknown) = post;

const OLD = { ...process.env };
const notFound = Object.assign(new Error('Request failed with status code 404'), {
  response: { status: 404 },
});

beforeEach(() => {
  process.env.INTERNAL_SECRET = 'test-secret';
  // The legacy environment pair is read by nothing: set here to prove it.
  process.env.LYDIA_PROVIDER_TOKEN = 'env-pub';
  process.env.LYDIA_PROVIDER_PRIVATE_TOKEN = 'env-priv';
  for (const m of ['log', 'warn', 'error', 'debug'] as const) {
    jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined);
  }
});
afterEach(() => {
  process.env = { ...OLD };
  jest.restoreAllMocks();
  get.mockReset();
  post.mockReset();
});

describe('LydiaVault.providerPair - the vault is the only source of the pair', () => {
  it('an empty vault answers empty: the environment pair is NOT read and nothing is posted', async () => {
    get.mockResolvedValue({ data: { providerToken: null, providerPrivateToken: null } });
    await expect(new LydiaVault().providerPair()).resolves.toEqual({
      providerToken: null,
      providerPrivateToken: null,
    });
    expect(post).not.toHaveBeenCalled();
  });

  it('a held pair is returned as stored', async () => {
    get.mockResolvedValue({
      data: { providerToken: 'admin-pub', providerPrivateToken: ' admin-priv ' },
    });
    await expect(new LydiaVault().providerPair()).resolves.toEqual({
      providerToken: 'admin-pub',
      providerPrivateToken: 'admin-priv',
    });
  });

  it('a 404 or a transport failure throws: it is not "no credentials"', async () => {
    get.mockRejectedValueOnce(notFound);
    await expect(new LydiaVault().providerPair()).rejects.toMatchObject({
      response: { status: 404 },
    });
    get.mockRejectedValueOnce(new Error('ECONNRESET'));
    await expect(new LydiaVault().providerPair()).rejects.toThrow('ECONNRESET');
  });
});
