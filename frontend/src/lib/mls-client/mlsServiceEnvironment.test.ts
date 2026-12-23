import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  installMlsServiceEnvironment,
  mlsServiceEnvironment,
  resetMlsServiceEnvironmentForTests,
  type MlsServiceEnvironment,
} from './mlsServiceEnvironment';

afterEach(() => {
  resetMlsServiceEnvironmentForTests();
  vi.restoreAllMocks();
});

describe('the service environment', () => {
  it('answers what is installed', () => {
    const showToast = vi.fn(() => 7);
    const env = {
      showToast,
      connectivity: { isOffline: true },
      groupTreeChanged: vi.fn(),
    } as unknown as MlsServiceEnvironment;
    installMlsServiceEnvironment(env);
    expect(mlsServiceEnvironment().showToast('x', 'error')).toBe(7);
    expect(mlsServiceEnvironment().connectivity.isOffline).toBe(true);
  });

  it('with none installed answers neutrally and accuses each member ONCE, at error', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const env = mlsServiceEnvironment();
    expect(env.showToast('x', 'error')).toBeNull();
    env.showToast('y', 'error');
    expect(env.connectivity.isOffline).toBe(false);
    env.connectivity.notifyServerReachable();
    env.connectivity.notifyServerUnreachable('e');
    env.connectivity.trackRequest().answered();
    env.groupTreeChanged('g', 'w');
    env.groupTreeChanged('g', 'w');
    const lines = error.mock.calls.map((c) => String(c[0]));
    expect(lines).toHaveLength(6);
    expect(lines.every((l) => l.includes('[MLS-ENV] ERROR'))).toBe(true);
    expect(lines.filter((l) => l.includes('showToast'))).toHaveLength(1);
  });
});
