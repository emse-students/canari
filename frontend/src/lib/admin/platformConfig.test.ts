import { describe, it, expect, vi } from 'vitest';

vi.spyOn(console, 'debug').mockImplementation(() => {});

import {
  changedOwnedFields,
  compareClientVersions,
  PLATFORM_OWNED_FIELDS,
  type PlatformConfig,
} from './platformConfig';
import { platformConfirmation } from './platformConfirmations';
import { m } from '$lib/paraglide/messages';

const CONFIG: PlatformConfig = {
  maintenanceEnabled: false,
  maintenanceMessage: null,
  minClientVersion: '1.2.7',
  paymentProvider: 'lydia',
  callsMode: 'audio',
  livesMode: 'on',
  pushMode: 'full',
  checkpointSkipMode: 'off',
  callAnswerUnlockMode: 'off',
  liveReplaysMode: 'on',
  mailMode: 'on',
  groupCallsMode: 'off',
  callRelay: 'none',
  mediaMaxMb: 200,
  retentionReelDays: 365,
  retentionLiveReplayDays: 3,
  retentionChatReelDays: 30,
  retentionIdleFileDays: 90,
};

describe('changedOwnedFields', () => {
  it('sends only the owned fields that changed, never a foreign one the draft happens to hold', () => {
    // The draft carries a changed foreign field (callsMode) and a changed owned one (mediaMaxMb).
    const draft = { ...CONFIG, mediaMaxMb: 300, callsMode: 'off' };
    expect(changedOwnedFields(CONFIG, draft, PLATFORM_OWNED_FIELDS.data)).toEqual({
      mediaMaxMb: 300,
    });
  });

  it('sends nothing when nothing changed', () => {
    expect(changedOwnedFields(CONFIG, { ...CONFIG }, PLATFORM_OWNED_FIELDS.features)).toEqual({});
  });

  it('trims the version and stores an empty message as null, so neither counts as a change', () => {
    const draft = { ...CONFIG, minClientVersion: ' 1.2.7 ', maintenanceMessage: '  ' };
    expect(changedOwnedFields(CONFIG, draft, PLATFORM_OWNED_FIELDS.maintenance)).toEqual({});
    const edited = { ...CONFIG, minClientVersion: ' 1.2.8 ' };
    expect(changedOwnedFields(CONFIG, edited, PLATFORM_OWNED_FIELDS.maintenance)).toEqual({
      minClientVersion: '1.2.8',
    });
  });

  it("the sections own disjoint fields, so no save can send another section's", () => {
    const all = Object.values(PLATFORM_OWNED_FIELDS).flat();
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('compareClientVersions', () => {
  it('orders releases and sorts a pre-release below its release', () => {
    expect(compareClientVersions('1.2.8', '1.2.7')).toBe(1);
    expect(compareClientVersions('1.2.7', '1.10.0')).toBe(-1);
    expect(compareClientVersions('1.2.7-alpha.3', '1.2.7')).toBe(-1);
    expect(compareClientVersions('1.2.7', '1.2.7')).toBe(0);
  });

  it('answers null for an unparsable version, never "equal"', () => {
    expect(compareClientVersions('x', '1.2.7')).toBeNull();
    expect(compareClientVersions('1.2.7', '')).toBeNull();
  });
});

describe('platformConfirmation', () => {
  it('asks for the changes that lock people out or cut a running feature', () => {
    expect(platformConfirmation({ maintenanceEnabled: true }, CONFIG)).toBe(
      m.admin_platform_confirm_maintenance()
    );
    expect(platformConfirmation({ minClientVersion: '1.3.0' }, CONFIG)).toBe(
      m.admin_platform_confirm_min_version()
    );
    expect(platformConfirmation({ paymentProvider: 'disabled' }, CONFIG)).toBe(
      m.admin_platform_confirm_payments()
    );
    expect(platformConfirmation({ callsMode: 'off' }, CONFIG)).toBe(
      m.admin_platform_confirm_calls()
    );
    expect(platformConfirmation({ livesMode: 'off' }, CONFIG)).toBe(
      m.admin_platform_confirm_lives()
    );
    expect(platformConfirmation({ groupCallsMode: 'off' }, CONFIG)).toBe(
      m.admin_platform_confirm_group_calls()
    );
    expect(platformConfirmation({ liveReplaysMode: 'off' }, CONFIG)).toBe(
      m.admin_platform_confirm_live_replays()
    );
    expect(platformConfirmation({ mailMode: 'off' }, CONFIG)).toBe(m.admin_platform_confirm_mail());
    expect(platformConfirmation({ retentionReelDays: 30 }, CONFIG)).toBe(
      m.admin_platform_confirm_retention()
    );
  });

  it('an unparsable version asks too: it cannot be proven a lowering', () => {
    expect(platformConfirmation({ minClientVersion: 'banana' }, CONFIG)).toBe(
      m.admin_platform_confirm_min_version()
    );
  });

  it('CONTROL: the opposite changes save without a question', () => {
    expect(platformConfirmation({ maintenanceEnabled: false }, CONFIG)).toBeNull();
    expect(platformConfirmation({ minClientVersion: '1.2.0' }, CONFIG)).toBeNull();
    expect(platformConfirmation({ paymentProvider: 'lydia' }, CONFIG)).toBeNull();
    expect(platformConfirmation({ callsMode: 'audio_video' }, CONFIG)).toBeNull();
    expect(platformConfirmation({ retentionReelDays: 400 }, CONFIG)).toBeNull();
    expect(platformConfirmation({ mailMode: 'on', pushMode: 'wake' }, CONFIG)).toBeNull();
    expect(
      platformConfirmation({ groupCallsMode: 'mesh', liveReplaysMode: 'on' }, CONFIG)
    ).toBeNull();
  });
});
