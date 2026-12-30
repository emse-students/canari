/**
 * `POST bookings/spaces` creates the space bare: the hours are set by `PUT resources/:id/availability`.
 */
import { plainToInstance } from 'class-transformer';
import { getMetadataStorage, validate } from 'class-validator';
import { CreateSpaceDto, SpaceSettingsDto } from './space.dto';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../../validation-pipe-options';

const errorsOf = async (body: object) =>
  (await validate(plainToInstance(CreateSpaceDto, body))).map((e) => e.property);

describe('CreateSpaceDto', () => {
  it('accepts a bare space and carries no hours: the whitelist drops `availability`', async () => {
    expect(await errorsOf({ name: 'Salle de musique' })).toEqual([]);
    const declared = getMetadataStorage()
      .getTargetValidationMetadatas(CreateSpaceDto, '', false, false)
      .map((md) => md.propertyName);
    expect(declared).not.toContain('availability');
  });

  it("takes a slot length in the wizard's range (15..120 min, whole), or null; nothing else", async () => {
    for (const ok of [15, 25, 120, null]) {
      expect(await errorsOf({ name: 'x', slotMode: 'slots', slotMinutes: ok })).toEqual([]);
    }
    for (const bad of [14, 121, 22.5, '30', 0]) {
      expect(await errorsOf({ name: 'x', slotMode: 'slots', slotMinutes: bad })).toEqual([
        'slotMinutes',
      ]);
    }
  });

  it('carries no questions: the whitelist drops `items`, which belong to the PATCH', () => {
    const body = { name: 'x', items: [{ id: 'q', type: 'text' }] };
    const dto = plainToInstance(CreateSpaceDto, body);
    // The pipe the service runs with strips a property no decorator names.
    expect(GLOBAL_VALIDATION_PIPE_OPTIONS.whitelist).toBe(true);
    const declared = getMetadataStorage()
      .getTargetValidationMetadatas(CreateSpaceDto, '', false, false)
      .map((md) => md.propertyName);
    expect(declared).not.toContain('items');
    const patchDeclared = getMetadataStorage()
      .getTargetValidationMetadatas(SpaceSettingsDto, '', false, false)
      .map((md) => md.propertyName);
    expect(patchDeclared).toContain('items');
    expect(dto.name).toBe('x');
  });
});
