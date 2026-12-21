/// <reference types="jest" />

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { ADMISSION_GATE_MODES, readAdmissionGateMode } from './admission-gate-mode';

const managerAnswering = (rows: unknown[] | Error) =>
  ({
    query: jest.fn(async () => {
      if (rows instanceof Error) throw rows;
      return rows;
    }),
  }) as unknown as EntityManager;

describe('the admission gate switch', () => {
  const logger = new Logger('test');
  let error: jest.SpyInstance;
  beforeEach(() => {
    error = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each(['count', 'refuse'])('reads %s as the database holds it', async (mode) => {
    await expect(
      readAdmissionGateMode(managerAnswering([{ admission_gate_mode: mode }]), logger)
    ).resolves.toBe(mode);
    expect(error).not.toHaveBeenCalled();
  });

  it.each([
    ['a missing row', []],
    ['an unknown value', [{ admission_gate_mode: 'maybe' }]],
    ['a failed read', new Error('db down')],
  ])('reads %s as count, at ERROR - never as refuse', async (_label, rows) => {
    await expect(readAdmissionGateMode(managerAnswering(rows), logger)).resolves.toBe('count');
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("lists the same values as core-service's CHECK constraint", () => {
    const sql = readFileSync(
      join(
        __dirname,
        '../../../core-service/src/migrations/050_platform_config_admission_gate_mode.sql'
      ),
      'utf8'
    );
    const check = /CHECK \(admission_gate_mode IN \(([^)]*)\)\)/.exec(sql)?.[1] ?? '';
    const values = [...check.matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
    expect(values).toEqual([...ADMISSION_GATE_MODES]);
  });
});
