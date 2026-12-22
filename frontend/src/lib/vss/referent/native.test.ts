/** The path a native refusal takes into a typed VssError, and what the space then decides from it. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const tauri = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => tauri);
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => true }));
vi.mock('./api', () => ({}));
vi.mock('../anonymousApi', () => ({}));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({ globalSession: {} }));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'root' }));

const { writeDossierAct } = await import('./native');
const { settles } = await import('./space.svelte');
const { VssError } = await import('../engine');

async function refusedWith(text: string): Promise<unknown> {
  tauri.invoke.mockRejectedValueOnce(text);
  try {
    await writeDossierAct('d', 'x', { kind: 'take-charge' } as never);
  } catch (e) {
    return e;
  }
  throw new Error('the call did not refuse');
}

describe('a refusal of the native side', () => {
  beforeEach(() => tauri.invoke.mockReset());

  it('keeps the rule of a void act, and the space then settles the act for good', async () => {
    const e = await refusedWith('would-be-void:proposal');
    expect(e).toBeInstanceOf(VssError);
    expect((e as InstanceType<typeof VssError>).code).toBe('would-be-void');
    expect((e as InstanceType<typeof VssError>).reason).toBe('proposal');
    expect(settles(e)).toBe(true);
  });

  it('still reads the bare code of an older core', async () => {
    const e = await refusedWith('would-be-void');
    expect((e as InstanceType<typeof VssError>).code).toBe('would-be-void');
    expect(settles(e)).toBe(true);
  });

  it('reads any other string whole: a coloned sentence is not a code', async () => {
    const e = await refusedWith('locked:whatever');
    expect(e).not.toBeInstanceOf(VssError);
    expect(settles(e)).toBe(false);
  });
});
