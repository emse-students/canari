// @vitest-environment happy-dom
/**
 * THE ONGOING-CALL BAR offers a group call that goes on after its ring, and joins it on the facts
 * the server listed. It asks when the conversation opens and when this device's call state changes
 * - never on a clock - and offers nothing while this device is in a call.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount, tick } from 'svelte';
import { writable } from 'svelte/store';

const holder = vi.hoisted(() => ({ service: null as unknown }));

vi.mock('$lib/utils/sessionLog', () => ({ appendLog: () => {} }));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: {
    get callService() {
      return holder.service;
    },
  },
}));
import OngoingCallBar from './OngoingCallBar.svelte';
import { m } from '$lib/paraglide/messages';

const found = { callId: 'room-1', callerId: 'bob', hasVideo: false };

function fakeService(ongoing: typeof found | null, state = 'idle') {
  return {
    callState: writable(state),
    findOngoingGroupCall: vi.fn(async () => ongoing),
    joinOngoingGroupCall: vi.fn(),
  };
}

let mounted: ReturnType<typeof mount> | null = null;
function render(groupId = 'group-1') {
  mounted = mount(OngoingCallBar, { target: document.body, props: { groupId } });
  flushSync();
}
const settle = async () => {
  await tick();
  await Promise.resolve();
  await tick();
  flushSync();
};

afterEach(() => {
  if (mounted) unmount(mounted);
  mounted = null;
  document.body.innerHTML = '';
  holder.service = null;
});

describe('OngoingCallBar', () => {
  it('offers the call the server lists and joins it on those facts', async () => {
    const svc = fakeService(found);
    holder.service = svc;
    render();
    await settle();

    expect(svc.findOngoingGroupCall).toHaveBeenCalledWith('group-1');
    expect(document.body.textContent).toContain(m.call_ongoing_bar_text());
    document.querySelector<HTMLButtonElement>('[data-testid="ongoing-call-join"]')!.click();
    flushSync();

    expect(svc.joinOngoingGroupCall).toHaveBeenCalledWith('group-1', found);
    expect(document.querySelector('[data-testid="ongoing-call-bar"]')).toBeNull();
  });

  it('shows nothing when the server lists no call', async () => {
    holder.service = fakeService(null);
    render();
    await settle();
    expect(document.querySelector('[data-testid="ongoing-call-bar"]')).toBeNull();
  });

  it('does not even ask while this device is in a call', async () => {
    const svc = fakeService(found, 'incall');
    holder.service = svc;
    render();
    await settle();
    expect(svc.findOngoingGroupCall).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="ongoing-call-bar"]')).toBeNull();
  });

  it('asks again when this device leaves its call', async () => {
    const svc = fakeService(found, 'incall');
    holder.service = svc;
    render();
    await settle();
    svc.callState.set('idle');
    await settle();
    expect(svc.findOngoingGroupCall).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-testid="ongoing-call-bar"]')).not.toBeNull();
  });
});
