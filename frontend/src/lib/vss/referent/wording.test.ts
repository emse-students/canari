/** The words for a PC in the team: its label, its journal line and the notice every phone shows. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import type { JournalAction, TeamView } from './native';
import {
  PLATFORM_WEB,
  journalLine,
  platformName,
  singlePhoneNudge,
  webDeviceNotices,
} from './wording';

const nameOf = (account: string) => account.toUpperCase();

function team(journal: TeamView['journal'], devices: { id: string; platform: number }[]): TeamView {
  return {
    dispositif: 'aa',
    name: 'Test',
    demonstration: true,
    creator: 'admin',
    length: journal.length,
    head: 'bb',
    form: null,
    root: 'root',
    me: { device: 'phone', account: 'root' },
    referents: [
      {
        account: 'root',
        root: true,
        confirmed: true,
        coopted: [],
        devices: devices.map((d) => ({ ...d, mine: d.id === 'phone' })),
      },
    ],
    proposals: [],
    journal,
  };
}

const admitted = (seq: number, device: string, voided: string | null = null) => ({
  seq,
  account: 'root',
  action: { kind: 'add-own-web-device', device, platform: PLATFORM_WEB } as JournalAction,
  void: voided,
});

describe('a PC in the team', () => {
  it('is labelled "Ordinateur" and not as a phone or "outside the app"', () => {
    expect(platformName(PLATFORM_WEB)).toBe(m.vss_ref_platform_web());
    expect(platformName(PLATFORM_WEB)).not.toBe(m.vss_ref_platform_other());
    expect(m.vss_ref_platform_web()).toBe('Ordinateur');
  });

  it('is told in the journal as a computer, never as a phone', () => {
    const line = journalLine(admitted(1, 'pc').action!, 'Ana', nameOf);
    expect(line).toBe(m.vss_ref_act_add_own_web({ who: 'Ana' }));
    expect(line).toContain('ordinateur');
    expect(line).not.toContain('téléphone');
  });

  it('is announced to the referent while it stays in post, naming who added it', () => {
    const view = team(
      [admitted(1, 'pc')],
      [
        { id: 'phone', platform: 1 },
        { id: 'pc', platform: PLATFORM_WEB },
      ]
    );
    expect(webDeviceNotices(view, nameOf)).toEqual([
      { seq: 1, text: m.vss_ref_web_notice({ who: 'ROOT' }) },
    ]);
  });

  it('is announced no more once a phone removed it, and never for an entry the chain voided', () => {
    const removed = team([admitted(1, 'pc')], [{ id: 'phone', platform: 1 }]);
    expect(webDeviceNotices(removed, nameOf)).toEqual([]);
    const voided = team(
      [admitted(1, 'pc', 'authority')],
      [
        { id: 'phone', platform: 1 },
        { id: 'pc', platform: PLATFORM_WEB },
      ]
    );
    expect(webDeviceNotices(voided, nameOf)).toEqual([]);
  });
});

describe('the platform byte of a PC', () => {
  it('is the one the core writes into the shared vectors', () => {
    const file = join(process.cwd(), 'mls-core/tests/fixtures/vss-web-device-vectors.txt');
    const line = readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .find((l) => l.startsWith('const platform_web '));
    expect(PLATFORM_WEB).toBe(Number(line?.split(' ')[2]));
  });
});

describe('the single-phone nudge', () => {
  it('is shown to a referent who holds ONE phone', () => {
    expect(singlePhoneNudge(team([], [{ id: 'phone', platform: 1 }]))).toBe(true);
  });

  it('is not shown once a second phone or tablet is in post', () => {
    const two = team(
      [],
      [
        { id: 'phone', platform: 1 },
        { id: 'tablet', platform: 2 },
      ]
    );
    expect(singlePhoneNudge(two)).toBe(false);
  });

  it('does not count a PC as a spare: a phone and a PC still nudges', () => {
    const withPc = team(
      [],
      [
        { id: 'phone', platform: 1 },
        { id: 'pc', platform: PLATFORM_WEB },
      ]
    );
    expect(singlePhoneNudge(withPc)).toBe(true);
  });

  it('is not shown to a PC-only viewer: zero non-web devices', () => {
    expect(singlePhoneNudge(team([], [{ id: 'pc', platform: PLATFORM_WEB }]))).toBe(false);
  });

  it('is not shown when me.account is null', () => {
    const view = team([], [{ id: 'phone', platform: 1 }]);
    (view.me as { account: string | null }).account = null;
    expect(singlePhoneNudge(view)).toBe(false);
  });

  it('is not shown to a viewer who is not in post', () => {
    const view = team([], [{ id: 'phone', platform: 1 }]);
    view.me = { device: 'phone', account: 'stranger' };
    expect(singlePhoneNudge(view)).toBe(false);
  });
});
