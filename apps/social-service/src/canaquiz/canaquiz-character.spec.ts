/// <reference types="jest" />

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHARACTER_FIELDS, CHARACTER_SIZES, validateCharacter } from './canaquiz-character';
import { CANAQUIZ_CHARACTER_INVALID } from './canaquiz-game.constants';

const contractDir = join(__dirname, '..', '..', '..', '..', 'libs', 'contracts');
const read = (name: string) => JSON.parse(readFileSync(join(contractDir, name), 'utf8'));
const CONTRACT = read('canaquiz-character.json');
const CASES: {
  name: string;
  spec: unknown;
  ok?: boolean;
  reason?: string;
  field?: string | null;
}[] = read('canaquiz-character.cases.json').cases;

describe('a guest character catalogue', () => {
  it('equals libs/contracts/canaquiz-character.json, the account and the picker read the same file', () => {
    expect({ ...CHARACTER_SIZES }).toEqual(CONTRACT.sizes);
    expect([...CHARACTER_FIELDS]).toEqual(CONTRACT.fields);
    expect(CANAQUIZ_CHARACTER_INVALID).toBe(CONTRACT.codes.invalid);
  });

  it.each(CASES)('judges "$name" as the shared cases say', (c) => {
    const verdict = validateCharacter(c.spec);
    const expected = c.ok
      ? { ok: true, character: c.spec }
      : { ok: false, refusal: { reason: c.reason, field: c.field } };
    expect(verdict).toEqual(expected);
  });
});
