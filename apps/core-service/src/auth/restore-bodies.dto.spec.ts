import { BadRequestException } from '@nestjs/common';
import { parseBody } from '../testing/bodyPipe';
import { RestoreAssertionBodyDto, RestoreRegistrationBodyDto } from './restore-bodies.dto';

const registration = {
  id: 'cred-id',
  rawId: 'cred-id',
  type: 'public-key',
  authenticatorAttachment: 'platform',
  clientExtensionResults: { credProps: { rk: true } },
  response: {
    clientDataJSON: 'Y2xpZW50',
    attestationObject: 'YXR0ZXN0',
    transports: ['internal'],
    publicKeyAlgorithm: -7,
    publicKey: 'a2V5',
    authenticatorData: 'ZGF0YQ',
  },
};

describe('restore bodies (POST auth/restore/registration and /assertion)', () => {
  it('accepts the registration body the client sends and keeps what the verifier reads', async () => {
    const out = (await parseBody(RestoreRegistrationBodyDto, {
      response: registration,
      cloudBackup: true,
      previousCredentialId: 'old',
    })) as { response: typeof registration; cloudBackup: boolean };
    expect(out.cloudBackup).toBe(true);
    expect(out.response.id).toBe('cred-id');
    expect(out.response.response.attestationObject).toBe('YXR0ZXN0');
    expect(out.response.response.transports).toEqual(['internal']);
  });

  it('accepts the assertion body', async () => {
    const out = (await parseBody(RestoreAssertionBodyDto, {
      response: {
        id: 'i',
        rawId: 'i',
        type: 'public-key',
        response: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c', userHandle: 'd' },
      },
    })) as { response: { response: { signature: string } } };
    expect(out.response.response.signature).toBe('c');
  });

  it('refuses a stray key of either body, and drops an unknown credential member', async () => {
    await expect(
      parseBody(RestoreRegistrationBodyDto, { response: {}, extra: 1 })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(RestoreAssertionBodyDto, { response: {}, cloudBackup: true })
    ).rejects.toBeInstanceOf(BadRequestException);
    const out = (await parseBody(RestoreAssertionBodyDto, {
      response: { id: 'i', futureMember: 'x' },
    })) as { response: Record<string, unknown> };
    expect(out.response.futureMember).toBeUndefined();
  });

  it('bounds an opaque blob and leaves a wrong type to the handler', async () => {
    await expect(
      parseBody(RestoreAssertionBodyDto, {
        response: { response: { signature: 'x'.repeat(65_537) } },
      })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(RestoreAssertionBodyDto, { response: 'not an object' })
    ).resolves.toBeDefined();
  });
});
