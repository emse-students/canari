import { BadRequestException } from '@nestjs/common';
import { parseBody } from '../testing/bodyPipe';
import {
  ChangePinBodyDto,
  CheckPinVerifierBodyDto,
  FenceResetAttemptBodyDto,
  ResetPinBodyDto,
} from './security-bodies.dto';

const refused = (p: Promise<unknown>) => expect(p).rejects.toBeInstanceOf(BadRequestException);
const HEX = 'a'.repeat(64);

describe('security (PIN) request bodies', () => {
  it('pin-check accepts the current and the legacy shape, refuses a stray key', async () => {
    await expect(
      parseBody(CheckPinVerifierBodyDto, {
        userId: 'u',
        verifier: HEX,
        deviceId: 'd',
        salt: 's',
        intent: 'unlock',
      })
    ).resolves.toBeDefined();
    // An app older than `intent`, `salt` and `deviceId` sends the verifier alone.
    await expect(
      parseBody(CheckPinVerifierBodyDto, { userId: 'u', verifier: HEX })
    ).resolves.toBeDefined();
    await refused(parseBody(CheckPinVerifierBodyDto, { userId: 'u', verifier: HEX, pin: '1234' }));
    await refused(parseBody(CheckPinVerifierBodyDto, { verifier: 'x'.repeat(1025) }));
  });

  it('pin-change accepts the client shape, refuses a stray key', async () => {
    await expect(
      parseBody(ChangePinBodyDto, { userId: 'u', oldVerifier: HEX, newVerifier: HEX })
    ).resolves.toBeDefined();
    await refused(parseBody(ChangePinBodyDto, { userId: 'u', pin: '1234' }));
  });

  it('pin-reset accepts the legacy (no attempt) and current shape, refuses a stray key', async () => {
    await expect(parseBody(ResetPinBodyDto, { userId: 'u' })).resolves.toBeDefined();
    await expect(
      parseBody(ResetPinBodyDto, { userId: 'u', attempt: 'a', deviceId: 'd' })
    ).resolves.toBeDefined();
    await refused(parseBody(ResetPinBodyDto, { userId: 'u', force: true }));
  });

  it('pin-reset-fence accepts the client shape, refuses a stray key', async () => {
    await expect(
      parseBody(FenceResetAttemptBodyDto, { userId: 'u', attempt: 'a' })
    ).resolves.toBeDefined();
    await refused(parseBody(FenceResetAttemptBodyDto, { userId: 'u', attempt: 'a', x: 1 }));
  });

  it('never carries a refused value into the error message', async () => {
    const err = (await parseBody(ChangePinBodyDto, { secret: 'hunter2' }).catch(
      (e: unknown) => e
    )) as Error;
    expect(JSON.stringify(err.message)).not.toContain('hunter2');
  });
});
