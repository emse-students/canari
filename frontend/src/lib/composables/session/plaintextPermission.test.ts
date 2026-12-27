import { mayWritePushPlaintext, registerPlaintextGuard } from './plaintextPermission';

describe('mayWritePushPlaintext', () => {
  it('needs the login guard AND the same account, and answers the guard live', () => {
    let holds = true;
    registerPlaintextGuard(() => holds);
    expect(mayWritePushPlaintext('u1', 'u1')).toBe(true);
    expect(mayWritePushPlaintext('u1', 'u2')).toBe(false);
    expect(mayWritePushPlaintext('u1', null)).toBe(false);
    holds = false; // device not confirmed / login aborted / signed out
    expect(mayWritePushPlaintext('u1', 'u1')).toBe(false);
  });
});
