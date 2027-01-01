/// <reference types="jest" />

import { MessagingService } from './messaging.service';

/**
 * `groupImageMediaId` - the picture id a device that joined a group natively is told, so its first
 * banner carries the group's picture. Exercised on the prototype: the method reads one repository
 * and logs, so a bare host is the whole of what it needs (no MLS stack).
 */
describe('MessagingService.groupImageMediaId', () => {
  const logger = { debug: jest.fn(), warn: jest.fn() };
  const call = (findOne: jest.Mock, groupId = 'g1') =>
    MessagingService.prototype.groupImageMediaId.call({ logger, groupRepo: { findOne } }, groupId);

  beforeEach(() => jest.clearAllMocks());

  it('answers the stored picture id', async () => {
    const findOne = jest.fn().mockResolvedValue({ id: 'g1', imageMediaId: 'media-1' });
    await expect(call(findOne)).resolves.toBe('media-1');
    expect(findOne).toHaveBeenCalledWith({
      where: { id: 'g1' },
      select: { id: true, imageMediaId: true, imageSealed: true },
    });
  });

  it.each([null, undefined, ''])('answers null for a group with no picture (%j)', async (none) => {
    const findOne = jest.fn().mockResolvedValue({ id: 'g1', imageMediaId: none });
    await expect(call(findOne)).resolves.toBeNull();
  });

  it('answers null for a group the table does not hold', async () => {
    await expect(call(jest.fn().mockResolvedValue(null))).resolves.toBeNull();
  });

  it('answers null and says why when the read fails: the activation must not fail for a picture', async () => {
    const findOne = jest.fn().mockRejectedValue(new Error('connection reset'));
    await expect(call(findOne)).resolves.toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('connection reset'));
  });
});
