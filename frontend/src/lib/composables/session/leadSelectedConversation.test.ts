import { leadSelectedConversation } from './leadSelectedConversation';
import { setMlsReady } from './mlsReadiness';
import { readFileSync } from 'node:fs';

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

  it('by default reads the READY client: nothing before readiness, the lead once it is set, never a created one', () => {
    const leadGroup = vi.fn(() => () => {});
    setMlsReady(false);
    leadSelectedConversation('group-1')();
    expect(leadGroup).not.toHaveBeenCalled();

    setMlsReady(true, { leadGroup });
    leadSelectedConversation('group-1');
    expect(leadGroup).toHaveBeenCalledWith('group-1');
    setMlsReady(false);
  });

  it('the page effect leads through readiness and never calls ensureMls itself', () => {
    const page = readFileSync('src/lib/components/MainChatPage.svelte', 'utf8');
    const effect = page.slice(
      page.indexOf('const leadGroupId'),
      page.indexOf('const leadGroupId') + 1200
    );
    expect(effect).toContain('leadSelectedConversation(groupId)');
    expect(effect).toContain('session.isLoggedIn');
    // Code only: the effect's own comment names `ensureMls` to explain why it is absent.
    const code = effect
      .split('\n')
      .filter((line) => !line.trim().startsWith('//'))
      .join('\n');
    expect(code).not.toContain('ensureMls');
  });
});
