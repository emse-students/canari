import * as delivery from '../internal/delivery.client';
import { readRevokedLeavesLists } from './distribution-group.client';

/**
 * `readRevokedLeavesLists` names the user the listing is for (chat-delivery admits each group per
 * user, the member route's gate) and leaves a group answered `notAdmitted` out of the map, so the
 * client asks the member route for it - which refuses it.
 */
describe('readRevokedLeavesLists', () => {
  afterEach(() => jest.restoreAllMocks());

  it('sends the user with the group ids and maps a notAdmitted group to nothing', async () => {
    const call = jest.spyOn(delivery, 'callDelivery').mockResolvedValue({
      items: [
        { groupId: 'g-a', revoked: [], held: ['alice:web-1'] },
        { groupId: 'g-b', notAdmitted: true },
        { groupId: 'g-c', tooLarge: true },
      ],
    });

    const got = await readRevokedLeavesLists('secret', ['g-a', 'g-b', 'g-c'], 'alice');

    expect(call).toHaveBeenCalledWith(
      'secret',
      'DISTRIBUTION_GROUP',
      'internal/mls/revoked-leaves-lists',
      { method: 'POST', body: { groupIds: ['g-a', 'g-b', 'g-c'], userId: 'alice' } }
    );
    expect(got.get('g-a')).toEqual({ revoked: [], held: ['alice:web-1'] });
    expect(got.has('g-b')).toBe(false);
    expect(got.get('g-c')).toBe('too-large');
  });
});
