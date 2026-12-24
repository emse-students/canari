import { leadSelectedConversation } from './leadSelectedConversation';

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('leadSelectedConversation', () => {
  it('leads the selected group and hands back the client release', () => {
    const release = vi.fn();
    const leadGroup = vi.fn(() => release);
    const stop = leadSelectedConversation('group-1', () => ({ leadGroup }));
    expect(leadGroup).toHaveBeenCalledWith('group-1');
    stop();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it.each([null, undefined, ''])('leads nothing for %j (no MLS group selected)', (none) => {
    const leadGroup = vi.fn(() => () => {});
    leadSelectedConversation(none, () => ({ leadGroup }))();
    expect(leadGroup).not.toHaveBeenCalled();
  });

  it('leads nothing while no client is up', () => {
    expect(() => leadSelectedConversation('group-1', () => null)()).not.toThrow();
  });

  it('a client that refuses costs the lead only, never the caller', () => {
    const stop = leadSelectedConversation('group-1', () => ({
      leadGroup: () => {
        throw new Error('client replaced');
      },
    }));
    expect(() => stop()).not.toThrow();
  });
});
