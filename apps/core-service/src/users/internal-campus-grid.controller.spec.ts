import { ForbiddenException, Logger } from '@nestjs/common';
import {
  GRID_PUSH_CODES,
  InternalCampusGridController,
  parseGridPayload,
} from './internal-campus-grid.controller';
import type { MiconnectEditorClient } from './miconnect-editor.client';
import {
  ProfileEditNotConfiguredError,
  ProfileEditUnavailableOnDevError,
  ProfileEditUpstreamError,
} from './profile-edit.errors';

const GRID = {
  campuses: [
    { slug: 'saint-etienne', label: 'Saint-Etienne' },
    { slug: 'gardanne', label: 'Gardanne' },
  ],
  formations: [
    { slug: 'ICM', label: 'ICM', campuses: ['saint-etienne'] },
    { slug: 'ISMIN', label: 'ISMIN', campuses: ['gardanne'] },
  ],
};

describe('parseGridPayload', () => {
  it('accepts the public document and copies it', () => {
    expect(parseGridPayload(GRID)).toEqual(GRID);
  });

  it.each([
    ['null', null],
    ['no formations', { campuses: GRID.campuses }],
    ['a bad slug', { ...GRID, campuses: [{ slug: '1 bad', label: 'x' }] }],
    ['an empty label', { ...GRID, campuses: [{ slug: 'a', label: '' }] }],
    [
      'a formation attached to an unknown campus',
      { ...GRID, formations: [{ slug: 'ICM', label: 'ICM', campuses: ['nowhere'] }] },
    ],
    [
      'a formation with no campuses array',
      { ...GRID, formations: [{ slug: 'ICM', label: 'ICM' }] },
    ],
  ])('refuses %s', (_name, body) => {
    expect(parseGridPayload(body)).toBeNull();
  });
});

describe('InternalCampusGridController', () => {
  const OLD = process.env.INTERNAL_SECRET;
  beforeEach(() => {
    process.env.INTERNAL_SECRET = 'secret-for-tests';
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    process.env.INTERNAL_SECRET = OLD;
  });

  function controller(writeGrid: jest.Mock) {
    return new InternalCampusGridController({ writeGrid } as unknown as MiconnectEditorClient);
  }

  it('refuses a caller without the internal secret, and writes nothing', async () => {
    const write = jest.fn();
    await expect(controller(write).push(GRID, 'wrong')).rejects.toBeInstanceOf(ForbiddenException);
    expect(write).not.toHaveBeenCalled();
  });

  it('refuses a body that is not a grid with the typed invalid code', async () => {
    const write = jest.fn();
    await expect(
      controller(write).push({ nope: 1 } as never, 'secret-for-tests')
    ).rejects.toMatchObject({
      response: { code: GRID_PUSH_CODES.invalid },
    });
    expect(write).not.toHaveBeenCalled();
  });

  it('pushes the grid and answers pushed:true', async () => {
    const write = jest.fn().mockResolvedValue(undefined);
    await expect(controller(write).push(GRID, 'secret-for-tests')).resolves.toEqual({
      pushed: true,
    });
    expect(write).toHaveBeenCalledWith(GRID);
  });

  it('answers pushed:false on the dev estate (never an error, never a write)', async () => {
    const write = jest.fn().mockRejectedValue(new ProfileEditUnavailableOnDevError());
    await expect(controller(write).push(GRID, 'secret-for-tests')).resolves.toEqual({
      pushed: false,
      reason: 'dev_estate',
    });
  });

  it('answers 503 with the typed code when the editor token is missing', async () => {
    const write = jest
      .fn()
      .mockRejectedValue(new ProfileEditNotConfiguredError('MICONNECT_EDITOR_TOKEN'));
    await expect(controller(write).push(GRID, 'secret-for-tests')).rejects.toMatchObject({
      status: 503,
      response: { code: GRID_PUSH_CODES.notConfigured },
    });
  });

  it('answers 502 carrying the stable refusal when MiConnect refused the grid', async () => {
    const write = jest
      .fn()
      .mockRejectedValue(new ProfileEditUpstreamError(null, 'refused', 'malformed'));
    await expect(controller(write).push(GRID, 'secret-for-tests')).rejects.toMatchObject({
      status: 502,
      response: { code: GRID_PUSH_CODES.upstream, refusal: 'malformed' },
    });
  });
});
