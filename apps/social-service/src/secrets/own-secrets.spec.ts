import {
  GUEST_TOKEN_SECRET_ENV,
  VSS_WORK_SECRET_ENV,
  assertOwnSecretsConfigured,
  guestTokenSecret,
  ownSecret,
  vssWorkSecret,
} from './own-secrets';

describe('the secrets of the derived keys', () => {
  const both = { [GUEST_TOKEN_SECRET_ENV]: 'guest', [VSS_WORK_SECRET_ENV]: 'work' };

  it('reads each key from its own variable', () => {
    expect(guestTokenSecret(both)).toBe('guest');
    expect(vssWorkSecret(both)).toBe('work');
  });

  it('never stands JWT_SECRET in for a missing one', () => {
    const jwtOnly = { JWT_SECRET: 'the-platform-secret' };
    expect(() => guestTokenSecret(jwtOnly)).toThrow(GUEST_TOKEN_SECRET_ENV);
    expect(() => vssWorkSecret(jwtOnly)).toThrow(VSS_WORK_SECRET_ENV);
  });

  it('refuses an empty value as it refuses an unset one', () => {
    expect(() => ownSecret('X', { X: '' })).toThrow('X is required');
  });

  it('refuses the boot when either is missing, naming it', () => {
    expect(() => assertOwnSecretsConfigured(both)).not.toThrow();
    expect(() => assertOwnSecretsConfigured({ [VSS_WORK_SECRET_ENV]: 'work' })).toThrow(
      GUEST_TOKEN_SECRET_ENV
    );
    expect(() => assertOwnSecretsConfigured({ [GUEST_TOKEN_SECRET_ENV]: 'guest' })).toThrow(
      VSS_WORK_SECRET_ENV
    );
  });
});
