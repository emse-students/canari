// @vitest-environment happy-dom
import { decideOneTimeSave, mayOpenSaveDialog } from './oneTimePermission';

const oneTimePermissions = vi.fn();
const openAppSettings = vi.fn();
const showConfirm = vi.fn();

vi.mock('$lib/reels/gallery', () => ({
  oneTimePermissions: (...a: unknown[]) => oneTimePermissions(...a),
  openAppSettings: (...a: unknown[]) => openAppSettings(...a),
}));
vi.mock('$lib/stores/confirm.svelte', () => ({
  showConfirm: (...a: unknown[]) => showConfirm(...a),
}));

describe('decideOneTimeSave', () => {
  it('proceeds when nothing is held one-time', () => {
    expect(decideOneTimeSave({ held: [], unreadable: [] })).toEqual({ action: 'proceed' });
  });

  it('proceeds on an unreadable flag: no fact is not a verdict', () => {
    expect(decideOneTimeSave({ held: [], unreadable: ['microphone'] })).toEqual({
      action: 'proceed',
    });
  });

  it('explains for the microphone, the camera, or both', () => {
    expect(decideOneTimeSave({ held: ['microphone'], unreadable: [] })).toEqual({
      action: 'explain',
      permissions: 'microphone',
    });
    expect(decideOneTimeSave({ held: ['camera'], unreadable: [] })).toEqual({
      action: 'explain',
      permissions: 'camera',
    });
    expect(decideOneTimeSave({ held: ['camera', 'microphone'], unreadable: [] })).toEqual({
      action: 'explain',
      permissions: 'both',
    });
  });
});

describe('mayOpenSaveDialog', () => {
  beforeEach(() => {
    oneTimePermissions.mockReset();
    openAppSettings.mockReset().mockResolvedValue(undefined);
    showConfirm.mockReset();
  });

  it('lets the dialog open, asking nothing, when no grant is one-time', async () => {
    oneTimePermissions.mockResolvedValue({ held: [], unreadable: [] });
    await expect(mayOpenSaveDialog()).resolves.toBe(true);
    expect(showConfirm).not.toHaveBeenCalled();
  });

  it('lets the dialog open when the read itself fails, and says so', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    oneTimePermissions.mockRejectedValue(new Error('ipc'));
    await expect(mayOpenSaveDialog()).resolves.toBe(true);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('explains, opens the settings, and keeps the dialog shut under a one-time grant', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    oneTimePermissions.mockResolvedValue({ held: ['microphone'], unreadable: [] });
    showConfirm.mockResolvedValue(true);
    await expect(mayOpenSaveDialog()).resolves.toBe(false);
    expect(showConfirm).toHaveBeenCalledOnce();
    expect(openAppSettings).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('keeps the dialog shut and the settings closed when the member declines', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    oneTimePermissions.mockResolvedValue({ held: ['camera'], unreadable: [] });
    showConfirm.mockResolvedValue(false);
    await expect(mayOpenSaveDialog()).resolves.toBe(false);
    expect(openAppSettings).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
