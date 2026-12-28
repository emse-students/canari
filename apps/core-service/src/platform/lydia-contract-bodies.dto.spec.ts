import { BadRequestException } from '@nestjs/common';
import { parseBody } from '../testing/bodyPipe';
import { PutLydiaContractBodyDto } from './lydia-contract-bodies.dto';

/** Throwaway figures: the real terms are confidential. */
const settings = {
  anniversary: '2026-03-01',
  fluxTargetCents: 100,
  vatBps: 2000,
  fees: { remote: { percentBps: 1, fixedCents: 2 }, qr: { percentBps: 3, fixedCents: 4 } },
  bands: [{ fromCents: 0, fees: { tap_to_pay: { percentBps: 5, fixedCents: 6 } } }],
};

describe('PutLydiaContractBodyDto (PUT users/admin/platform/lydia-contract)', () => {
  it('accepts the settings object the admin screen reads, unchanged', async () => {
    const out = await parseBody(PutLydiaContractBodyDto, settings);
    expect(JSON.parse(JSON.stringify(out))).toEqual(settings);
  });

  it('accepts the unset settings', async () => {
    await expect(
      parseBody(PutLydiaContractBodyDto, {
        anniversary: null,
        fluxTargetCents: null,
        vatBps: null,
        fees: {},
        bands: [],
      })
    ).resolves.toBeDefined();
  });

  it('refuses a stray key, a mistyped payment kind and a stray band key instead of dropping them', async () => {
    await expect(
      parseBody(PutLydiaContractBodyDto, { ...settings, extra: 1 })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(PutLydiaContractBodyDto, {
        ...settings,
        fees: { remot: { percentBps: 1, fixedCents: 2 } },
      })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(PutLydiaContractBodyDto, { ...settings, bands: [{ fromCents: 0, fee: {} }] })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('caps the bands', async () => {
    const bands = Array.from({ length: 51 }, (_, i) => ({ fromCents: i }));
    await expect(parseBody(PutLydiaContractBodyDto, { bands })).rejects.toBeInstanceOf(
      BadRequestException
    );
  });
});
