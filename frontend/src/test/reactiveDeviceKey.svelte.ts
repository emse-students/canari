/**
 * A stand-in for `globalSession` whose device key is REACTIVE, as the real one is (`useChatSession`'s
 * `$state`): a test sets it and every effect that read it runs again - the cold-start unlock.
 */
let deviceKey = $state('');

export const globalSession = {
  get deviceKeyB64(): string {
    return deviceKey;
  },
  set deviceKeyB64(value: string) {
    deviceKey = value;
  },
};
